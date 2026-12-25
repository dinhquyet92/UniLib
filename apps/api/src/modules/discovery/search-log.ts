import type { Principal } from '../../auth/public.js';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import type { SearchRequest } from './query.js';

/** Dãy số dài thường là số điện thoại, căn cước hay mã sinh viên. */
const LONG_NUMBER = /\d{7,}|\d(?:[ .-]?\d){8,}/;
const ISBN13 = /^97[89]\d{10}$/;

/**
 * Câu tìm ở dạng ghi lại được: chữ thường, giữ dấu, bỏ dấu câu. null nếu trống hoặc trông như thông tin của một người
 * (email, dãy số dài). ISBN thì giữ, vì tìm ISBN không ra là gợi ý mua sách tốt nhất.
 */
export function loggable(raw: string): string | null {
  const text = raw.normalize('NFC');
  const compact = text.replace(/isbn|[\s:-]/gi, '');
  if (ISBN13.test(compact)) return compact;
  if (text.includes('@') || LONG_NUMBER.test(text)) return null;
  return text.toLowerCase().match(/[\p{L}\p{M}\p{N}+#]+/gu)?.join(' ') ?? null; // giữ C++ và C#
}

/**
 * Nhật ký tìm kiếm ẩn danh, cho gợi ý mua bổ sung và báo cáo (docs/dac-ta/events.md, mục 3). Chỉ biết nhóm bạn đọc và giờ
 * tìm, không biết ai tìm.
 */
export class SearchLog {
  constructor(private readonly db: Database) {}

  /**
   * Chỉ ghi lượt đầu của một câu tìm; lọc, đổi thứ tự hay sang trang là vẫn câu đó.
   * results: số tài liệu khớp đúng, 0 nếu chỉ có kết quả gần giống. Ghi hỏng thì tìm kiếm vẫn trả lời.
   */
  async record(request: SearchRequest, results: number, viewer: Principal | null): Promise<void> {
    const filtered = [request.kinds, request.periods, request.languages, request.units ?? []].some(({ length }) => length > 0) || request.ready;
    if (request.page !== 1 || filtered || request.sort !== 'relevance') return;
    const query = loggable(request.q);
    if (!query) return;
    try {
      await this.db.transaction((tx) =>
        tx.query(sql`
          INSERT INTO discovery.search_log (query, results, patron_group)
          VALUES (${query}, ${results}, (
            SELECT kind FROM iam.affiliation WHERE person_id = ${viewer?.person?.id ?? null}::uuid AND valid @> current_date
             ORDER BY array_position(ARRAY['lecturer','postgraduate','undergraduate','staff','alumni','guest'], kind) LIMIT 1))`));
    } catch (error) {
      console.error('Không ghi được nhật ký tìm kiếm:', (error as Error).message);
    }
  }

  /**
   * Sau 90 ngày (làm tròn theo tuần) chỉ giữ số đếm theo tuần. Câu tìm dưới 5 lượt trong tuần gộp chung vào dòng trống, vì
   * câu hiếm có thể chỉ ra một người. Một câu lệnh nên hai worker cùng chạy cũng không đếm hai lần.
   */
  @BackgroundJob({ name: 'Gộp nhật ký tìm kiếm', everyMs: 6 * 3_600_000, scope: 'tenant' })
  async rollUp(): Promise<void> {
    await this.db.transaction((tx) =>
      tx.query(sql`
        WITH gone AS (
          DELETE FROM discovery.search_log
           WHERE searched_at < date_trunc('week', now() - interval '90 days', 'Asia/Ho_Chi_Minh')
          RETURNING date_trunc('week', searched_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS week, query, results),
        counted AS (
          SELECT week, query, count(*) AS searches, count(*) FILTER (WHERE results = 0) AS misses FROM gone GROUP BY week, query)
        INSERT INTO discovery.search_weekly AS w (week, query, searches, misses)
        SELECT week, CASE WHEN searches >= 5 THEN query ELSE '' END, sum(searches), sum(misses) FROM counted GROUP BY 1, 2
        ON CONFLICT (tenant_id, week, query) DO UPDATE SET searches = w.searches + EXCLUDED.searches, misses = w.misses + EXCLUDED.misses`));
  }
}
