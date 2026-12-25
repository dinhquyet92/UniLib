import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

export interface UnmetSearch {
  readonly query: string;
  readonly searches: number;
  readonly misses: number;
}

/**
 * Câu tìm không ra kết quả trong 90 ngày, cho gợi ý mua. Chỉ câu có từ 5 lượt, cùng ngưỡng với nhật ký tìm kiếm
 * (docs/dac-ta/events.md, mục 3): câu hiếm có thể chỉ ra một người.
 */
export const unmetSearches = (tx: Tx, limit: number): Promise<UnmetSearch[]> =>
  tx.query<UnmetSearch & Record<string, unknown>>(sql`
    SELECT query, sum(searches)::int AS searches, sum(misses)::int AS misses
      FROM (SELECT query, count(*) AS searches, count(*) FILTER (WHERE results = 0) AS misses
              FROM discovery.search_log WHERE searched_at >= now() - interval '90 days' GROUP BY query
             UNION ALL
            SELECT query, searches, misses FROM discovery.search_weekly
             WHERE query <> '' AND week >= (now() - interval '90 days')::date) x
     GROUP BY query HAVING sum(searches) >= 5 AND sum(misses) > 0
     ORDER BY sum(misses) DESC, query LIMIT ${limit}`);
