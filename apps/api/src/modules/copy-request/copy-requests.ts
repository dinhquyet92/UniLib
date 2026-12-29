import { HttpException, NotFoundException } from '@nestjs/common';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { type CopyAccess, type CopyReader, readOnlyLevel } from '../access/public/copy.js';
import type { Level } from '../access/public.js';
import { audit, invalid } from '../catalog/public.js';
import type { Notifier } from '../notification/public/notify.js';
import { APPROVED, DECLINED, RECEIVED } from './templates.js';

const MAX_REASON = 1000;
/** Mỗi người gửi tối đa chừng này yêu cầu trong 24 giờ. */
export const DAILY_LIMIT = 5;
export const DEFAULT_DAYS = 14;
export const DEFAULT_DOWNLOADS = 3;
const MAX_DAYS = 90;
const MAX_DOWNLOADS = 10;
const REASON_MONTHS = 12;
const PAGE = 50;

/** Trạng thái người dùng thấy: đã duyệt mà hết hạn hay hết lượt là 'expired', không chờ việc nền ghi lại. */
export type State = 'pending' | 'approved' | 'declined' | 'revoked' | 'expired';
export const TABS = ['pending', 'approved', 'declined', 'expired'] as const;
export type Tab = (typeof TABS)[number];

export interface MyRequest {
  readonly id: string;
  readonly objectId: string;
  readonly instanceId: string;
  readonly label: string;
  /** null: tài liệu không còn công khai. */
  readonly title: string | null;
  readonly state: State;
  readonly createdAt: string;
  readonly validUntil: string | null;
  readonly downloadsLeft: number | null;
  readonly declineReason: string | null;
}

export interface CopyOption {
  readonly objectId: string;
  readonly label: string;
  readonly ask: 'request' | 'sign_in' | null;
  readonly latest: MyRequest | null;
}

export interface InboxRow {
  readonly id: string;
  readonly state: State;
  readonly person: { readonly name: string; readonly code: string | null };
  readonly instanceId: string;
  readonly title: string;
  readonly label: string;
  /** null: đã xoá theo hạn lưu. */
  readonly reason: string | null;
  readonly createdAt: string;
  readonly embargoUntil: string | null;
  /** Mức đọc chỉ cho đọc trên trang: duyệt là đưa tệp ra ngoài trình đọc. */
  readonly readOnly: boolean;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly validUntil: string | null;
  readonly downloadsLeft: number | null;
  readonly declineReason: string | null;
}

const MESSAGES = {
  not_requestable: 'Tài liệu này hiện không xin bản sao được.',
  already_pending: 'Bạn đã gửi yêu cầu cho tài liệu này và đang chờ thư viện trả lời.',
  daily_limit: 'Bạn đã gửi nhiều yêu cầu, hãy thử lại vào ngày mai.',
  copy_ended: 'Bản sao này đã hết hạn, hết lượt tải hoặc đã bị thu hồi.',
  not_allowed: 'Quyền của tài liệu đã đổi nên hiện không tải bản sao được.',
  already_decided: 'Yêu cầu này đã được xử lý. Hãy tải lại trang.',
  not_deliverable: 'Quyền của tài liệu hoặc hồ sơ người xin đã đổi nên duyệt xong họ vẫn không tải được. Hãy xem lại quyền đọc.',
} as const;
const fail = (code: keyof typeof MESSAGES, status = 409, extra: object = {}) => new HttpException({ code, message: MESSAGES[code], ...extra }, status);

const DEVICE = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ref = (id: string) => `copy-requests/${id}`;

function textOf(raw: unknown, field: string, empty: string): string {
  const text = typeof raw === 'string' ? raw.normalize('NFC').replaceAll('\r\n', '\n').trim() : '';
  if (!text) throw invalid({ [field]: empty });
  if (text.length > MAX_REASON || text.includes('\u0000')) throw invalid({ [field]: `Tối đa ${MAX_REASON} ký tự` });
  return text;
}
function whole(raw: unknown, fallback: number, max: number, field: string): number {
  const value = raw === undefined ? fallback : raw;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) throw invalid({ [field]: `Hãy nhập số từ 1 đến ${max}` });
  return value;
}

/** Sổ yêu cầu bản sao (docs/dac-ta/repo-chuan-yeu-cau-ban-sao.md). Tài liệu nào xin được và tải được là do CopyAccess hỏi decide(). */
export class CopyRequests {
  constructor(
    private readonly db: Database,
    private readonly copies: CopyAccess,
    private readonly notifier: Notifier,
  ) {}

