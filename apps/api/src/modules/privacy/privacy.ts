import { ConflictException, HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit, invalid } from '../catalog/public.js';
import { addDays, ACK_WORKING_DAYS, addWorkingDays, DAYS, KINDS, type Kind } from './deadlines.js';
import { type Cell, EXPORT_LIMIT, type Hold, type Row } from './public/source.js';
import { CONSENT_VERSION, consentStates, PURPOSES, type Purpose, recordConsent } from './public/consent.js';
import { PersonalDataRegistry } from './registry.js';
import { zip } from './zip.js';

export const MAX_EXPORTS_PER_DAY = 3;
/** Người dùng tự gửi; xuất và đổi đồng ý xong ngay nên không qua đây. */
const MANUAL: readonly Kind[] = ['rectify', 'erase', 'restrict', 'object'];
const IMMEDIATE_STATES = ['received', 'responded', 'processing'];

interface RequestRow {
  id: string; kind: Kind; state: string; detail: string | null; receivedAt: Date; ackDueAt: Date; dueAt: Date;
  extendedUntil: Date | null; respondedAt: Date | null; closedAt: Date | null; outcome: string | null;
}

/** CSV: BOM cho Excel, và ô bắt đầu bằng = + - @ không thành công thức. */
function csvOf(rows: readonly Row[]): string {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value: Cell | undefined): string => {
    const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  const lines = [columns.map((c) => cell(c)), ...rows.map((row) => columns.map((c) => cell(row[c])))];
  return `\ufeff${lines.map((line) => line.join(',')).join('\r\n')}\r\n`;
}

const README = `Gói dữ liệu cá nhân của bạn / Your personal data package

- du-lieu.json: toàn bộ, đủ cấu trúc / everything, structured.
- <nguồn>/<bảng>.csv: từng bảng, mở bằng Excel / one CSV per table, opens in Excel.
- Mỗi nguồn có mục đích và thời hạn lưu trong du-lieu.json (phần "nguon") / purposes and retention are in du-lieu.json ("nguon").
- Tên và mã của nhân viên đã xử lý, khoá bí mật, thông tin của người khác không có trong gói / staff identities, secrets and other people's data are not included.
- "cat" ở phần "truncated" nghĩa là bảng có nhiều hơn ${EXPORT_LIMIT} dòng và đã bị cắt / "truncated" lists tables cut at ${EXPORT_LIMIT} rows.
`;

