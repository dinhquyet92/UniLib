import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import type { Features } from '../events/public/features.js';
import { FEATURE } from './eresources.js';

type Raw = Record<string, unknown>;

/** Điều khoản theo hiểu biết chung về licence (FOLIO chưa xác minh), docs/dac-ta/ill-nhan-authority.md mục 3.4.1. */
export const TERMS = {
  ill_print: 'Liên thư viện, bản in',
  ill_electronic: 'Liên thư viện, bản điện tử',
  course_pack: 'Tập bài giảng',
  reserves: 'Học liệu giữ riêng cho học phần',
  text_data_mining: 'Khai phá văn bản và dữ liệu',
  walk_in: 'Người dùng tại chỗ',
  remote_access: 'Truy cập từ xa',
  perpetual_access: 'Quyền truy cập vĩnh viễn',
  archival: 'Lưu trữ',
  authorized_users: 'Phạm vi người dùng được phép',
  concurrent_users: 'Số người dùng đồng thời',
} as const;
export const TERM_VALUES = ['permitted', 'restricted', 'prohibited', 'unknown'] as const;
export const LICENCE_STATUS = ['draft', 'active', 'expired'] as const;
export const AGREEMENT_STATUS = ['draft', 'active', 'closed'] as const;
/** Sắp tới hạn huỷ trong ngần này ngày thì đánh dấu và phát sự kiện. */
export const CANCEL_DAYS = 30;

const clean = (value: unknown) => (typeof value === 'string' ? value.replace(/[\p{C}\s]+/gu, ' ').trim() : '');
const text = (value: unknown, max: number) => {
  const out = typeof value === 'string' ? value.replace(/[^\P{C}\n]/gu, '').trim() : '';
  return { out: out || null, tooLong: out.length > max };
};
const date = (value: unknown): string | null | undefined => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value) ? value : undefined;
};
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);


