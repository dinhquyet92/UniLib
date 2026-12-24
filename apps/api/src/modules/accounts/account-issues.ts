import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { audit, invalid } from '../catalog/public.js';

export type IssueKind = 'not_found' | 'conflict';
export type Resolution = 'linked' | 'relinked' | 'auto_linked' | 'dismissed';

/** Một tài khoản đăng nhập chưa nối được với hồ sơ nào (docs/18, mục 18.3). */
export interface IssueView {
  readonly id: string;
  readonly kind: IssueKind;
  /** Mã sinh viên/cán bộ trong tài khoản đăng nhập. */
  readonly code: string;
  /** Tên và email trong tài khoản đăng nhập, để nhận ra người. */
  readonly name: string | null;
  readonly email: string | null;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly attempts: number;
  /** conflict: hồ sơ đang giữ mã này. */
  readonly owner: PersonCard | null;
  readonly resolution: Resolution | null;
  readonly resolvedAt: string | null;
  readonly resolvedBy: string | null;
  /** Hồ sơ đã nối, khi đã xử lý. */
  readonly person: { readonly name: string; readonly code: string | null } | null;
  readonly note: string | null;
}

export interface PersonCard {
  readonly name: string;
  readonly code: string;
  readonly status: string;
  /** Đã nối với một tài khoản đăng nhập. */
  readonly linked: boolean;
  /** Có vai trò nghiệp vụ: không được chuyển ở màn hình này. */
  readonly staff: boolean;
}

/** Giữ dòng đã xử lý 90 ngày để xem lại, rồi xoá: tên và email trong đó là dữ liệu cá nhân. */
export const KEEP_RESOLVED_DAYS = 90;

const refuse = (code: string, message: string) => new ConflictException({ code, message });
const STAFF = 'Hồ sơ này đang có vai trò nghiệp vụ. Nối sang tài khoản đăng nhập khác thì người dùng tài khoản đó nhận luôn các vai trò, nên phải nhờ quản trị trường thu hồi vai trò trước.';

/**
 * Thủ thư có vai trò patron_records xử lý các lần đăng nhập không khớp mã: nối với đúng hồ sơ, chuyển hồ sơ sang tài
 * khoản đăng nhập mới, hoặc đóng lại. Không bao giờ tạo hồ sơ mới: hồ sơ người học chỉ đến từ Quản lý đào tạo.
 */
export class AccountIssues {
  constructor(private readonly db: Database) {}

  list(state: 'open' | 'resolved'): Promise<IssueView[]> {
    return this.db.transaction((tx) => this.rows(tx, state === 'open' ? null : 'any', null));
  }

  /** Tra hồ sơ theo đúng mã, trước khi nối. Không tìm gần đúng: màn hình này không phải danh bạ bạn đọc. */
  lookup(code: unknown): Promise<PersonCard | null> {
    const exact = cleanCode(code);
    if (!exact) throw invalid({ code: 'Hãy nhập mã sinh viên hoặc cán bộ' });
    return this.db.transaction(async (tx) => {
      const found = await this.person(tx, exact);
      if (!found) return null;
      const { id: _, ...card } = found;
      return card;
    });
  }

  /** not_found: nối tài khoản đăng nhập với hồ sơ mang mã thủ thư đã đối chiếu. */
  link(id: string, input: { code?: unknown }, by: string): Promise<IssueView> {
    const code = cleanCode(input.code);
    if (!code) throw invalid({ code: 'Hãy nhập mã sinh viên hoặc cán bộ của hồ sơ cần nối' });
    return this.db.transaction(async (tx) => {
      const issue = await this.open(tx, id);
      if (await this.alreadyLinked(tx, issue)) return this.one(tx, id);
      const target = await this.target(tx, code, by);
      if (target.linked) throw refuse('taken', 'Hồ sơ này đã nối với một tài khoản đăng nhập khác. Nếu người này đổi tài khoản, hãy đợi họ đăng nhập lại bằng tài khoản mới rồi dùng "Chuyển sang tài khoản mới".');
      const [done] = await tx.query<{ id: string }>(sql`
        UPDATE iam.person SET idp_subject = ${issue.sub}
         WHERE external_id = ${code} AND idp_subject IS NULL AND status = 'active' RETURNING id`);
      if (!done) throw refuse('changed', 'Hồ sơ vừa thay đổi. Hãy tải lại trang rồi thử lại.');
      await this.close(tx, id, 'linked', by, done.id, null);
      await audit(tx, by, 'iam.account.linked_by_staff', done.id, { sub: issue.sub, code: issue.code, person: code });
      return this.one(tx, id);
    });
  }

