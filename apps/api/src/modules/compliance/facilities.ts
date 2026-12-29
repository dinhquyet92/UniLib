import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from '../catalog/public.js';
import { invalid, isUuid, type Raw, stale } from './input.js';

const NUMBERS = {
  seats: { label: 'số chỗ ngồi', max: 1_000_000, decimals: 0 },
  readingArea: { label: 'diện tích phòng đọc', max: 10_000_000, decimals: 2 },
  closedArea: { label: 'diện tích kho đóng', max: 10_000_000, decimals: 2 },
  openArea: { label: 'diện tích kho mở', max: 10_000_000, decimals: 2 },
  closedCopies: { label: 'số bản ở kho đóng', max: 100_000_000, decimals: 0 },
  staff: { label: 'số nhân sự', max: 100_000, decimals: 0 },
  budget: { label: 'kinh phí', max: 999_999_999_999_999, decimals: 0 },
} as const;
type Field = keyof typeof NUMBERS;
export const FACILITY_FIELDS = Object.keys(NUMBERS) as Field[];

/** null ở một số: chưa có số liệu. */
export type Facility = Readonly<Record<Field, number | null>> & {
  readonly libraryId: string;
  readonly code: string;
  readonly name: string;
  /** Bản in đang lưu hành của cơ sở, tự đếm lúc xem. */
  readonly copies: number;
  /** 0: chưa nhập năm này. */
  readonly version: number;
};

/** Mọi cơ sở của trường, kể cả cơ sở chưa nhập năm này. */
export async function listFacilities(tx: Tx, year: number): Promise<Facility[]> {
  const libraries = await tx.query<{ id: string; code: string; name: string }>(sql`SELECT id, code, coalesce(name->>'vi', code) AS name FROM iam.library ORDER BY code`);
  const copies = await tx.query<{ id: string; n: number }>(sql`SELECT library_id AS id, count(*)::int AS n FROM catalog.item WHERE condition = 'normal' GROUP BY 1`);
  const rows = await tx.query<Record<Field, number | null> & { libraryId: string; version: number }>(sql`
    SELECT library_id AS "libraryId", seats, reading_area_m2::float8 AS "readingArea", closed_area_m2::float8 AS "closedArea", open_area_m2::float8 AS "openArea",
           closed_copies AS "closedCopies", staff_count AS staff, budget_vnd::float8 AS budget, version
      FROM compliance.facility WHERE year = ${year}`);
  const empty = Object.fromEntries(FACILITY_FIELDS.map((field) => [field, null])) as Record<Field, null>;
  return libraries.map(({ id, code, name }) => {
    const { libraryId: _, ...found } = rows.find((row) => row.libraryId === id) ?? { ...empty, libraryId: id, version: 0 };
    return { ...found, libraryId: id, code, name, copies: copies.find((c) => c.id === id)?.n ?? 0 };
  });
}

export async function saveFacility(tx: Tx, libraryId: string, year: number, body: Raw, by: string): Promise<Facility[]> {
  const fields: Record<string, string> = {};
  const next = Object.fromEntries(FACILITY_FIELDS.map((field) => {
    const { label, max, decimals } = NUMBERS[field];
    const value = body[field] ?? null;
    if (value !== null && (typeof value !== 'number' || !(value >= 0 && value <= max) || Number(value.toFixed(decimals)) !== value)) {
      fields[field] = `Nhập ${label}: số không âm${decimals ? `, tối đa ${decimals} chữ số thập phân` : ', không có phần lẻ'}; để trống nếu chưa có số liệu`;
    }
    return [field, value];
  })) as Record<Field, number | null>;
  if (Object.keys(fields).length) throw invalid(fields);
  // Hai người cùng nhập lần đầu cho một cơ sở: người sau chờ rồi thấy bản của người trước.
  await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`compliance.facility:${tx.tenantId}:${libraryId}:${year}`}, 0))`);
  const current = (await listFacilities(tx, year)).find((f) => f.libraryId === libraryId);
  if (!current) throw invalid({ libraryId: 'Không có cơ sở này' });
  if (body.version !== current.version) throw stale(current);
  if (next.closedCopies !== null && next.closedCopies > current.copies) throw invalid({ closedCopies: `Cơ sở này chỉ có ${current.copies} bản đang lưu hành` });
  await tx.query(sql`
    INSERT INTO compliance.facility AS f (library_id, year, seats, reading_area_m2, closed_area_m2, open_area_m2, closed_copies, staff_count, budget_vnd, updated_by)
    VALUES (${libraryId}, ${year}, ${next.seats}, ${next.readingArea}, ${next.closedArea}, ${next.openArea}, ${next.closedCopies}, ${next.staff}, ${next.budget}, ${by})
    ON CONFLICT (tenant_id, library_id, year) DO UPDATE SET seats = EXCLUDED.seats, reading_area_m2 = EXCLUDED.reading_area_m2,
      closed_area_m2 = EXCLUDED.closed_area_m2, open_area_m2 = EXCLUDED.open_area_m2, closed_copies = EXCLUDED.closed_copies,
      staff_count = EXCLUDED.staff_count, budget_vnd = EXCLUDED.budget_vnd, updated_by = EXCLUDED.updated_by, updated_at = now(), version = f.version + 1`);
  await audit(tx, by, 'compliance.facility.update', libraryId, { year, ...next });
  return listFacilities(tx, year);
}

export interface CollectionMark {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly internal: boolean;
}
export async function listCollections(tx: Tx): Promise<CollectionMark[]> {
  const marked = new Set((await tx.query<{ id: string }>(sql`SELECT collection_id AS id FROM compliance.internal_collection`)).map(({ id }) => id));
  const rows = await tx.query<{ id: string; code: string; name: string }>(sql`SELECT id, code, coalesce(name->>'vi', code) AS name FROM catalog.collection ORDER BY code`);
  return rows.map((row) => ({ ...row, internal: marked.has(row.id) }));
}

/** Đặt đúng danh sách bộ sưu tập nội sinh này. */
export async function markCollections(tx: Tx, body: Raw, by: string): Promise<CollectionMark[]> {
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length > 1_000 || !ids.every(isUuid)) throw invalid({ ids: 'Chọn bộ sưu tập trong danh sách' });
  const known = new Set((await listCollections(tx)).map(({ id }) => id));
  if (ids.some((id) => !known.has(id))) throw invalid({ ids: 'Có bộ sưu tập không còn nữa. Hãy tải lại trang.' });
  await tx.query(sql`DELETE FROM compliance.internal_collection WHERE collection_id <> ALL (${ids}::uuid[])`);
  await tx.query(sql`INSERT INTO compliance.internal_collection (collection_id, created_by) SELECT DISTINCT x, ${by}::uuid FROM unnest(${ids}::uuid[]) x ON CONFLICT DO NOTHING`);
  await audit(tx, by, 'compliance.collection.update', 'internal', { count: new Set(ids).size });
  return listCollections(tx);
}
