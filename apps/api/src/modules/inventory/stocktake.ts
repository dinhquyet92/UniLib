import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { InventoryEvents } from '@unilib/contracts/events/inventory';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { emitter } from '../events/public/emit.js';

const emit = emitter<InventoryEvents>();
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const MAX_CODES = 500;
/** Số dòng chênh lệch hiện trên màn hình; đủ cả thì tải CSV. */
const SHOWN = 500;

export type FindingKind = 'missing' | 'misplaced' | 'wrong_library' | 'on_loan' | 'reserved' | 'lost_found' | 'unknown';
export const KIND_LABEL: Record<FindingKind, string> = {
  missing: 'Không thấy trên kệ', misplaced: 'Sai kệ', wrong_library: 'Sách của cơ sở khác', on_loan: 'Sổ ghi đang cho mượn',
  reserved: 'Đang giữ cho người đặt trước', lost_found: 'Đã ghi mất hoặc thanh lý', unknown: 'Mã không có trong hệ thống',
};

interface Session {
  id: string; libraryId: string; library: Record<string, string>; name: string; shelfPrefix: string | null;
  startedAt: string; closedAt: string | null; expected: number | null;
}
interface Judged {
  code: string; itemId: string | null; title: string | null; barcode: string | null;
  shelf: string | null; expectedShelf: string | null; kind: FindingKind | null;
}

const covered = (user: Principal) => user.roles.filter(({ role }) => role === 'inventory_clerk').map(({ libraryId }) => libraryId);
const covers = (user: Principal, libraryId: string) => covered(user).some((at) => at === null || at === libraryId);

@Injectable()
export class Stocktake {
  constructor(@Inject(Database) private readonly db: Database) {}

  list(user: Principal) {
    return this.db.transaction(async (tx) => {
      const libraries = (await tx.query<{ id: string; code: string; name: Record<string, string> }>(sql`
        SELECT id, code, name FROM iam.library ORDER BY code`)).filter(({ id }) => covers(user, id));
      const sessions = await tx.query<Session & { scanned: number; findings: number }>(sql`
        SELECT x.id, x.library_id AS "libraryId", l.name AS library, x.name, x.shelf_prefix AS "shelfPrefix",
               x.started_at AS "startedAt", x.closed_at AS "closedAt", x.expected,
               (SELECT count(*)::int FROM inventory.scan s WHERE s.tenant_id = x.tenant_id AND s.session_id = x.id) AS scanned,
               (SELECT count(*)::int FROM inventory.finding f WHERE f.tenant_id = x.tenant_id AND f.session_id = x.id) AS findings
          FROM inventory.session x JOIN iam.library l ON (l.tenant_id, l.id) = (x.tenant_id, x.library_id)
         WHERE x.library_id = ANY (${libraries.map(({ id }) => id)}::uuid[])
         ORDER BY x.closed_at IS NOT NULL, x.started_at DESC LIMIT 100`);
      return { libraries, sessions };
    });
  }