  /** conflict: chuyển hồ sơ đang giữ mã sang tài khoản đăng nhập mới. Tài khoản cũ mất quyền ở yêu cầu kế tiếp. */
  relink(id: string, input: { confirmed?: unknown }, by: string): Promise<IssueView> {
    if (input.confirmed !== true) throw invalid({ confirmed: 'Hãy xác nhận đã đối chiếu giấy tờ của người này' });
    return this.db.transaction(async (tx) => {
      const issue = await this.open(tx, id);
      if (issue.kind !== 'conflict') throw refuse('kind', 'Chỉ chuyển được khi mã đã thuộc một hồ sơ khác.');
      if (await this.alreadyLinked(tx, issue)) return this.one(tx, id);
      const target = await this.target(tx, issue.code, by);
      const [before] = await tx.query<{ sub: string | null }>(sql`
        SELECT idp_subject AS sub FROM iam.person WHERE id = ${target.id} AND status = 'active' FOR UPDATE`);
      const [done] = before
        ? await tx.query<{ id: string }>(sql`UPDATE iam.person SET idp_subject = ${issue.sub} WHERE id = ${target.id} RETURNING id`)
        : [];
      if (!done) throw refuse('changed', 'Hồ sơ vừa thay đổi. Hãy tải lại trang rồi thử lại.');
      await this.close(tx, id, 'relinked', by, done.id, null);
      await audit(tx, by, 'iam.account.relinked', done.id, { sub: issue.sub, previousSub: before!.sub, code: issue.code });
      return this.one(tx, id);
    });
  }

  dismiss(id: string, input: { note?: unknown }, by: string): Promise<IssueView> {
    const note = typeof input.note === 'string' ? input.note.normalize('NFC').replace(/\p{C}+/gu, ' ').trim() : '';
    if (!note) throw invalid({ note: 'Hãy ghi ngắn vì sao đóng, để người sau biết' });
    if (note.length > 500) throw invalid({ note: 'Ghi chú tối đa 500 ký tự' });
    return this.db.transaction(async (tx) => {
      const issue = await this.open(tx, id);
      await this.close(tx, id, 'dismissed', by, null, note);
      await audit(tx, by, 'iam.account.mismatch_dismissed', issue.code, { sub: issue.sub, note });
      return this.one(tx, id);
    });
  }

  /** Worker gọi định kỳ cho từng trường. */
  @BackgroundJob({ name: 'Xoá tài khoản chưa khớp đã xử lý lâu', everyMs: 10 * 60_000, scope: 'tenant' })
  async cleanUp(): Promise<number> {
    const removed = await this.db.transaction((tx) => tx.query(sql`
      DELETE FROM iam.account_mismatch
       WHERE resolved_at < now() - make_interval(days => ${KEEP_RESOLVED_DAYS}) RETURNING 1`));
    return removed.length;
  }

  private async open(tx: Tx, id: string): Promise<{ sub: string; code: string; kind: IssueKind }> {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new NotFoundException();
    const [row] = await tx.query<{ sub: string; code: string; kind: IssueKind; resolved: boolean }>(sql`
      SELECT idp_subject AS sub, code, kind, resolved_at IS NOT NULL AS resolved FROM iam.account_mismatch WHERE id = ${id} FOR UPDATE`);
    if (!row) throw new NotFoundException();
    if (row.resolved) throw refuse('resolved', 'Trường hợp này vừa được xử lý xong. Hãy tải lại trang.');
    return row;
  }

  /** Tài khoản đăng nhập này đã nối được với hồ sơ nào đó trong lúc chờ (ví dụ phòng đào tạo vừa gửi dữ liệu). */
  private async alreadyLinked(tx: Tx, issue: { sub: string }): Promise<boolean> {
    const [person] = await tx.query<{ id: string }>(sql`SELECT id FROM iam.person WHERE idp_subject = ${issue.sub}`);
    if (person) await this.close(tx, null, 'auto_linked', null, person.id, null, issue.sub);
    return Boolean(person);
  }

