import { ForbiddenException, HttpException, Inject, Injectable } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { Addresses } from '../../tenancy/addresses.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';

/** Số nhãn tối đa mỗi lần. Quá thì bảo chia lô, không cắt lặng lẽ. */
export const MAX_LABELS = 500;
const TITLE_MAX = 60;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ITEM_ROLES = ['cataloger', 'circulation_desk', 'circulation_manager'];
const CARD_ROLES = ['circulation_desk', 'circulation_manager'];

export interface ItemLabel {
  id: string; instanceId: string; barcode: string; callNumber: string | null; title: string; library: string; shelf: string | null;
}
export interface CardLabel {
  id: string; code: string; name: string; kind: string | null; validTo: string | null;
}

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() && value.trim().length <= max ? value.trim() : null;
const present = (value: unknown) => value !== undefined && value !== '';
const list = (value: unknown, splitter: RegExp): string[] =>
  typeof value === 'string' ? [...new Set(value.split(splitter).map((part) => part.trim()).filter(Boolean))] : [];
const cut = (title: string) => (Array.from(title).length > TITLE_MAX ? `${Array.from(title).slice(0, TITLE_MAX - 1).join('')}…` : title);
const tooMany = () =>
  new HttpException({ code: 'too_many', message: `Mỗi lần in tối đa ${MAX_LABELS} nhãn. Hãy chia thành nhiều lô.` }, 400);

/** Phạm vi cơ sở của người dùng theo các vai trò được phép: null là mọi cơ sở. */
function scope(user: Principal, roles: readonly string[]): string[] | null {
  const grants = user.roles.filter(({ role }) => roles.includes(role));
  if (!grants.length) throw new ForbiddenException();
  if (grants.some(({ libraryId }) => libraryId === null)) return null;
  return grants.map(({ libraryId }) => libraryId!);
}

