import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { assignPlacement } from '../collections.js';
import { writeParts } from '../cataloging.service.js';
import type { RecordForm } from '../record-form.js';

export { KINDS, parseForm, type RecordForm } from '../record-form.js';

/**
 * Cổng cho nhập/xuất hàng loạt (docs/dac-ta/bao-quan-thong-ke.md, mục 3.6). Chỉ đọc biểu ghi để xuất và tạo biểu ghi nháp
 * để nhập; không đổi cách biên mục. Biểu ghi nhập luôn ở trạng thái nháp ('staff'), không nhận handle từ gói.
 */
export interface PackageRecord {
  readonly id: string;
  readonly form: RecordForm;
  readonly orgUnit: string | null;
  readonly collections: readonly string[];
  readonly handle: string | null;
  readonly updatedAt: string;
}

export interface CollectionRef { readonly id: string; readonly code: string }

/** Bộ sưu tập có mã này và (nếu muốn) mọi bộ con của nó, kể cả nhiều cấp. Rỗng: không có bộ sưu tập đó. */
export function collectionTree(tx: Tx, code: string, withChildren: boolean): Promise<CollectionRef[]> {
  return tx.query<CollectionRef>(sql`
    WITH RECURSIVE tree AS (
      SELECT id, code FROM catalog.collection WHERE code = ${code}
      UNION
      SELECT c.id, c.code FROM catalog.collection c JOIN tree t ON c.parent_id = t.id AND ${withChildren})
    SELECT id, code FROM tree ORDER BY code`);
}

/** Mã biểu ghi đã công bố trong các bộ sưu tập này, theo mã tăng dần. */
export async function publicRecordIds(tx: Tx, collectionIds: readonly string[], limit: number): Promise<string[]> {
  const rows = await tx.query<{ id: string }>(sql`
    SELECT DISTINCT i.id FROM catalog.instance i
      JOIN catalog.instance_collection m ON (m.tenant_id, m.instance_id) = (i.tenant_id, i.id)
     WHERE m.collection_id = ANY (${collectionIds}::uuid[]) AND i.visibility = 'public'
     ORDER BY i.id LIMIT ${limit}`);
  return rows.map(({ id }) => id);
}

export async function readPackageRecords(tx: Tx, ids: readonly string[]): Promise<PackageRecord[]> {
  const rows = await tx.query<Record<string, unknown>>(sql`
    SELECT i.id, i.kind, i.title, i.subtitle, i.language, i.publisher, i.published_year AS "publishedYear", i.abstract,
           i.org_unit AS "orgUnit", i.updated_at AS "updatedAt",
           coalesce((SELECT jsonb_agg(jsonb_build_object('name', c.display_name, 'role', c.role) ORDER BY c.position)
              FROM catalog.contribution c WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id), '[]') AS contributors,
           ARRAY(SELECT a.label FROM catalog.instance_subject s
                   JOIN catalog.authority a ON (a.tenant_id, a.id) = (s.tenant_id, s.authority_id)
                  WHERE s.tenant_id = i.tenant_id AND s.instance_id = i.id ORDER BY 1) AS subjects,
           coalesce((SELECT jsonb_agg(jsonb_build_object('scheme', d.scheme, 'value', d.value) ORDER BY d.scheme, d.value)
              FROM catalog.identifier d WHERE d.tenant_id = i.tenant_id AND d.instance_id = i.id), '[]') AS identifiers,
           ARRAY(SELECT c.code FROM catalog.instance_collection m JOIN catalog.collection c ON (c.tenant_id, c.id) = (m.tenant_id, m.collection_id)
                  WHERE m.tenant_id = i.tenant_id AND m.instance_id = i.id ORDER BY 1) AS collections
      FROM catalog.instance i WHERE i.id = ANY (${ids}::uuid[]) ORDER BY i.id`);
  return rows.map((row) => {
    const identifiers = row.identifiers as { scheme: string; value: string }[];
    const values = (scheme: string) => identifiers.filter((d) => d.scheme === scheme).map(({ value }) => value);
    const abstract = (row.abstract ?? {}) as { vi?: string; en?: string };
    return {
      id: row.id as string,
      orgUnit: (row.orgUnit as string | null) ?? null,
      collections: row.collections as string[],
      handle: values('handle')[0] ?? null,
      updatedAt: new Date(row.updatedAt as string).toISOString(),
      form: {
        kind: row.kind, title: row.title, subtitle: row.subtitle, language: row.language, publisher: row.publisher,
        publishedYear: row.publishedYear, abstract: { vi: abstract.vi ?? null, en: abstract.en ?? null },
        contributors: row.contributors, subjects: row.subjects, isbn: values('isbn'), issn: values('issn'), doi: values('doi'),
      } as RecordForm,
    };
  });
}

