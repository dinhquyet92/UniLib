import { ConflictException } from '@nestjs/common';
import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { audit } from '../audit.js';

/** Bản in mới của một tài liệu (docs/dac-ta/serials-bo-sung.md, mục 3.2): số tạp chí, tập đã đóng. */
export interface NewItem {
  readonly instanceId: string;
  readonly libraryId: string;
  readonly barcode: string;
  readonly callNumber: string | null;
  readonly loanType: 'standard' | 'short' | 'reference';
}

/** Mã vạch: không dấu cách, tối đa 64 ký tự (như màn hình sửa bản in). */
export const validBarcode = (code: string) => /^\S{1,64}$/.test(code);

/**
 * Thêm một bản in. Trùng mã vạch thì ném 409 `barcode_taken` và không ghi gì, nên người gọi trong cùng giao dịch hoàn tác được
 * cả phần việc của mình.
 */
export async function createItem(tx: Tx, item: NewItem, actorId: string | null): Promise<{ id: string }> {
  const [row] = await tx.query<{ id: string }>(sql`
    INSERT INTO catalog.item (instance_id, library_id, barcode, call_number, loan_type)
    VALUES (${item.instanceId}, ${item.libraryId}, ${item.barcode}, ${item.callNumber}, ${item.loanType})
    ON CONFLICT (tenant_id, barcode) DO NOTHING RETURNING id`);
  if (!row) {
    throw new ConflictException({
      code: 'barcode_taken',
      message: 'Mã vạch đã dùng cho bản khác',
      fields: { barcode: `Mã vạch ${item.barcode} đã dùng cho bản khác` },
    });
  }
  await audit(tx, actorId, 'catalog.item.add', item.instanceId, { barcodes: [item.barcode], libraryId: item.libraryId, loanType: item.loanType });
  return row;
}

/** Trong các bản này, bản nào đang có người mượn, đang giữ cho người đặt trước hay đang chuyển giữa cơ sở. */
export async function itemsAway(tx: Tx, itemIds: readonly string[]): Promise<string[]> {
  if (!itemIds.length) return [];
  const rows = await tx.query<{ id: string }>(sql`
    SELECT item_id AS id FROM circulation.loan WHERE item_id = ANY (${itemIds}::uuid[]) AND returned_at IS NULL
    UNION
    SELECT item_id FROM circulation.hold WHERE item_id = ANY (${itemIds}::uuid[]) AND state = 'ready'
    UNION
    SELECT item_id FROM circulation.transfer WHERE item_id = ANY (${itemIds}::uuid[]) AND state IN ('requested','in_transit')`);
  return rows.map(({ id }) => id);
}

/** Rút bản in khỏi kho (thanh lý). Chỉ bản đang ở trạng thái bình thường; trả số bản đã rút. */
export async function withdrawItems(tx: Tx, itemIds: readonly string[], actorId: string | null): Promise<number> {
  if (!itemIds.length) return 0;
  const rows = await tx.query<{ id: string; instanceId: string }>(sql`
    UPDATE catalog.item SET condition = 'withdrawn', version = version + 1
     WHERE id = ANY (${itemIds}::uuid[]) AND condition <> 'withdrawn' RETURNING id, instance_id AS "instanceId"`);
  for (const instanceId of new Set(rows.map((row) => row.instanceId))) {
    await audit(tx, actorId, 'catalog.item.withdraw', instanceId, { items: rows.filter((row) => row.instanceId === instanceId).map(({ id }) => id) });
  }
  return rows.length;
}

/** Đổi loại mượn của các bản đang có loại `from`; trả số bản đã đổi. Bản đã đổi bằng tay sang loại khác thì để nguyên. */
export async function changeLoanType(tx: Tx, itemIds: readonly string[], from: string, to: 'standard' | 'short' | 'reference'): Promise<number> {
  if (!itemIds.length) return 0;
  const rows = await tx.query(sql`
    UPDATE catalog.item SET loan_type = ${to}, version = version + 1
     WHERE id = ANY (${itemIds}::uuid[]) AND loan_type = ${from} AND condition = 'normal' RETURNING id`);
  return rows.length;
}