@Injectable()
export class Labels {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Addresses) private readonly addresses: Addresses,
  ) {}

  async libraries(user: Principal) {
    const allowed = scope(user, ITEM_ROLES);
    return this.db.transaction((tx) => tx.query<{ id: string; code: string; name: Record<string, string> }>(sql`
      SELECT id, code, name FROM iam.library
       WHERE (${allowed}::uuid[] IS NULL OR id = ANY (${allowed}::uuid[])) ORDER BY code`));
  }

  /** Nhãn bản in. Đúng một cách chọn: ids, barcodes, instanceId, sessionId hoặc libraryId (kèm kệ, khoảng số gọi). */
  async items(query: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    const libraries = scope(user, ITEM_ROLES);
    const ids = list(query.ids, /[,\s]+/);
    const barcodes = list(query.barcodes, /[\n,]+/);
    const picks = { ids: ids.length > 0, barcodes: barcodes.length > 0, instanceId: present(query.instanceId), sessionId: present(query.sessionId), libraryId: present(query.libraryId) };
    const chosen = Object.entries(picks).filter(([, on]) => on).map(([name]) => name);
    if (chosen.length !== 1) throw invalid({ source: 'Chọn đúng một cách: ids, barcodes, instanceId, sessionId hoặc libraryId' });
    const source = chosen[0]!;
    if (ids.length > MAX_LABELS || barcodes.length > MAX_LABELS) throw tooMany();
    if (ids.some((id) => !UUID.test(id))) throw invalid({ ids: 'Mã bản in không đúng' });
    for (const name of ['instanceId', 'sessionId', 'libraryId'] as const) {
      if (picks[name] && !(typeof query[name] === 'string' && UUID.test(query[name]))) throw invalid({ [name]: 'Mã không đúng' });
    }
    const [shelf, callFrom, callTo] = (['shelf', 'callFrom', 'callTo'] as const).map((name) => text(query[name], 100));
    for (const name of ['shelf', 'callFrom', 'callTo'] as const) {
      if (present(query[name]) && !text(query[name], 100)) throw invalid({ [name]: 'Tối đa 100 ký tự' });
    }
    if ((shelf || callFrom || callTo) && source !== 'libraryId') throw invalid({ source: 'Kệ và khoảng số gọi chỉ đi với libraryId' });

    const uuidOf = (name: string) => (picks[name as keyof typeof picks] ? String(query[name]).toLowerCase() : null);
    const [instanceId, sessionId, libraryId] = [uuidOf('instanceId'), uuidOf('sessionId'), uuidOf('libraryId')];
    const byIds = ids.length ? ids : null;
    const byBarcodes = barcodes.length ? barcodes : null;
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{ id: string; instanceId: string; barcode: string; callNumber: string | null; title: string; library: Record<string, string>; shelf: string | null }>(sql`
        SELECT i.id, i.instance_id AS "instanceId", i.barcode, i.call_number AS "callNumber", repository.shown_title(c.tenant_id, c.id, c.title) AS title, l.name AS library, i.shelf
          FROM catalog.item i
          JOIN catalog.instance c ON (c.tenant_id, c.id) = (i.tenant_id, i.instance_id)
          JOIN iam.library l ON (l.tenant_id, l.id) = (i.tenant_id, i.library_id)
         WHERE (${libraries}::uuid[] IS NULL OR i.library_id = ANY (${libraries}::uuid[]))
           AND (${byIds}::uuid[] IS NULL OR i.id = ANY (${byIds}::uuid[]))
           AND (${byBarcodes}::text[] IS NULL OR i.barcode = ANY (${byBarcodes}::text[]))
           AND (${instanceId}::uuid IS NULL OR i.instance_id = ${instanceId}::uuid)
           AND (${libraryId}::uuid IS NULL OR i.library_id = ${libraryId}::uuid)
           AND (${shelf}::text IS NULL OR i.shelf = ${shelf})
           AND (${callFrom}::text IS NULL OR i.call_number COLLATE "C" >= ${callFrom}::text)
           AND (${callTo}::text IS NULL OR i.call_number COLLATE "C" <= ${callTo}::text OR starts_with(i.call_number, ${callTo}::text))
           AND (${sessionId}::uuid IS NULL OR EXISTS (
                 SELECT FROM inventory.scan s WHERE (s.tenant_id, s.session_id) = (i.tenant_id, ${sessionId}::uuid) AND s.item_id = i.id))
         ORDER BY l.code, i.call_number COLLATE "C", i.barcode COLLATE "C"
         LIMIT ${MAX_LABELS + 1}`);
      if (rows.length > MAX_LABELS) throw tooMany();
      const labels: ItemLabel[] = rows.map((row) => ({
        id: row.id, instanceId: row.instanceId, barcode: row.barcode, callNumber: row.callNumber, title: cut(row.title),
        library: row.library.vi ?? Object.values(row.library)[0] ?? '', shelf: row.shelf,
      }));
      // Ghi số lượng và cách chọn, không ghi danh sách mã.
      await audit(tx, actor, 'label.print', 'label:items', { kind: 'items', count: labels.length, source });
      const missing = source === 'barcodes' ? barcodes.filter((code) => !rows.some(({ barcode }) => barcode === code)) : [];
      // Địa chỉ cổng bạn đọc lấy từ tên miền trường đã khai, để QR ở nhãn gáy trỏ tới trang tài liệu. null: chưa khai thì không in QR.
      return { labels, missing, webBase: await this.addresses.of('web') };
    });
  }

  /** Thẻ bạn đọc: ids, hoặc q (tên/mã, tối thiểu 2 ký tự), hoặc orgUnit (mã khoa). Chỉ người đang hoạt động. */
  async cards(query: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    scope(user, CARD_ROLES);
    const ids = list(query.ids, /[,\s]+/);
    const q = text(query.q, 100);
    const orgUnit = text(query.orgUnit, 50);
    const chosen = [ids.length > 0, q !== null, orgUnit !== null].filter(Boolean).length;
    if (chosen !== 1 || (present(query.q) && !q) || (q && q.length < 2)) {
      throw invalid({ source: 'Chọn đúng một cách: ids, q (từ 2 ký tự) hoặc orgUnit' });
    }
    if (ids.length > MAX_LABELS) throw tooMany();
    if (ids.some((id) => !UUID.test(id))) throw invalid({ ids: 'Mã bạn đọc không đúng' });
    const byIds = ids.length ? ids : null;
    const like = q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null;

    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{ id: string; code: string | null; name: string; status: string; kind: string | null; validTo: string | null }>(sql`
        SELECT p.id, p.external_id AS code, p.full_name AS name, p.status, a.kind,
               CASE WHEN a.valid IS NULL OR upper_inf(a.valid) THEN NULL ELSE to_char(upper(a.valid) - 1, 'YYYY-MM-DD') END AS "validTo"
          FROM iam.person p
          LEFT JOIN LATERAL (
            SELECT x.kind, x.valid FROM iam.affiliation x
             WHERE (x.tenant_id, x.person_id) = (p.tenant_id, p.id) AND x.valid @> current_date
               AND (${orgUnit}::text IS NULL OR x.org_unit = ${orgUnit})
             ORDER BY upper_inf(x.valid) DESC, upper(x.valid) DESC LIMIT 1) a ON true
         WHERE (${byIds}::uuid[] IS NULL OR p.id = ANY (${byIds}::uuid[]))
           AND (${like}::text IS NULL OR p.full_name ILIKE ${like} OR p.external_id ILIKE ${like})
           AND (${orgUnit}::text IS NULL OR a.kind IS NOT NULL)
         ORDER BY p.full_name, p.external_id
         LIMIT ${MAX_LABELS + 1}`);
      if (rows.length > MAX_LABELS) throw tooMany();
      // Chọn đích danh mà người đó không còn hoạt động hay chưa có mã thì không in, nói rõ thay vì bỏ lặng lẽ.
      if (ids.length && (rows.length !== ids.length || rows.some(({ status, code }) => status !== 'active' || !code))) {
        throw new HttpException({ code: 'person_not_active', message: 'Có bạn đọc đã ngừng hoạt động hoặc chưa có mã, không in được thẻ' }, 400);
      }
      const cards: CardLabel[] = rows.filter(({ status, code }) => status === 'active' && code)
        .map((row) => ({ id: row.id, code: row.code!, name: row.name, kind: row.kind, validTo: row.validTo }));
      await audit(tx, actor, 'label.print', 'label:cards', { kind: 'cards', count: cards.length });
      return { cards };
    });
  }
}