/** Hợp đồng CSDL (licence) và thoả thuận. Cờ `acquisitions` dùng chung với phần cơ sở dữ liệu mua. */
export class Licences {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
  ) {}

  async requireOn(): Promise<void> {
    if (!(await this.features.isOn(FEATURE))) throw new ConflictException({ code: 'feature_off', message: 'Tính năng cơ sở dữ liệu mua đang tắt. Quản trị trường bật ở mục Tính năng.' });
  }

  async list() {
    const enabled = await this.features.isOn(FEATURE);
    return this.db.transaction(async (tx) => {
      const licences = await tx.query<{
        id: string; name: string; licensor: string | null; startsOn: string | null; endsOn: string | null; note: string | null; status: string; daysLeft: number | null;
      }>(sql`
        SELECT id, name, licensor, starts_on::text AS "startsOn", ends_on::text AS "endsOn", note, status,
               (ends_on - (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS "daysLeft"
          FROM eresource.licence ORDER BY name`);
      const terms = await tx.query<{ licenceId: string; term: string; value: string; note: string | null }>(sql`
        SELECT licence_id AS "licenceId", term, value, note FROM eresource.licence_term ORDER BY term`);
      const agreements = await tx.query<{
        id: string; name: string; resourceId: string; resourceName: string; licenceId: string | null; autoRenew: boolean; noticeDays: number;
        cancelBy: string | null; status: string; note: string | null; cancelDaysLeft: number | null; subscriptionEnds: string | null;
      }>(sql`
        SELECT a.id, a.name, a.resource_id AS "resourceId", r.name AS "resourceName", a.licence_id AS "licenceId", a.auto_renew AS "autoRenew",
               a.notice_days AS "noticeDays", a.cancel_by::text AS "cancelBy", a.status, a.note, (a.cancel_by - (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS "cancelDaysLeft",
               (SELECT max(s.ends_on)::text FROM eresource.subscription s WHERE (s.tenant_id, s.resource_id) = (a.tenant_id, a.resource_id)) AS "subscriptionEnds"
          FROM eresource.agreement a JOIN eresource.resource r ON (r.tenant_id, r.id) = (a.tenant_id, a.resource_id)
         ORDER BY a.name`);
      const resources = await tx.query<{ id: string; name: string }>(sql`SELECT id, name FROM eresource.resource ORDER BY name`);
      return {
        enabled,
        cancelDays: CANCEL_DAYS,
        termNames: TERMS,
        resources,
        licences: licences.map((licence) => ({ ...licence, terms: terms.filter(({ licenceId }) => licenceId === licence.id).map(({ licenceId: _, ...t }) => t) })),
        agreements,
      };
    });
  }

  private licenceFields(body: Raw) {
    const errors: Record<string, string> = {};
    const name = clean(body.name);
    const licensor = clean(body.licensor) || null;
    const startsOn = date(body.startsOn);
    const endsOn = date(body.endsOn);
    const note = text(body.note, 2000);
    const status = body.status ?? 'draft';
    if (!name || name.length > 200) errors.name = 'Hãy nhập tên, tối đa 200 ký tự';
    if (licensor && licensor.length > 200) errors.licensor = 'Dài quá 200 ký tự';
    if (startsOn === undefined) errors.startsOn = 'Ngày không hợp lệ';
    if (endsOn === undefined) errors.endsOn = 'Ngày không hợp lệ';
    else if (startsOn && endsOn && endsOn < startsOn) errors.endsOn = 'Ngày kết thúc không trước ngày bắt đầu';
    if (note.tooLong) errors.note = 'Dài quá 2000 ký tự';
    if (!oneOf(LICENCE_STATUS, status)) errors.status = 'Trạng thái không hợp lệ';
    const terms: { term: string; value: string; note: string | null }[] = [];
    if (body.terms !== undefined) {
      if (!Array.isArray(body.terms)) errors.terms = 'Danh sách điều khoản không hợp lệ';
      else {
        const seen = new Set<string>();
        for (const item of body.terms as Raw[]) {
          const term = item?.term;
          const termNote = text(item?.note, 1000);
          if (typeof term !== 'string' || !(term in TERMS) || seen.has(term)) errors.terms = 'Điều khoản không có trong danh sách hoặc bị lặp';
          else if (!oneOf(TERM_VALUES, item.value)) errors.terms = `Giá trị của “${TERMS[term as keyof typeof TERMS]}” không hợp lệ`;
          else if (termNote.tooLong) errors.terms = 'Ghi chú điều khoản dài quá 1000 ký tự';
          else {
            seen.add(term);
            terms.push({ term, value: item.value as string, note: termNote.out });
          }
        }
      }
    }
    if (Object.keys(errors).length) throw invalid(errors);
    return { name, licensor, startsOn: startsOn as string | null, endsOn: endsOn as string | null, note: note.out, status: status as string, terms: body.terms === undefined ? null : terms };
  }

  async saveLicence(id: string | null, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    const f = this.licenceFields(body);
    return this.db.transaction(async (tx) => {
      const [taken] = await tx.query(sql`SELECT 1 FROM eresource.licence WHERE name = ${f.name} AND id IS DISTINCT FROM ${id}::uuid`);
      if (taken) throw invalid({ name: 'Đã có hợp đồng mang tên này' });
      // Đổi ngày kết thúc thì nhắc lại từ đầu (gia hạn rồi lại sắp hết).
      const [row] = id
        ? await tx.query<{ id: string }>(sql`
            UPDATE eresource.licence SET name = ${f.name}, licensor = ${f.licensor}, starts_on = ${f.startsOn}, ends_on = ${f.endsOn},
                   note = ${f.note}, status = ${f.status},
                   expiry_notified_at = CASE WHEN ends_on IS DISTINCT FROM ${f.endsOn}::date THEN NULL ELSE expiry_notified_at END
             WHERE id = ${id} RETURNING id`)
        : await tx.query<{ id: string }>(sql`
            INSERT INTO eresource.licence (name, licensor, starts_on, ends_on, note, status)
            VALUES (${f.name}, ${f.licensor}, ${f.startsOn}, ${f.endsOn}, ${f.note}, ${f.status}) RETURNING id`);
      if (!row) throw new NotFoundException();
      if (f.terms) {
        await tx.query(sql`DELETE FROM eresource.licence_term WHERE licence_id = ${row.id}`);
        if (f.terms.length) {
          await tx.query(sql`
            INSERT INTO eresource.licence_term (licence_id, term, value, note)
            SELECT ${row.id}, * FROM unnest(${f.terms.map((t) => t.term)}::text[], ${f.terms.map((t) => t.value)}::text[], ${f.terms.map((t) => t.note)}::text[])`);
        }
      }
      await audit(tx, actor, id ? 'eresource.licence.update' : 'eresource.licence.create', `licence:${row.id}`, { name: f.name, status: f.status, endsOn: f.endsOn, terms: f.terms?.length });
      return { id: row.id };
    });
  }

  async removeLicence(id: string, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const [used] = await tx.query(sql`SELECT 1 FROM eresource.agreement WHERE licence_id = ${id} LIMIT 1`);
      if (used) throw new ConflictException({ code: 'in_use', message: 'Còn thoả thuận dùng hợp đồng này. Gỡ hợp đồng khỏi thoả thuận trước.' });
      const [row] = await tx.query<{ name: string }>(sql`DELETE FROM eresource.licence WHERE id = ${id} RETURNING name`);
      if (!row) throw new NotFoundException();
      await audit(tx, actor, 'eresource.licence.delete', `licence:${id}`, row);
      return { id };
    });
  }

  private async agreementFields(tx: import('../../database/database.js').Tx, body: Raw) {
    const errors: Record<string, string> = {};
    const name = clean(body.name);
    const note = text(body.note, 2000);
    const cancelBy = date(body.cancelBy);
    const noticeDays = body.noticeDays ?? 60;
    const status = body.status ?? 'draft';
    const resourceId = body.resourceId;
    const licenceId = body.licenceId || null;
    if (!name || name.length > 200) errors.name = 'Hãy nhập tên, tối đa 200 ký tự';
    if (!uuid(resourceId)) errors.resourceId = 'Hãy chọn cơ sở dữ liệu';
    if (licenceId !== null && !uuid(licenceId)) errors.licenceId = 'Hợp đồng không hợp lệ';
    if (cancelBy === undefined) errors.cancelBy = 'Ngày không hợp lệ';
    if (typeof noticeDays !== 'number' || !Number.isInteger(noticeDays) || noticeDays < 0 || noticeDays > 365) errors.noticeDays = 'Số ngày từ 0 đến 365';
    if (note.tooLong) errors.note = 'Dài quá 2000 ký tự';
    if (!oneOf(AGREEMENT_STATUS, status)) errors.status = 'Trạng thái không hợp lệ';
    if (typeof body.autoRenew !== 'boolean' && body.autoRenew !== undefined) errors.autoRenew = 'Giá trị không hợp lệ';
    if (!Object.keys(errors).length) {
      const [resource] = await tx.query(sql`SELECT 1 FROM eresource.resource WHERE id = ${resourceId as string}`);
      if (!resource) errors.resourceId = 'Không còn cơ sở dữ liệu này';
      if (licenceId) {
        const [licence] = await tx.query(sql`SELECT 1 FROM eresource.licence WHERE id = ${licenceId as string}`);
        if (!licence) errors.licenceId = 'Không còn hợp đồng này';
      }
    }
    if (Object.keys(errors).length) throw invalid(errors);
    return { name, resourceId: resourceId as string, licenceId: licenceId as string | null, cancelBy: cancelBy as string | null, noticeDays: noticeDays as number, status: status as string, note: note.out, autoRenew: body.autoRenew === true };
  }

  async saveAgreement(id: string | null, body: Raw, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const f = await this.agreementFields(tx, body);
      const [row] = id
        ? await tx.query<{ id: string }>(sql`
            UPDATE eresource.agreement SET name = ${f.name}, resource_id = ${f.resourceId}, licence_id = ${f.licenceId}, auto_renew = ${f.autoRenew},
                   notice_days = ${f.noticeDays}, cancel_by = ${f.cancelBy}, status = ${f.status}, note = ${f.note},
                   notice_notified_at = CASE WHEN cancel_by IS DISTINCT FROM ${f.cancelBy}::date THEN NULL ELSE notice_notified_at END
             WHERE id = ${id} RETURNING id`)
        : await tx.query<{ id: string }>(sql`
            INSERT INTO eresource.agreement (name, resource_id, licence_id, owner_id, auto_renew, notice_days, cancel_by, status, note)
            VALUES (${f.name}, ${f.resourceId}, ${f.licenceId}, ${actor}, ${f.autoRenew}, ${f.noticeDays}, ${f.cancelBy}, ${f.status}, ${f.note}) RETURNING id`);
      if (!row) throw new NotFoundException();
      await audit(tx, actor, id ? 'eresource.agreement.update' : 'eresource.agreement.create', `agreement:${row.id}`, { name: f.name, resourceId: f.resourceId, licenceId: f.licenceId, status: f.status, cancelBy: f.cancelBy });
      return { id: row.id };
    });
  }

  async removeAgreement(id: string, user: Principal) {
    await this.requireOn();
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ name: string }>(sql`DELETE FROM eresource.agreement WHERE id = ${id} RETURNING name`);
      if (!row) throw new NotFoundException();
      await audit(tx, actor, 'eresource.agreement.delete', `agreement:${id}`, row);
      return { id };
    });
  }
}
