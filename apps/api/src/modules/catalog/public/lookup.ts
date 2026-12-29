import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { normalizeIsbn, normalizeIssn } from '../identifiers.js';

export { normalizeIsbn, normalizeIssn };

/** Biểu ghi tìm thấy khi dò trùng. visibility cho phép người gọi tự lọc; hàm `public*` chỉ trả biểu ghi công khai. */
export interface KnownRecord {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly visibility: 'public' | 'staff' | 'withdrawn';
}

/** Chữ gõ ngắn hơn ngần này thì không dò theo nhan đề: khớp đầu chữ với vài ký tự sẽ ra cả kho. */
const MIN_TITLE_KEY = 6;

/**
 * Biểu ghi mang đúng số định danh này (ISBN-13 hay ISSN đã chuẩn hoá). `publicOnly` thì bỏ biểu ghi đang biên mục và đã gỡ:
 * không cho bạn đọc thấy thư viện đang mua gì.
 */
export async function findByIdentifier(tx: Tx, scheme: 'isbn' | 'issn', value: string, options: { publicOnly: boolean; limit: number }): Promise<KnownRecord[]> {
  return tx.query<KnownRecord & Record<string, unknown>>(sql`
    SELECT i.id, i.title, i.kind, i.visibility
      FROM catalog.identifier d
      JOIN catalog.instance i ON (i.tenant_id, i.id) = (d.tenant_id, d.instance_id)
     WHERE d.scheme = ${scheme} AND d.value = ${value}
       AND (NOT ${options.publicOnly} OR i.visibility = 'public')
     ORDER BY i.created_at, i.id LIMIT ${options.limit}`);
}

/** Biểu ghi có nhan đề rút gọn (catalog.title_key) trùng hoặc bắt đầu bằng nhan đề gõ vào. */
export async function findByTitle(tx: Tx, title: string, options: { publicOnly: boolean; limit: number }): Promise<KnownRecord[]> {
  const [{ key } = { key: '' }] = await tx.query<{ key: string }>(sql`SELECT catalog.title_key(${title}) AS key`);
  if (key.length < MIN_TITLE_KEY) return [];
  // Chuỗi "C" nên khoảng [key, key + U+10FFFF) dùng được chỉ mục title_key; không dùng LIKE để khỏi phải thoát % và _.
  return tx.query<KnownRecord & Record<string, unknown>>(sql`
    SELECT i.id, i.title, i.kind, i.visibility
      FROM catalog.instance i
     WHERE i.title_key >= ${key}::text COLLATE "C" AND i.title_key < ${key + '\u{10FFFF}'}::text COLLATE "C"
       AND (NOT ${options.publicOnly} OR i.visibility = 'public')
     ORDER BY (i.title_key = ${key}::text) DESC, i.title_key, i.id LIMIT ${options.limit}`);
}