  open(body: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    const libraryId = typeof body.libraryId === 'string' && UUID.test(body.libraryId) ? body.libraryId.toLowerCase() : null;
    const name = clean(body.name, 100);
    const shelfPrefix = clean(body.shelfPrefix, 50);
    const errors: Record<string, string> = {};
    if (!libraryId) errors.libraryId = 'Hãy chọn cơ sở';
    if (!name) errors.name = 'Hãy đặt tên đợt, tối đa 100 ký tự';
    if (shelfPrefix === null && body.shelfPrefix !== undefined && body.shelfPrefix !== '') errors.shelfPrefix = 'Tiền tố kệ tối đa 50 ký tự';
    if (Object.keys(errors).length) throw invalid(errors);
    if (!covers(user, libraryId!)) throw new ForbiddenException('Bạn không kiểm kê cơ sở này');
    return this.db.transaction(async (tx) => {
      const [library] = await tx.query(sql`SELECT 1 AS ok FROM iam.library WHERE id = ${libraryId}`);
      if (!library) throw invalid({ libraryId: 'Không có cơ sở này' });
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO inventory.session (library_id, name, shelf_prefix, started_by) VALUES (${libraryId}, ${name}, ${shelfPrefix}, ${actor})
        ON CONFLICT (tenant_id, library_id, coalesce(shelf_prefix, '')) WHERE closed_at IS NULL DO NOTHING RETURNING id`);
      if (!row) throw new ConflictException({ code: 'already_open', message: 'Phạm vi này đang có một đợt chưa chốt' });
      await audit(tx, actor, 'inventory.session.open', `inventory:${row.id}`, { libraryId, shelfPrefix });
      return row;
    });
  }

  view(id: string, user: Principal) {
    return this.db.transaction(async (tx) => {
      const session = await this.session(tx, id, user);
      const [progress] = await tx.query<{ scanned: number; expected: number; found: number }>(sql`
        SELECT (SELECT count(*)::int FROM inventory.scan WHERE session_id = ${id}) AS scanned,
               count(*)::int AS expected,
               count(*) FILTER (WHERE EXISTS (SELECT FROM inventory.scan s WHERE s.session_id = ${id} AND s.item_id = e.item_id))::int AS found
          FROM inventory.expected_item e WHERE e.session_id = ${id}`);
      const recent = await tx.query<Judged>(sql`
        SELECT code, item_id AS "itemId",
               repository.shown_title(tenant_id, (SELECT t.instance_id FROM catalog.item t WHERE t.id = item_id), title) AS title, barcode, shelf, expected_shelf AS "expectedShelf", kind
          FROM inventory.judged_scan WHERE session_id = ${id} ORDER BY scanned_at DESC, code LIMIT 30`);
      const counts = await this.counts(tx, id);
      const findings = session.closedAt ? await this.findings(tx, id, SHOWN) : [];
      return {
        session,
        // Đã chốt thì số đáng lẽ trên kệ là số chụp lúc chốt, không tính lại theo kho hôm nay.
        progress: session.closedAt ? { scanned: progress!.scanned, expected: session.expected!, found: session.expected! - (counts.missing ?? 0) } : progress!,
        recent, counts, findings,
      };
    });
  }

  scan(id: string, body: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    const shelf = clean(body.shelf, 50);
    if (shelf === null && body.shelf !== undefined && body.shelf !== '') throw invalid({ shelf: 'Mã kệ tối đa 50 ký tự' });
    const raw = Array.isArray(body.codes) ? body.codes : [];
    const codes = [...new Set(raw.map((code) => (typeof code === 'string' ? code.trim() : '')).filter(Boolean))];
    if (!codes.length || raw.length > MAX_CODES || codes.some((code) => !/^[^\p{C}]{1,128}$/u.test(code))) {
      throw invalid({ codes: `Gửi 1 đến ${MAX_CODES} mã, mỗi mã tối đa 128 ký tự` });
    }
    return this.db.transaction(async (tx) => {
      // Giữ chung với các lượt quét khác; lúc chốt giữ riêng, nên không lượt quét nào lọt vào sau khi đã tính chênh lệch.
      const session = await this.session(tx, id, user, 'share');
      if (session.closedAt) throw closed();
      await tx.query(sql`
        INSERT INTO inventory.scan (session_id, code, item_id, shelf, scanned_by)
        SELECT ${id}, t.code, i.id, ${shelf}, ${actor}
          FROM unnest(${codes}::text[]) AS t(code)
          LEFT JOIN LATERAL (SELECT i.id FROM catalog.item i WHERE i.barcode = t.code OR i.rfid_uid = t.code
                              ORDER BY i.barcode = t.code DESC LIMIT 1) i ON true
         ORDER BY t.code
        ON CONFLICT (tenant_id, session_id, code) DO UPDATE
          SET item_id = EXCLUDED.item_id, shelf = coalesce(EXCLUDED.shelf, scan.shelf), scanned_by = EXCLUDED.scanned_by, scanned_at = now()`);
      return {
        results: await tx.query<Judged>(sql`
          SELECT code, item_id AS "itemId",
               repository.shown_title(tenant_id, (SELECT t.instance_id FROM catalog.item t WHERE t.id = item_id), title) AS title, barcode, shelf, expected_shelf AS "expectedShelf", kind
            FROM inventory.judged_scan WHERE session_id = ${id} AND code = ANY (${codes}::text[]) ORDER BY code`),
      };
    });
  }

  close(id: string, user: Principal) {
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const session = await this.session(tx, id, user, 'update');
      if (session.closedAt) throw closed();
      await tx.query(sql`
        INSERT INTO inventory.finding (session_id, kind, item_id, code, expected_shelf)
        SELECT ${id}, 'missing', e.item_id, e.barcode, e.shelf FROM inventory.expected_item e
         WHERE e.session_id = ${id}
           AND NOT EXISTS (SELECT FROM inventory.scan s WHERE s.session_id = ${id} AND s.item_id = e.item_id)`);
      // Cùng một cuốn quét bằng cả mã vạch lẫn thẻ RFID thì chỉ báo một lần.
      await tx.query(sql`
        INSERT INTO inventory.finding (session_id, kind, item_id, code, expected_shelf, found_shelf)
        SELECT DISTINCT ON (coalesce(j.item_id::text, j.code)) ${id}, j.kind, j.item_id, j.code, j.expected_shelf, j.shelf
          FROM inventory.judged_scan j WHERE j.session_id = ${id} AND j.kind IS NOT NULL
         ORDER BY coalesce(j.item_id::text, j.code), j.scanned_at DESC`);
      await tx.query(sql`
        UPDATE inventory.session SET closed_at = now(), closed_by = ${actor},
               expected = (SELECT count(*) FROM inventory.expected_item e WHERE e.session_id = ${id})
         WHERE id = ${id}`);
      const counts = await this.counts(tx, id);
      if (Object.keys(counts).length) {
        await emit(tx, 'vn.edu.unilib.inventory.discrepancy.v1', `inventory/${id}`, { libraryId: session.libraryId, counts });
      }
      await audit(tx, actor, 'inventory.session.close', `inventory:${id}`, { counts });
      return { counts };
    });
  }

  /** Mở nhầm thì huỷ, không phải chốt: chốt một đợt chưa quét sẽ báo thất lạc cả kho. Đợt đã chốt thì giữ. */
  cancel(id: string, user: Principal) {
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const session = await this.session(tx, id, user, 'update');
      if (session.closedAt) throw closed();
      await tx.query(sql`DELETE FROM inventory.session WHERE id = ${id}`);
      await audit(tx, actor, 'inventory.session.cancel', `inventory:${id}`, { libraryId: session.libraryId, name: session.name });
      return { id };
    });
  }

  export(id: string, user: Principal) {
    return this.db.transaction(async (tx) => {
      const session = await this.session(tx, id, user);
      if (!session.closedAt) throw new ConflictException({ code: 'still_open', message: 'Chốt đợt kiểm kê rồi mới tải được kết quả' });
      const rows = await this.findings(tx, id, null);
      const header = ['Loại', 'Mã', 'Nhan đề', 'Ký hiệu xếp giá', 'Kệ đúng', 'Kệ tìm thấy'];
      const lines = rows.map((row) => [KIND_LABEL[row.kind], row.code, row.title, row.callNumber, row.expectedShelf, row.foundShelf]);
      return `\ufeff${[header, ...lines].map((line) => line.map(cell).join(',')).join('\r\n')}\r\n`;
    });
  }

  private async session(tx: Tx, id: string, user: Principal, lock?: 'share' | 'update'): Promise<Session> {
    // Khoá trước rồi mới đọc, để thấy trạng thái sau khi giao dịch kia đã xong.
    if (lock === 'share') await tx.query(sql`SELECT 1 FROM inventory.session WHERE id = ${id} FOR SHARE`);
    if (lock === 'update') await tx.query(sql`SELECT 1 FROM inventory.session WHERE id = ${id} FOR UPDATE`);
    const [session] = await tx.query<Session>(sql`
      SELECT x.id, x.library_id AS "libraryId", l.name AS library, x.name, x.shelf_prefix AS "shelfPrefix",
             x.started_at AS "startedAt", x.closed_at AS "closedAt", x.expected
        FROM inventory.session x JOIN iam.library l ON (l.tenant_id, l.id) = (x.tenant_id, x.library_id)
       WHERE x.id = ${id}`);
    // Đợt của cơ sở mình không phụ trách thì coi như không có.
    if (!session || !covers(user, session.libraryId)) throw new NotFoundException();
    return session;
  }

  private async counts(tx: Tx, id: string): Promise<Partial<Record<FindingKind, number>>> {
    const rows = await tx.query<{ kind: FindingKind; n: number }>(sql`
      SELECT kind, count(*)::int AS n FROM inventory.finding WHERE session_id = ${id} GROUP BY kind`);
    return Object.fromEntries(rows.map(({ kind, n }) => [kind, n]));
  }

  private findings(tx: Tx, id: string, limit: number | null) {
    return tx.query<{ kind: FindingKind; code: string; title: string | null; callNumber: string | null; expectedShelf: string | null; foundShelf: string | null }>(sql`
      SELECT f.kind, f.code, repository.shown_title(c.tenant_id, c.id, c.title) AS title, i.call_number AS "callNumber", f.expected_shelf AS "expectedShelf", f.found_shelf AS "foundShelf"
        FROM inventory.finding f
        LEFT JOIN catalog.item i ON (i.tenant_id, i.id) = (f.tenant_id, f.item_id)
        LEFT JOIN catalog.instance c ON (c.tenant_id, c.id) = (i.tenant_id, i.instance_id)
       WHERE f.session_id = ${id} ORDER BY f.kind, coalesce(f.expected_shelf, f.found_shelf), f.code LIMIT ${limit}`);
  }
}

const closed = () => new ConflictException({ code: 'closed', message: 'Đợt kiểm kê này đã chốt' });

/** Chữ gõ vào: trống hay quá dài thì null. */
function clean(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  return text && text.length <= max && !/\p{C}/u.test(text) ? text : null;
}

/** Ô CSV. Ô bắt đầu bằng =, +, -, @ bị Excel hiểu là công thức, nên thêm dấu nháy. */
function cell(value: string | null): string {
  const text = value ?? '';
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
}
