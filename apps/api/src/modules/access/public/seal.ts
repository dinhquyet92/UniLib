import type { Tx } from '../../../database/database.js';
import { loadObjects } from '../access-facts.js';
import { ANONYMOUS, decide } from '../decide.js';
import { today } from '../online-access.js';

/**
 * Vì sao một tài liệu số chưa được đưa ra ngoài. `closed`: có chính sách đóng. `no_policy`: không có chính sách nào, cũng là đóng: chọn
 * "Đóng" lúc tải tệp mới lên thì hệ thống không ghi dòng nào, nên không phân biệt được với chưa đặt quyền đọc.
 */
export type SealReason = 'closed' | 'no_policy' | 'no_file' | 'embargo' | 'licence' | 'withdrawn';
export interface SealedObject {
  readonly objectId: string;
  readonly instanceId: string;
  /** null: không có dấu hiệu hạn chế nào. Không có nghĩa là ai cũng đọc được. */
  readonly reason: SealReason | null;
}

/**
 * Dấu hiệu hạn chế đang có của mọi tài liệu số thuộc các biểu ghi này, cho việc gửi dữ liệu ra ngoài trường
 * (docs/dac-ta/phap-ly-vn.md, mục 3.8). Embargo và giấy phép hỏi decide(), không lặp lại luật.
 */
export async function sealsOf(tx: Tx, instanceIds: readonly string[]): Promise<SealedObject[]> {
  if (!instanceIds.length) return [];
  const context = { today: today(), onsite: false, pagesPerHour: 1 };
  return (await loadObjects(tx, { instanceIds }, null)).map((object) => {
    const { reason } = decide(ANONYMOUS, 'read', object, context);
    const seal: SealReason | null = object.level === 'closed' ? 'closed'
      : reason === 'withdrawn' ? 'withdrawn'
      : object.level === null ? 'no_policy'
      : !object.hasFile ? 'no_file'
      : reason === 'embargo' ? 'embargo'
      : reason === 'licence_expired' || reason === 'licence_not_started' ? 'licence'
      : null;
    return { objectId: object.id, instanceId: object.instanceId, reason: seal };
  });
}