/** Mã bộ sưu tập và khoa trong gói thành mã của trường này. Mã không có trong trường thì trả về ở `missing`, không báo lỗi. */
export async function resolvePlacement(tx: Tx, orgUnit: string | null, collectionCodes: readonly string[]) {
  const found = collectionCodes.length
    ? await tx.query<CollectionRef>(sql`SELECT id, code FROM catalog.collection WHERE code = ANY (${collectionCodes}::text[])`)
    : [];
  const [unit] = orgUnit ? await tx.query<{ code: string; active: boolean }>(sql`SELECT code, active FROM iam.org_unit WHERE code = ${orgUnit}`) : [];
  return {
    collectionIds: found.map(({ id }) => id),
    missingCollections: collectionCodes.filter((code) => !found.some((c) => c.code === code)),
    orgUnit: unit?.active ? unit.code : null,
    missingUnit: orgUnit !== null && !unit?.active ? orgUnit : null,
  };
}

/**
 * Tạo biểu ghi nháp từ một mục của gói. null: đã có biểu ghi cùng khoá (nhập lại cùng gói); id của nó do `byKey` tìm.
 * Không ghi handle (cấp mới theo trường khi công bố).
 */
export async function createPackageDraft(
  tx: Tx,
  form: RecordForm,
  placement: { readonly key: Buffer; readonly orgUnit: string | null; readonly collectionIds: readonly string[] },
): Promise<string | null> {
  const abstract = form.abstract.vi || form.abstract.en
    ? JSON.stringify({ ...(form.abstract.vi && { vi: form.abstract.vi }), ...(form.abstract.en && { en: form.abstract.en }) })
    : null;
  const [row] = await tx.query<{ id: string }>(sql`
    INSERT INTO catalog.instance (kind, title, subtitle, language, publisher, published_year, abstract, import_key, visibility)
    VALUES (${form.kind}, ${form.title}, ${form.subtitle}, ${form.language}, ${form.publisher}, ${form.publishedYear},
            ${abstract}, ${placement.key}, 'staff')
    ON CONFLICT (tenant_id, import_key) DO NOTHING RETURNING id`);
  if (!row) return null;
  await writeParts(tx, row.id, form, null);
  await assignPlacement(tx, row.id, { orgUnit: placement.orgUnit, collections: [...placement.collectionIds] }, null);
  return row.id;
}

export async function recordByKey(tx: Tx, key: Buffer): Promise<string | null> {
  const [row] = await tx.query<{ id: string }>(sql`SELECT id FROM catalog.instance WHERE import_key = ${key}`);
  return row?.id ?? null;
}

/**
 * Xoá những bản nháp trong danh sách mà chưa ai sửa, công bố, thêm bản in hay gắn tệp số. Phần còn lại giữ nguyên (thủ thư xoá
 * hay dùng tiếp ở từng biểu ghi), như hoàn tác nhập MARC.
 */
export async function removeUntouchedDrafts(tx: Tx, ids: readonly string[]): Promise<{ removed: string[]; kept: string[] }> {
  const gone = await tx.query<{ id: string }>(sql`
    DELETE FROM catalog.instance i
     WHERE id = ANY (${ids}::uuid[]) AND version = 1 AND visibility = 'staff' AND first_public_at IS NULL
       AND NOT EXISTS (SELECT FROM catalog.item t WHERE t.tenant_id = i.tenant_id AND t.instance_id = i.id)
       AND NOT EXISTS (SELECT FROM repository.digital_object o WHERE o.tenant_id = i.tenant_id AND o.instance_id = i.id)
       AND NOT EXISTS (SELECT FROM repository.upload u WHERE u.tenant_id = i.tenant_id AND u.instance_id = i.id)
    RETURNING id`);
  const removed = gone.map(({ id }) => id);
  return { removed, kept: ids.filter((id) => !removed.includes(id)) };
}
