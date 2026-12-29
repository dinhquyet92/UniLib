import type { Tx } from '../../../database/database.js';
import { loadObjects } from '../access-facts.js';
import { ANONYMOUS, decide } from '../decide.js';
import { today } from '../online-access.js';

/**
 * Khách không đăng nhập, ở ngoài thư viện, có đọc được trọn toàn văn của biểu ghi này không. Hỏi đúng decide() cho từng tài
 * liệu số; còn một tài liệu chưa mở thì chưa coi là công khai toàn văn. `now` để bộ đếm và bài thử xét ở một thời điểm.
 */
export async function guestReadsAll(tx: Tx, instanceId: string, now = new Date()): Promise<boolean> {
  const context = { today: today(now), onsite: false, pagesPerHour: 1 };
  const objects = await loadObjects(tx, { instanceId }, null);
  return objects.length > 0 && objects.every((object) => decide(ANONYMOUS, 'read', object, context).allow);
}
