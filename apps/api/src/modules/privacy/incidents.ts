import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit, invalid } from '../catalog/public.js';

const HOUR = 3_600_000;
/** Hạn báo cơ quan chuyên trách và, với dữ liệu vị trí, sinh trắc học, cả chủ thể (Luật 91/2025 Điều 23; Nghị định 356/2025 Điều 28, 29). */
export const REPORT_HOURS = 72;
/** Nhắc ở các mốc này (giờ kể từ lúc phát hiện). */
export const REMINDERS = [24, 48, 66] as const;
export const DATA_KINDS = ['identity', 'contact', 'loans', 'reading', 'fees', 'credentials', 'location', 'biometric', 'other'] as const;

interface Row {
  id: string; detectedAt: Date; description: string; dataKinds: string[]; affectedEstimate: number | null; sensitive: boolean; state: string;
  assessedBy: string | null; assessReason: string | null; noReportApprovedBy: string | null; reportedAt: Date | null; receiptNo: string | null;
  subjectsNotifiedAt: Date | null; createdBy: string; createdAt: Date; version: number;
}
/** Thêm các trường tính từ đồng hồ: hạn báo, còn bao nhiêu giờ, mốc nhắc gần nhất đã qua. Chưa đánh giá thì coi như phải báo. */
export function withClock(row: Row, now = new Date()) {
  const dueAt = new Date(row.detectedAt.getTime() + REPORT_HOURS * HOUR);
  const open = row.state === 'open' || row.state === 'must_report' || row.state === 'no_report_proposed';
  const hours = (now.getTime() - row.detectedAt.getTime()) / HOUR;
  return {
    ...row, dueAt, mustReport: row.state !== 'closed_no_report',
    hoursLeft: open ? Math.floor((dueAt.getTime() - now.getTime()) / HOUR) : null,
    overdue: open && now > dueAt,
    reminder: open ? ([...REMINDERS].reverse().find((h) => hours >= h) ?? null) : null,
  };
}

/** Bản nháp theo Điều 28 để người phụ trách chép sang Mẫu 08. Chỉ nêu điều đã ghi; điều chưa biết để trống cho người điền. */
export function draft(row: Row): string {
  return [
    'BẢN NHÁP thông báo vi phạm quy định về bảo vệ dữ liệu cá nhân (chép sang Mẫu 08, người phụ trách rà lại từng mục trước khi nộp)',
    `1. Thời điểm phát hiện: ${row.detectedAt.toISOString()}`,
    `2. Mô tả: ${row.description}`,
    `3. Loại dữ liệu bị ảnh hưởng: ${row.dataKinds.join(', ') || '(chưa ghi)'}${row.sensitive ? ' — có dữ liệu vị trí hoặc sinh trắc học' : ''}`,
    `4. Số chủ thể ước tính: ${row.affectedEstimate ?? '(chưa ghi)'}`,
    '5. Hậu quả, thiệt hại có thể xảy ra: (người phụ trách điền)',
    '6. Biện pháp đã và sẽ áp dụng: (người phụ trách điền)',
    '7. Đầu mối liên hệ của trường: (người phụ trách điền)',
  ].join('\n');
}

const KINDS = new Set<string>(DATA_KINDS);
const SENSITIVE = new Set(['location', 'biometric']);

@Injectable()
export class Incidents {
  constructor(@Inject(Database) private readonly db: Database) {}

  private rows(tx: Tx, id: string | null) {
    return tx.query<Row & Record<string, unknown>>(sql`
      SELECT id, detected_at AS "detectedAt", description, data_kinds AS "dataKinds", affected_estimate AS "affectedEstimate", sensitive, state,
             assessed_by AS "assessedBy", assess_reason AS "assessReason", no_report_approved_by AS "noReportApprovedBy", reported_at AS "reportedAt",
             receipt_no AS "receiptNo", subjects_notified_at AS "subjectsNotifiedAt", created_by AS "createdBy", created_at AS "createdAt", version
        FROM privacy.incident WHERE (${id}::uuid IS NULL OR id = ${id}) ORDER BY detected_at DESC LIMIT 200`);
  }

  private async load(tx: Tx, id: string, lock = false): Promise<Row> {
    if (lock) await tx.query(sql`SELECT 1 FROM privacy.incident WHERE id = ${id} FOR UPDATE`);
    const [row] = await this.rows(tx, id);
    if (!row) throw new NotFoundException();
    return row;
  }

  private async event(tx: Tx, id: string, actor: string, event: string, detail: object = {}): Promise<void> {
    await tx.query(sql`INSERT INTO privacy.incident_event (incident_id, actor_id, event, detail) VALUES (${id}, ${actor}, ${event}, ${JSON.stringify(detail)})`);
  }

  private async checked(tx: Tx, id: string, version: unknown): Promise<Row> {
    if (typeof version !== 'number') throw invalid({ version: 'Thiếu phiên bản của sự cố' });
    const row = await this.load(tx, id, true);
    if (row.version !== version) throw new ConflictException({ message: 'Sự cố vừa được người khác sửa', current: row });
    return row;
  }

  list() {
    return this.db.transaction(async (tx) => ({ incidents: (await this.rows(tx, null)).map((row) => withClock(row)) }));
  }

  detail(id: string) {
    return this.db.transaction(async (tx) => {
      const row = await this.load(tx, id);
      const events = await tx.query(sql`
        SELECT e.at, e.event, e.detail, a.full_name AS "actorName" FROM privacy.incident_event e
          JOIN iam.person a ON (a.tenant_id, a.id) = (e.tenant_id, e.actor_id) WHERE e.incident_id = ${id} ORDER BY e.at, e.id`);
      return { incident: withClock(row), events, draft: draft(row) };
    });
  }

