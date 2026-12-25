import type { Tx } from '../../database/database.js';
import { loadMember, loadObjects } from './access-facts.js';
import { decide } from './decide.js';
import { today } from './online-access.js';

/**
 * Mã các tài liệu số của những biểu ghi này mà một thành viên đọc được ngay, hỏi đúng decide.ts từng tài liệu. Dành cho nơi
 * đưa chữ trong tài liệu ra ngoài trình đọc (trợ lý AI), nên chặt hơn trình đọc: luôn coi như ở ngoài thư viện, và tài liệu
 * chưa công bố thì không bao giờ trả về, kể cả khi decide.ts cho người duyệt luận văn đọc thử.
 */
export async function readableBy(tx: Tx, personId: string, instanceIds: readonly string[]): Promise<Set<string>> {
  const day = today();
  const member = await loadMember(tx, personId, day);
  const found = new Set<string>();
  if (!member) return found;
  for (const instanceId of new Set(instanceIds)) {
    for (const object of await loadObjects(tx, { instanceId }, personId)) {
      if (object.visibility === 'public' && decide(member, 'read', object, { today: day, onsite: false, pagesPerHour: 1 }).allow) found.add(object.id);
    }
  }
  return found;
}
