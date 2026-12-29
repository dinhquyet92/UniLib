import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { audit } from '../../catalog/public.js';

/** Một đề nghị mua do người khác (bạn đọc, giảng viên) chuyển sang luồng mua bổ sung. */
export interface NewRequest {
  readonly unitCode: string;
  readonly title: string;
  readonly authors: readonly string[];
  readonly publisher: string | null;
  readonly publishedYear: number | null;
  /** ISBN-13 đã chuẩn hoá, hoặc null. */
  readonly isbn: string | null;
  readonly quantity: number;
  /** Đồng, số nguyên. */
  readonly unitPrice: number;
  /** Tên người đề nghị, để thủ thư thấy ở màn hình bổ sung. */
  readonly requester: string | null;
}

/** Khoa còn dùng được không. */
export async function activeUnit(tx: Tx, code: string): Promise<boolean> {
  const [row] = await tx.query<{ active: boolean }>(sql`SELECT active FROM iam.org_unit WHERE code = ${code}`);
  return row?.active === true;
}

/**
 * Tạo đề nghị mua ở trạng thái "chờ duyệt", như thủ thư nhập ở /bo-sung; duyệt theo ngân sách vẫn ở đó. Chỉ ghi, không
 * kiểm cờ tính năng: người gọi kiểm. Trả mã đề nghị.
 */
export async function createRequest(tx: Tx, request: NewRequest, actorId: string): Promise<string> {
  const [row] = await tx.query<{ id: string }>(sql`
    INSERT INTO acquisition.request (unit_code, title, authors, publisher, published_year, isbn, quantity, unit_price, requester, created_by)
    VALUES (${request.unitCode}, ${request.title}, ${[...request.authors]}, ${request.publisher}, ${request.publishedYear},
            ${request.isbn}, ${request.quantity}, ${request.unitPrice}, ${request.requester}, ${actorId})
    RETURNING id`);
  if (!row) throw new Error('Không tạo được đề nghị mua');
  await audit(tx, actorId, 'acquisition.request.create', `request:${row.id}`, { unitCode: request.unitCode, quantity: request.quantity, unitPrice: request.unitPrice, from: 'suggestion' });
  return row.id;
}

export interface OpenRequest {
  readonly id: string;
  readonly status: 'submitted' | 'approved' | 'ordered' | 'received';
  readonly unitCode: string;
  readonly quantity: number;
}

/** Đề nghị mua còn hiệu lực (chưa bị từ chối hay huỷ) cùng ISBN, để thủ thư thấy khi cân nhắc. */
export const openRequestsByIsbn = (tx: Tx, isbn: string, limit: number): Promise<OpenRequest[]> =>
  tx.query<OpenRequest & Record<string, unknown>>(sql`
    SELECT id, status, unit_code AS "unitCode", quantity FROM acquisition.request
     WHERE isbn = ${isbn} AND status IN ('submitted','approved','ordered','received')
     ORDER BY created_at DESC, id LIMIT ${limit}`);

/** Trạng thái của một đề nghị mua, null nếu không còn. */
export async function requestStatus(tx: Tx, id: string): Promise<string | null> {
  const [row] = await tx.query<{ status: string }>(sql`SELECT status FROM acquisition.request WHERE id = ${id}`);
  return row?.status ?? null;
}