  create(body: Record<string, unknown>, officerId: string) {
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (!description || description.length > 4000) throw invalid({ description: 'Hãy mô tả sự cố, tối đa 4000 ký tự' });
    const kinds = Array.isArray(body.dataKinds) ? body.dataKinds : [];
    if (!kinds.every((k) => typeof k === 'string' && KINDS.has(k))) throw invalid({ dataKinds: `Loại dữ liệu phải thuộc: ${DATA_KINDS.join(', ')}` });
    const affected = body.affected === undefined || body.affected === null ? null : body.affected;
    if (affected !== null && (typeof affected !== 'number' || !Number.isInteger(affected) || affected < 0)) throw invalid({ affected: 'Số người phải là số nguyên không âm' });
    const detected = body.detectedAt === undefined ? new Date() : new Date(String(body.detectedAt));
    if (Number.isNaN(detected.getTime()) || detected.getTime() > Date.now() + 5 * 60_000) throw invalid({ detectedAt: 'Thời điểm phát hiện không hợp lệ' });
    const sensitive = (kinds as string[]).some((k) => SENSITIVE.has(k));
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO privacy.incident (detected_at, description, data_kinds, affected_estimate, sensitive, created_by)
        VALUES (${detected}, ${description}, ${kinds as string[]}, ${affected}, ${sensitive}, ${officerId}) RETURNING id`);
      await this.event(tx, row!.id, officerId, 'created');
      await audit(tx, officerId, 'privacy.incident.created', row!.id, { kinds, sensitive });
      return withClock(await this.load(tx, row!.id));
    });
  }

  /** Kết luận phải báo, hoặc đề nghị "không phải báo" (cần người thứ hai duyệt). */
  assess(id: string, version: unknown, body: Record<string, unknown>, officerId: string) {
    if (typeof body.needsReport !== 'boolean') throw invalid({ needsReport: 'Hãy chọn phải báo hoặc không phải báo' });
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!body.needsReport && (!reason || reason.length > 2000)) throw invalid({ reason: 'Kết luận không phải báo cần ghi lý do, tối đa 2000 ký tự' });
    return this.db.transaction(async (tx) => {
      const row = await this.checked(tx, id, version);
      if (row.state !== 'open') throw new ConflictException('Sự cố đã được đánh giá');
      const state = body.needsReport ? 'must_report' : 'no_report_proposed';
      await tx.query(sql`UPDATE privacy.incident SET state = ${state}, assessed_by = ${officerId}, assess_reason = ${reason || null}, version = version + 1 WHERE id = ${id}`);
      await this.event(tx, id, officerId, 'assessed', { needsReport: body.needsReport });
      await audit(tx, officerId, 'privacy.incident.assessed', id, { needsReport: body.needsReport });
      return withClock(await this.load(tx, id));
    });
  }

  approveNoReport(id: string, version: unknown, officerId: string) {
    return this.db.transaction(async (tx) => {
      const row = await this.checked(tx, id, version);
      if (row.state !== 'no_report_proposed') throw new ConflictException('Sự cố không ở bước chờ duyệt kết luận không phải báo');
      if (row.assessedBy === officerId) throw new ConflictException('Người duyệt phải khác người đánh giá');
      await tx.query(sql`UPDATE privacy.incident SET state = 'closed_no_report', no_report_approved_by = ${officerId}, version = version + 1 WHERE id = ${id}`);
      await this.event(tx, id, officerId, 'no_report_approved');
      await audit(tx, officerId, 'privacy.incident.no_report_approved', id, {});
      return withClock(await this.load(tx, id));
    });
  }

  /** Người phụ trách đã nộp ngoài hệ thống và ghi số biên nhận. */
  reported(id: string, version: unknown, receipt: unknown, officerId: string) {
    const no = typeof receipt === 'string' ? receipt.trim() : '';
    if (!no || no.length > 200) throw invalid({ receipt: 'Hãy nhập số biên nhận, tối đa 200 ký tự' });
    return this.db.transaction(async (tx) => {
      const row = await this.checked(tx, id, version);
      if (row.state === 'closed_no_report' || row.state === 'reported') throw new ConflictException('Sự cố đã đóng');
      if (row.state === 'no_report_proposed') throw new ConflictException('Đang chờ duyệt kết luận không phải báo; từ chối kết luận đó trước khi ghi biên nhận');
      await tx.query(sql`UPDATE privacy.incident SET state = 'reported', reported_at = now(), receipt_no = ${no}, version = version + 1 WHERE id = ${id}`);
      await this.event(tx, id, officerId, 'reported', { receipt: no });
      await audit(tx, officerId, 'privacy.incident.reported', id, {});
      return withClock(await this.load(tx, id));
    });
  }

  subjectsNotified(id: string, version: unknown, officerId: string) {
    return this.db.transaction(async (tx) => {
      await this.checked(tx, id, version);
      await tx.query(sql`UPDATE privacy.incident SET subjects_notified_at = coalesce(subjects_notified_at, now()), version = version + 1 WHERE id = ${id}`);
      await this.event(tx, id, officerId, 'subjects_notified');
      await audit(tx, officerId, 'privacy.incident.subjects_notified', id, {});
      return withClock(await this.load(tx, id));
    });
  }
}
