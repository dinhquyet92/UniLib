import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { type SealedObject, sealsOf } from '../access/public/seal.js';

/** Vì sao một biểu ghi không được đưa ra ngoài trường. `closed`: có tệp đang đóng hoặc chưa đặt quyền đọc. */
export type Restriction = 'not_public' | 'in_review' | 'closed' | 'restricted';

export interface Exposure {
  /** Có phần tử nào thì CẢ biểu ghi không vào gói, kể cả nhan đề. */
  readonly restrictions: readonly Restriction[];
  /** Tài liệu số được gửi kèm nếu thủ thư chọn. Rỗng: không có, hoặc có ít nhất một tệp đang bị hạn chế. */
  readonly sendable: readonly string[];
}

/**
 * Nơi duy nhất quyết biểu ghi nào được ra khỏi trường qua gói gửi Thư viện Quốc gia. Gọi lại ở mỗi bước (tạo đợt, dựng toàn văn, tải gói,
 * đánh dấu đã gửi), không dùng kết quả cũ.
 *
 * Hạn chế công bố (`repository.restriction`, đợt E3): đang hiệu lực hoặc đang được đề nghị, xác nhận thì cả biểu ghi không vào gói
 * (lý do 'restricted'), kể cả khi tệp chưa bị đóng. Đọc thẳng bảng, như các truy vấn khác của module này.
 */
export async function exposureOf(tx: Tx, ids: readonly string[]): Promise<Map<string, Exposure>> {
  const visible = new Set((await tx.query<{ id: string }>(sql`
    SELECT id FROM catalog.instance WHERE id = ANY (${ids}::uuid[]) AND visibility = 'public'`)).map(({ id }) => id));
  const reviewing = new Set((await tx.query<{ id: string }>(sql`
    SELECT instance_id AS id FROM repository.submission WHERE instance_id = ANY (${ids}::uuid[]) AND state <> 'published'`)).map(({ id }) => id));
  const restricted = new Set((await tx.query<{ id: string }>(sql`
    SELECT instance_id AS id FROM repository.restriction WHERE instance_id = ANY (${ids}::uuid[]) AND state IN ('proposed','confirmed','active')`)).map(({ id }) => id));
  const seals = await sealsOf(tx, ids);
  const byRecord = new Map<string, SealedObject[]>();
  for (const seal of seals) byRecord.set(seal.instanceId, [...(byRecord.get(seal.instanceId) ?? []), seal]);
  return new Map(ids.map((id): [string, Exposure] => {
    const objects = byRecord.get(id) ?? [];
    const restrictions: Restriction[] = [
      ...(visible.has(id) ? [] : ['not_public' as const]),
      ...(reviewing.has(id) ? ['in_review' as const] : []),
      ...(restricted.has(id) ? ['restricted' as const] : []),
      ...(objects.some(({ reason }) => reason === 'closed' || reason === 'no_policy') ? ['closed' as const] : []),
    ];
    const clean = restrictions.length === 0 && objects.every(({ reason }) => reason === null);
    return [id, { restrictions, sendable: clean ? objects.map(({ objectId }) => objectId) : [] }];
  }));
}