/** Dữ liệu của tôi (docs/dac-ta/phap-ly-vn.md, mục 3.1 và 3.2). Mọi hàm nhận mã người từ phiên, không từ tham số. */
@Injectable()
export class Privacy {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(PersonalDataRegistry) private readonly registry: PersonalDataRegistry,
  ) {}

  overview(personId: string) {
    return this.db.transaction(async (tx) => {
      const sources = [];
      const holds: { source: string; code: string; message: Hold['message'] }[] = [];
      for (const def of this.registry.list()) {
        const data = await def.export(tx, personId);
        sources.push({
          key: def.key, label: def.label, purpose: def.purpose, keep: def.keep, basis: def.basis,
          counts: Object.fromEntries(Object.entries(data).map(([name, rows]) => [name, rows.length])),
        });
        for (const hold of (await def.holds?.(tx, personId)) ?? []) holds.push({ source: def.key, ...hold });
      }
      return { sources, holds, consents: await consentStates(tx, personId), consentVersion: CONSENT_VERSION, requests: await this.requests(tx, personId) };
    });
  }

  private requests(tx: Tx, personId: string) {
    return tx.query<RequestRow & Record<string, unknown>>(sql`
      SELECT id, kind, state, detail, received_at AS "receivedAt", ack_due_at AS "ackDueAt", due_at AS "dueAt",
               extended_until AS "extendedUntil", responded_at AS "respondedAt", closed_at AS "closedAt", outcome FROM privacy.request WHERE person_id = ${personId} ORDER BY received_at DESC LIMIT 100`);
  }

  /** Gói ZIP, dựng trong bộ nhớ, không lưu trên máy chủ. Mỗi lần xuất ghi một yêu cầu đã xong làm bằng chứng. */
  exportZip(personId: string): Promise<Buffer> {
    return this.db.transaction(async (tx) => {
      const [used] = await tx.query<{ n: string }>(sql`
        SELECT count(*) AS n FROM privacy.request WHERE person_id = ${personId} AND kind = 'export' AND received_at > now() - interval '1 day'`);
      if (Number(used!.n) >= MAX_EXPORTS_PER_DAY) throw new HttpException({ message: 'Hôm nay bạn đã xuất đủ số lần cho phép, hãy thử lại sau' }, 429);
      const files: { name: string; data: Buffer }[] = [];
      const all: Record<string, unknown> = {};
      const meta: Record<string, unknown> = {};
      const truncated: string[] = [];
      for (const def of this.registry.list()) {
        const data = await def.export(tx, personId);
        all[def.key] = data;
        meta[def.key] = { label: def.label, purpose: def.purpose, keep: def.keep, basis: def.basis };
        for (const [name, rows] of Object.entries(data)) {
          if (rows.length >= EXPORT_LIMIT) truncated.push(`${def.key}/${name}`);
          if (rows.length) files.push({ name: `${def.key}/${name}.csv`, data: Buffer.from(csvOf(rows), 'utf8') });
        }
      }
      const json = { phienBan: 1, xuatLuc: new Date().toISOString(), nguon: meta, truncated, ...all };
      files.unshift({ name: 'du-lieu.json', data: Buffer.from(`${JSON.stringify(json, null, 2)}\n`, 'utf8') }, { name: 'doc-truoc.txt', data: Buffer.from(README, 'utf8') });
      await this.record(tx, personId, 'export', 'done', 'exported', { sources: this.registry.list().length, files: files.length });
      await audit(tx, personId, 'privacy.export', personId, { files: files.length, truncated: truncated.length });
      return zip(files);
    });
  }

  /** Yêu cầu tự phục vụ đã xong ngay: vẫn ghi một dòng để có bằng chứng. */
  private async record(tx: Tx, personId: string, kind: Kind, state: 'done', event: 'exported' | 'done', detail: object): Promise<string> {
    const now = new Date();
    const [row] = await tx.query<{ id: string }>(sql`
      INSERT INTO privacy.request (person_id, kind, state, received_at, ack_due_at, due_at, responded_at, closed_at)
      VALUES (${personId}, ${kind}, ${state}, ${now}, ${now}, ${now}, ${now}, ${now}) RETURNING id`);
    await tx.query(sql`INSERT INTO privacy.request_event (request_id, actor_id, event, detail) VALUES (${row!.id}, ${personId}, ${event}, ${JSON.stringify(detail)})`);
    return row!.id;
  }

  setConsent(personId: string, purpose: unknown, granted: unknown) {
    if (typeof purpose !== 'string' || !(PURPOSES as readonly string[]).includes(purpose)) throw new NotFoundException();
    if (typeof granted !== 'boolean') throw invalid({ granted: 'Hãy chọn đồng ý hoặc không' });
    return this.db.transaction(async (tx) => {
      const before = (await consentStates(tx, personId)).find((s) => s.purpose === purpose)!;
      if (before.granted === granted) return { consents: await consentStates(tx, personId) };
      await recordConsent(tx, personId, purpose as Purpose, granted);
      // Giữ lịch sử mượn có hai nơi ghi: cài đặt cũ trong hồ sơ vẫn là nơi việc nền ẩn danh đọc.
      if (purpose === 'history') await tx.query(sql`UPDATE iam.person SET keep_history = ${granted} WHERE id = ${personId}`);
      if (!granted) await this.record(tx, personId, 'withdraw', 'done', 'done', { purpose });
      await audit(tx, personId, 'privacy.consent.changed', personId, { purpose, granted });
      return { consents: await consentStates(tx, personId) };
    });
  }

  create(personId: string, kind: unknown, detail: unknown) {
    if (typeof kind !== 'string' || !(MANUAL as readonly string[]).includes(kind)) {
      throw invalid({ kind: `Loại yêu cầu phải là một trong: ${MANUAL.join(', ')}` });
    }
    const note = typeof detail === 'string' ? detail.trim() : '';
    if (note.length > 2000) throw invalid({ detail: 'Tối đa 2000 ký tự' });
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const [open] = await tx.query(sql`
        SELECT 1 FROM privacy.request WHERE person_id = ${personId} AND kind = ${kind} AND closed_at IS NULL`);
      if (open) throw new ConflictException('Bạn đã có yêu cầu loại này đang xử lý');
      const [row] = await tx.query<RequestRow & Record<string, unknown>>(sql`
        INSERT INTO privacy.request (person_id, kind, detail, received_at, ack_due_at, due_at)
        VALUES (${personId}, ${kind}, ${note || null}, ${now}, ${addWorkingDays(now, ACK_WORKING_DAYS)}, ${addDays(now, DAYS[kind as Kind])})
        RETURNING id, kind, state, detail, received_at AS "receivedAt", ack_due_at AS "ackDueAt", due_at AS "dueAt",
               extended_until AS "extendedUntil", responded_at AS "respondedAt", closed_at AS "closedAt", outcome`);
      await tx.query(sql`INSERT INTO privacy.request_event (request_id, actor_id, event) VALUES (${row!.id}, ${personId}, 'received')`);
      await audit(tx, personId, 'privacy.request.created', row!.id, { kind });
      return row!;
    });
  }

  cancel(personId: string, id: string) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ id: string }>(sql`
        UPDATE privacy.request SET state = 'cancelled', closed_at = now(), version = version + 1
         WHERE id = ${id} AND person_id = ${personId} AND state = ANY (${IMMEDIATE_STATES}::text[]) RETURNING id`);
      if (!row) throw new NotFoundException('Không còn yêu cầu này, hoặc đã xử lý xong');
      await tx.query(sql`INSERT INTO privacy.request_event (request_id, actor_id, event) VALUES (${id}, ${personId}, 'cancelled')`);
      await audit(tx, personId, 'privacy.request.cancelled', id, {});
      return { id };
    });
  }
}

export { KINDS };
