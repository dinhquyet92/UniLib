import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { findDuplicates } from '../catalog/public.js';
import type { Citation } from './feed.js';

/**
 * Kết quả đối chiếu một dòng đề cương với kho (docs/15, mục 15.5).
 * - found: trùng ISBN, gắn luôn.
 * - suggested: nhan đề gần giống, chờ thủ thư.
 * - taken: tài liệu đã có ở dòng khác của cùng danh mục.
 * - missing: không thấy.
 */
export type Match =
  | { readonly kind: 'found'; readonly instanceId: string }
  | { readonly kind: 'suggested'; readonly instanceId: string }
  | { readonly kind: 'taken'; readonly instanceId: string }
  | { readonly kind: 'missing' };

export interface MatchOptions {
  /** Gợi ý thủ thư đã bảo không phải. */
  readonly rejected: readonly string[];
  /** Biểu ghi đã có trong danh mục của học phần. */
  readonly taken: ReadonlySet<string>;
}

/** Tìm trong mọi biểu ghi của trường, kể cả bản nháp: thủ thư cần biết sách đã nhập dù chưa công bố. */
export async function matchCitation(tx: Tx, citation: Citation, { rejected, taken }: MatchOptions): Promise<Match> {
  if (citation.isbn.length) {
    const rows = await tx.query<{ id: string }>(sql`
      SELECT DISTINCT i.id, i.visibility = 'public' AS shown FROM catalog.identifier d
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (d.tenant_id, d.instance_id)
       WHERE d.scheme = 'isbn' AND d.value = ANY (${citation.isbn}::text[]) AND i.id NOT IN (SELECT repository.hidden_instances())
       ORDER BY shown DESC, i.id LIMIT 5`);
    const usable = rows.filter(({ id }) => !rejected.includes(id));
    const free = usable.find(({ id }) => !taken.has(id));
    if (free) return { kind: 'found', instanceId: free.id };
    if (usable[0]) return { kind: 'taken', instanceId: usable[0].id };
  }
  const near = await findDuplicates(tx, { title: citation.title, isbn: [], doi: [] }, null);
  const candidate = near.find(({ id }) => !rejected.includes(id) && !taken.has(id));
  return candidate ? { kind: 'suggested', instanceId: candidate.id } : { kind: 'missing' };
}
