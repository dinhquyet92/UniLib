import type { Tx } from '../../../database/database.js';
import { loadMember, loadObjects } from '../access-facts.js';
import { decide } from '../decide.js';
import { today } from '../online-access.js';

/**
 * Mã các tài liệu số của những biểu ghi này mà một thành viên được TẢI VỀ, hỏi đúng decide.ts từng tài liệu (action 'download').
 * Dành cho xuất hàng loạt (docs/dac-ta/bao-quan-thong-ke.md, mục 3.6): chép bản gốc ra ngoài kho là việc nặng hơn đọc trên
 * trang, nên chỉ nhận tài liệu mà người này tải về được; luôn coi như ở ngoài thư viện, và tài liệu chưa công bố thì không bao giờ
 * trả về. Người không còn là thành viên đang hoạt động: tập rỗng.
 */
export async function downloadableBy(tx: Tx, personId: string, instanceIds: readonly string[]): Promise<Set<string>> {
  const day = today();
  const member = await loadMember(tx, personId, day);
  const found = new Set<string>();
  if (!member) return found;
  for (const instanceId of new Set(instanceIds)) {
    for (const object of await loadObjects(tx, { instanceId }, personId)) {
      if (object.visibility === 'public' && decide(member, 'download', object, { today: day, onsite: false, pagesPerHour: 1 }).allow) found.add(object.id);
    }
  }
  return found;
}
