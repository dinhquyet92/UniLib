import { erasedValues } from '../modules/privacy/public/erased.js';
import type { Database, Tx } from '../database/database.js';
import { sql } from '../database/sql.js';
import { requestIp } from '../http/request-context.js';
import type { RoleGrant } from './principal.js';

export type Account =
  | { readonly state: 'guest' }
  | { readonly state: 'blocked' }
  | { readonly state: 'member'; readonly id: string; readonly fullName: string; readonly roles: RoleGrant[] };

export type LinkResult = 'linked' | 'no_code' | 'not_found' | 'conflict';

/** Tên và email trong ID token: chỉ để thủ thư nhận ra người khi không nối được, không bao giờ dùng để nối. */
export interface SeenAs {
  readonly name?: unknown;
  readonly email?: unknown;
}
const clip = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.normalize('NFC').replace(/\p{C}+/gu, ' ').trim().slice(0, max) : null;

/** Nối tài khoản đăng nhập với hồ sơ trong iam.person. */
export class Accounts {
  constructor(private readonly db: Database) {}

  find(sub: string): Promise<Account> {
    return this.db.transaction(async (tx) => {
      const [person] = await tx.query<{ id: string; fullName: string; status: string }>(sql`
        SELECT id, full_name AS "fullName", status FROM iam.person WHERE idp_subject = ${sub}`);
      if (!person) return { state: 'guest' };
      if (person.status !== 'active') return { state: 'blocked' };
      const roles = await tx.query<{ role: string; libraryId: string | null }>(sql`
        SELECT role, library_id AS "libraryId" FROM iam.role_grant
         WHERE person_id = ${person.id} AND (expires_at IS NULL OR expires_at > now())`);
      return { state: 'member', id: person.id, fullName: person.fullName, roles };
    });
  }

  /**
   * Lần đăng nhập đầu: khớp theo mã sinh viên/cán bộ rồi ghi nhớ `sub`. Đã nối thì chỉ
   * tin `sub`, mã đổi về sau cũng không chuyển sang hồ sơ khác. Không khớp theo email.
   */
  link(sub: string, code: string | null, seen: SeenAs = {}): Promise<LinkResult> {
    return this.db.transaction(async (tx) => {
      const [known] = await tx.query<{ id: string }>(sql`SELECT id FROM iam.person WHERE idp_subject = ${sub}`);
      if (known) {
        await this.settle(tx, sub, known.id);
        return 'linked';
      }
      if (!code) return 'no_code';

      // Điều kiện idp_subject IS NULL nằm ngay trong UPDATE, nên hai lần đăng nhập cùng
      // lúc không giành được cùng một hồ sơ.
      const [person] = await tx.query<{ id: string }>(sql`
        UPDATE iam.person SET idp_subject = ${sub}
         WHERE external_id = ${code} AND idp_subject IS NULL AND status = 'active'
        RETURNING id`);
      if (person) {
        await this.audit(tx, 'iam.account.linked', person.id, { sub });
        await this.settle(tx, sub, person.id);
        return 'linked';
      }
      const [owner] = await tx.query<{ id: string; idpSubject: string | null }>(sql`
        SELECT id, idp_subject AS "idpSubject" FROM iam.person WHERE external_id = ${code}`);
      if (owner?.idpSubject === sub) return 'linked'; // tab khác vừa nối xong
      const result = owner ? 'conflict' : 'not_found';
      // Danh tính đã xoá thì không ghi tên, email vào danh sách chờ (docs/dac-ta/phap-ly-vn.md, mục 3.3).
      if ((await erasedValues(tx, 'code', [code])).size || (await erasedValues(tx, 'idp_subject', [sub])).size) return 'not_found';
      await this.audit(tx, `iam.account.link_${result}`, code, { sub });
      // Thủ thư xem và xử lý ở màn hình "Tài khoản chưa khớp" (docs/18, mục 18.3).
      await tx.query(sql`
        INSERT INTO iam.account_mismatch (idp_subject, code, kind, claimed_name, claimed_email)
        VALUES (${sub}, ${code.slice(0, 100)}, ${result}, ${clip(seen.name, 200)}, ${clip(seen.email, 320)?.toLowerCase() ?? null})
        ON CONFLICT (tenant_id, idp_subject) WHERE resolved_at IS NULL DO UPDATE
           SET code = excluded.code, kind = excluded.kind, last_seen = now(), attempts = iam.account_mismatch.attempts + 1,
               claimed_name = coalesce(excluded.claimed_name, iam.account_mismatch.claimed_name),
               claimed_email = coalesce(excluded.claimed_email, iam.account_mismatch.claimed_email)`);
      return result;
    });
  }

  /** Đã nối được (tự động hoặc nhờ phòng đào tạo vừa gửi dữ liệu): đóng dòng đang chờ của tài khoản này. */
  private async settle(tx: Tx, sub: string, personId: string): Promise<void> {
    await tx.query(sql`
      UPDATE iam.account_mismatch SET resolution = 'auto_linked', resolved_at = now(), person_id = ${personId}
       WHERE idp_subject = ${sub} AND resolved_at IS NULL`);
  }

  private async audit(tx: Tx, action: string, resource: string, detail: object): Promise<void> {
    await tx.query(sql`
      INSERT INTO platform.audit_log (actor_kind, action, resource, ip, detail)
      VALUES ('system', ${action}, ${resource}, ${requestIp()}, ${JSON.stringify(detail)})`);
  }
}
