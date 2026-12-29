import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

export interface OrderLine extends Record<string, unknown> {
  readonly title: string;
  readonly authors: string[];
  readonly publisher: string | null;
  readonly publishedYear: number | null;
  readonly isbn: string | null;
  readonly quantity: number;
  /** Đơn giá dự kiến, đồng. */
  readonly unitPrice: number;
}
export interface Order extends Record<string, unknown> {
  readonly id: string;
  /** Tên nhà cung cấp gõ tay lúc lập đơn. */
  readonly vendor: string;
  readonly note: string | null;
  /** Ngày lập theo giờ Việt Nam, yyyy-mm-dd. */
  readonly orderedOn: string;
}

/** Một đơn đặt để dựng tệp gửi nhà cung cấp. Dòng đã huỷ thì không gửi. null: không có đơn này. */
export async function readOrder(tx: Tx, id: string): Promise<(Order & { lines: OrderLine[] }) | null> {
  const [order] = await tx.query<Order>(sql`
    SELECT id, vendor, note, (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS "orderedOn" FROM acquisition.purchase_order WHERE id = ${id}`);
  if (!order) return null;
  const lines = await tx.query<OrderLine>(sql`
    SELECT title, authors, publisher, published_year AS "publishedYear", isbn, quantity, unit_price::float8 AS "unitPrice"
      FROM acquisition.request WHERE order_id = ${id} AND status IN ('ordered','received') ORDER BY title, id`);
  return { ...order, lines };
}