  private async target(tx: Tx, code: string, by: string): Promise<PersonCard & { id: string }> {
    const found = await this.person(tx, code);
    if (!found) throw refuse('missing', `Không có hồ sơ nào mang mã ${code}. Hồ sơ người học chỉ đến từ Quản lý đào tạo, màn hình này không tạo hồ sơ mới.`);
    if (found.id === by) throw refuse('self', 'Không tự xử lý tài khoản của chính mình. Hãy nhờ một thủ thư khác.');
    if (found.status !== 'active') throw refuse('inactive', 'Hồ sơ này không còn hoạt động (đã rời trường hoặc bị khoá).');
    if (found.staff) throw refuse('staff', STAFF);
    return found;
  }

  private async person(tx: Tx, code: string): Promise<(PersonCard & { id: string }) | undefined> {
    const [row] = await tx.query<PersonCard & { id: string }>(sql`
      SELECT p.id, p.full_name AS name, p.external_id AS code, p.status, p.idp_subject IS NOT NULL AS linked,
             EXISTS (SELECT FROM iam.role_grant g WHERE g.person_id = p.id AND (g.expires_at IS NULL OR g.expires_at > now())) AS staff
        FROM iam.person p WHERE p.external_id = ${code}`);
    return row;
  }

  private async close(tx: Tx, id: string | null, resolution: Resolution, by: string | null, personId: string | null, note: string | null, sub?: string): Promise<void> {
    await tx.query(sql`
      UPDATE iam.account_mismatch
         SET resolution = ${resolution}, resolved_at = now(), resolved_by = ${by}, person_id = ${personId}, note = ${note}
       WHERE resolved_at IS NULL AND (id = ${id} OR idp_subject = ${sub ?? null})`);
  }

  private async one(tx: Tx, id: string): Promise<IssueView> {
    const [row] = await this.rows(tx, 'any', id);
    if (!row) throw new NotFoundException();
    return row;
  }

  /** resolved null: đang chờ; 'any': mọi dòng (đã xử lý, khi id null). */
  private rows(tx: Tx, resolved: 'any' | null, id: string | null): Promise<IssueView[]> {
    return tx.query<IssueView & Record<string, unknown>>(sql`
      SELECT m.id, m.kind, m.code, m.claimed_name AS name, m.claimed_email AS email, m.first_seen AS "firstSeen", m.last_seen AS "lastSeen",
             m.attempts, m.resolution, m.resolved_at AS "resolvedAt", r.full_name AS "resolvedBy", m.note,
             CASE WHEN p.id IS NOT NULL THEN jsonb_build_object('name', p.full_name, 'code', p.external_id) END AS person,
             CASE WHEN m.kind = 'conflict' AND m.resolved_at IS NULL AND o.id IS NOT NULL THEN jsonb_build_object(
               'name', o.full_name, 'code', o.external_id, 'status', o.status, 'linked', o.idp_subject IS NOT NULL,
               'staff', EXISTS (SELECT FROM iam.role_grant g WHERE g.person_id = o.id AND (g.expires_at IS NULL OR g.expires_at > now())))
             END AS owner
        FROM iam.account_mismatch m
        LEFT JOIN iam.person r ON r.id = m.resolved_by
        LEFT JOIN iam.person p ON p.id = m.person_id
        LEFT JOIN iam.person o ON o.external_id = m.code
       WHERE CASE WHEN ${id}::uuid IS NOT NULL THEN m.id = ${id}::uuid
                  WHEN ${resolved}::text IS NULL THEN m.resolved_at IS NULL
                  ELSE m.resolved_at IS NOT NULL END
       ORDER BY CASE WHEN m.resolved_at IS NULL THEN m.last_seen ELSE m.resolved_at END DESC, m.id
       LIMIT 200`);
  }
}

const cleanCode = (value: unknown): string | null =>
  typeof value === 'string' && /^[\p{L}\p{N}._-]{1,100}$/u.test(value.trim()) ? value.trim() : null;