  /** Nút ở trang tài liệu: từng tệp xin được, hoặc đã xin. Trường chưa bật, tài liệu không có: rỗng. */
  async options(instanceId: string, reader: CopyReader): Promise<CopyOption[]> {
    const files = await this.copies.files({ instanceId }, reader);
    const personId = reader.principal?.person?.id;
    const mine = personId && files.length > 0
      ? await this.db.transaction((tx) => this.read(tx, personId, instanceId)) : [];
    return files.map(({ objectId, label, ask }) => {
      const latest = mine.find((request) => request.objectId === objectId) ?? null;
      // Đang chờ thì chưa gửi lại được.
      return { objectId, label, ask: latest?.state === 'pending' ? null : ask, latest };
    }).filter(({ ask, latest }) => ask !== null || latest?.state === 'pending' || latest?.state === 'approved');
  }

  async mine(personId: string): Promise<{ enabled: boolean; mediaUrl: string | null; requests: MyRequest[] }> {
    if (!(await this.copies.enabled())) return { enabled: false, mediaUrl: null, requests: [] };
    return { enabled: true, mediaUrl: await this.copies.mediaUrl(), requests: await this.db.transaction((tx) => this.read(tx, personId, null)) };
  }

  async create(personId: string, reader: CopyReader, body: Record<string, unknown>): Promise<{ readonly id: string }> {
    const { objectId } = body;
    if (typeof objectId !== 'string' || !UUID.test(objectId)) throw invalid({ objectId: 'Mã tài liệu không hợp lệ' });
    const reason = textOf(body.reason, 'reason', 'Hãy cho biết bạn cần bản sao để làm gì');
    return this.db.transaction(async (tx) => {
      // Xếp hàng theo người, để hai yêu cầu gửi cùng lúc không cùng lọt qua giới hạn.
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`copy-request:${personId}`}, 0))`);
      const [file] = await this.copies.files({ objectId }, reader);
      if (!file) throw new NotFoundException('Không có tài liệu này');
      const [seen] = await tx.query<{ pending: boolean; today: number }>(sql`
        SELECT coalesce(bool_or(status = 'pending' AND digital_object_id = ${objectId}), false) AS pending,
               count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS today
          FROM access.copy_request WHERE person_id = ${personId}`);
      if (seen?.pending) throw fail('already_pending');
      if (file.ask !== 'request') throw fail('not_requestable');
      if ((seen?.today ?? 0) >= DAILY_LIMIT) throw fail('daily_limit', 429);
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO access.copy_request (instance_id, digital_object_id, person_id, reason)
        VALUES (${file.instanceId}, ${file.objectId}, ${personId}, ${reason}) RETURNING id`);
      const { id } = row as { id: string };
      const managers = await tx.query<{ id: string }>(sql`
        SELECT DISTINCT p.id FROM iam.role_grant g JOIN iam.person p ON (p.tenant_id, p.id) = (g.tenant_id, g.person_id)
         WHERE g.role = 'repository_manager' AND (g.expires_at IS NULL OR g.expires_at > now()) AND p.status = 'active'`);
      for (const manager of managers) await this.notifier.send({ personId: manager.id, template: RECEIVED, data: {}, ref: ref(id) });
      return { id };
    });
  }

  /** Bấm Tải: vé 120 giây, một lần, chỉ cho trình duyệt đã gửi `device` (băm cookie ở tên miền phát tệp). */
  async start(personId: string, id: string, rawDevice: unknown) {
    if (typeof rawDevice !== 'string' || !DEVICE.test(rawDevice)) throw invalid({ device: 'Thiếu mã trình duyệt' });
    const device = Buffer.from(rawDevice, 'hex');
    return this.db.transaction(async (tx) => {
      const [request] = await tx.query<{ objectId: string; live: boolean }>(sql`
        SELECT digital_object_id AS "objectId", status = 'approved' AND valid_until > now() AND downloads_left > 0 AS live
          FROM access.copy_request WHERE id = ${id} AND person_id = ${personId} FOR UPDATE`);
      if (!request) throw new NotFoundException('Không có yêu cầu này');
      if (!request.live || !(await this.copies.enabled())) throw fail('copy_ended');
      const issued = await this.copies.issue(tx, id, request.objectId, personId, device);
      if ('refused' in issued) throw fail('not_allowed', 409, { reason: issued.refused });
      return issued;
    });
  }

  /** Hộp thư của thủ thư kho số, cũ nhất trước. */
  inbox(tab: Tab, after: string | null) {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<Omit<InboxRow, 'person' | 'readOnly'> & { name: string; code: string | null; level: Level | null }>(sql`
        SELECT r.id, r.state, p.full_name AS name, p.external_id AS code, r.instance_id AS "instanceId", repository.shown_title(i.tenant_id, i.id, i.title) AS title, o.label, r.reason,
               r.created_at AS "createdAt", y.embargo_until::text AS "embargoUntil", y.level, r.decided_at AS "decidedAt", d.full_name AS "decidedBy",
               r.valid_until AS "validUntil", r.downloads_left AS "downloadsLeft", r.decline_reason AS "declineReason"
          FROM (SELECT c.*, CASE WHEN status = 'approved' AND (valid_until <= now() OR downloads_left = 0) THEN 'expired' ELSE status END AS state
                  FROM access.copy_request c) r
          JOIN iam.person p ON (p.tenant_id, p.id) = (r.tenant_id, r.person_id)
          JOIN catalog.instance i ON (i.tenant_id, i.id) = (r.tenant_id, r.instance_id)
          JOIN repository.digital_object o ON (o.tenant_id, o.id) = (r.tenant_id, r.digital_object_id)
          LEFT JOIN access.policy y ON (y.tenant_id, y.digital_object_id) = (r.tenant_id, r.digital_object_id)
          LEFT JOIN iam.person d ON (d.tenant_id, d.id) = (r.tenant_id, r.decided_by)
         WHERE (r.state = ${tab} OR (${tab} = 'expired' AND r.state = 'revoked')) AND (${after}::uuid IS NULL OR r.id > ${after}::uuid)
         ORDER BY r.id LIMIT ${PAGE + 1}`);
      const [counts] = await tx.query<Record<Tab, number>>(sql`
        SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending,
               count(*) FILTER (WHERE status = 'approved' AND valid_until > now() AND downloads_left > 0)::int AS approved,
               count(*) FILTER (WHERE status = 'declined')::int AS declined,
               count(*) FILTER (WHERE status IN ('expired','revoked') OR (status = 'approved' AND (valid_until <= now() OR downloads_left = 0)))::int AS expired
          FROM access.copy_request`);
      const page = rows.slice(0, PAGE);
      return {
        enabled: await this.copies.enabled(),
        counts: counts as Record<Tab, number>,
        requests: page.map(({ name, code, level, ...row }): InboxRow => ({ ...row, person: { name, code }, readOnly: readOnlyLevel(level) })),
        next: rows.length > PAGE ? (page.at(-1)?.id ?? null) : null,
        defaults: { days: DEFAULT_DAYS, downloads: DEFAULT_DOWNLOADS, maxDays: MAX_DAYS, maxDownloads: MAX_DOWNLOADS },
      };
    });
  }

  approve(staffId: string, id: string, body: Record<string, unknown>): Promise<{ readonly state: 'approved' }> {
    const days = whole(body.days, DEFAULT_DAYS, MAX_DAYS, 'days');
    const downloads = whole(body.downloads, DEFAULT_DOWNLOADS, MAX_DOWNLOADS, 'downloads');
    return this.db.transaction(async (tx) => {
      const { personId, objectId } = await this.take(tx, id, 'pending');
      const verdict = await this.copies.deliverable(tx, objectId, personId);
      if (verdict !== 'ok') throw fail('not_deliverable', 409, { reason: verdict });
      const [row] = await tx.query<{ validUntil: Date }>(sql`
        UPDATE access.copy_request
           SET status = 'approved', decided_by = ${staffId}, decided_at = now(), downloads_left = ${downloads},
               -- Hết ngày cuối cùng theo giờ Việt Nam, để ngày ghi trong thư và trên trang là ngày còn tải được.
               valid_until = ((access.today() + ${days}::int + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh') - interval '1 second'
         WHERE id = ${id} RETURNING valid_until AS "validUntil"`);
      const validUntil = (row as { validUntil: Date }).validUntil.toISOString();
      await audit(tx, staffId, 'copy_request.approve', ref(id), { objectId, days, downloads });
      await this.notifier.cancel(ref(id));
      await this.notifier.send({ personId, template: APPROVED, data: { validUntil, downloads }, ref: ref(id) });
      return { state: 'approved' as const };
    });
  }

  decline(staffId: string, id: string, body: Record<string, unknown>): Promise<{ readonly state: 'declined' }> {
    const reason = textOf(body.reason, 'reason', 'Hãy ghi lý do từ chối, bạn đọc sẽ thấy');
    return this.db.transaction(async (tx) => {
      const { personId, objectId } = await this.take(tx, id, 'pending');
      await tx.query(sql`
        UPDATE access.copy_request SET status = 'declined', decided_by = ${staffId}, decided_at = now(), decline_reason = ${reason} WHERE id = ${id}`);
      // Nhật ký giữ lâu hơn lý do, nên không chép lý do vào đó.
      await audit(tx, staffId, 'copy_request.decline', ref(id), { objectId });
      await this.notifier.cancel(ref(id));
      await this.notifier.send({ personId, template: DECLINED, data: {}, ref: ref(id) });
      return { state: 'declined' as const };
    });
  }

  /** Thu hồi bản sao đã duyệt: có hiệu lực ngay, kể cả với vé vừa cấp. */
  revoke(staffId: string, id: string): Promise<{ readonly state: 'revoked' }> {
    return this.db.transaction(async (tx) => {
      const { objectId } = await this.take(tx, id, 'approved');
      await tx.query(sql`UPDATE access.copy_request SET status = 'revoked', decided_by = ${staffId}, decided_at = now() WHERE id = ${id}`);
      await audit(tx, staffId, 'copy_request.revoke', ref(id), { objectId });
      await this.notifier.cancel(ref(id));
      return { state: 'revoked' as const };
    });
  }

  /** Việc nền: đóng yêu cầu đã hết hạn hay hết lượt, bỏ vé cũ, xoá lý do 12 tháng sau quyết định. */
  @BackgroundJob({ name: 'Dọn yêu cầu bản sao', everyMs: 60 * 60_000, scope: 'tenant' })
  async cleanUp(): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query(sql`UPDATE access.copy_request SET status = 'expired' WHERE status = 'approved' AND (valid_until <= now() OR downloads_left = 0)`);
      await tx.query(sql`DELETE FROM access.copy_download WHERE expires_at < now() - interval '1 day'`);
      await tx.query(sql`
        UPDATE access.copy_request SET reason = NULL, decline_reason = NULL, reason_purged_at = now()
         WHERE reason_purged_at IS NULL AND decided_at < now() - make_interval(months => ${REASON_MONTHS})`);
    });
  }

  /** Khoá yêu cầu rồi mới xét: hai thủ thư bấm cùng lúc thì người sau nhận 409. */
  private async take(tx: Tx, id: string, expected: 'pending' | 'approved') {
    const [row] = await tx.query<{ status: State; personId: string; objectId: string }>(sql`
      SELECT status, person_id AS "personId", digital_object_id AS "objectId" FROM access.copy_request WHERE id = ${id} FOR UPDATE`);
    if (!row) throw new NotFoundException('Không có yêu cầu này');
    if (row.status !== expected) throw fail('already_decided');
    return row;
  }

  /** Mới nhất trước. person_id luôn có trong điều kiện: thủ thư kho số cũng là bạn đọc, và RLS cho họ thấy yêu cầu của mọi người. */
  private read(tx: Tx, personId: string, instanceId: string | null): Promise<MyRequest[]> {
    return tx.query<MyRequest>(sql`
      SELECT c.id, c.digital_object_id AS "objectId", c.instance_id AS "instanceId", o.label, CASE WHEN i.visibility = 'public' THEN i.title END AS title,
             CASE WHEN c.status = 'approved' AND (c.valid_until <= now() OR c.downloads_left = 0) THEN 'expired' ELSE c.status END AS state,
             c.created_at AS "createdAt", c.valid_until AS "validUntil", c.downloads_left AS "downloadsLeft", c.decline_reason AS "declineReason"
        FROM access.copy_request c
        JOIN repository.digital_object o ON (o.tenant_id, o.id) = (c.tenant_id, c.digital_object_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (c.tenant_id, c.instance_id)
       WHERE c.person_id = ${personId} AND (${instanceId}::uuid IS NULL OR c.instance_id = ${instanceId}::uuid)
       ORDER BY c.id DESC LIMIT 100`);
  }
}
