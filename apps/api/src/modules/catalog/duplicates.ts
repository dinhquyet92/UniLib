import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { RecordForm } from './record-form.js';

export interface Duplicate {
  readonly id: string;
  readonly title: string;
  readonly publishedYear: number | null;
  readonly authors: string[];
  readonly visibility: string;
  readonly reason: 'isbn' | 'doi' | 'title';
}
type Row = Omit<Duplicate, 'reason'> & { key: string; isbn: boolean; doi: boolean };

/**
 * Biểu ghi có sẵn trùng ISBN, DOI, hoặc có nhan đề gần giống. Chỉ để hỏi thủ thư, không tự gộp.
 * Nhan đề được dò từ hai đầu: sai chính tả ở đầu thì phần cuối vẫn khớp, và ngược lại. Sai ở cả hai đầu thì
 * không thấy; đổi lại chỉ mất vài mili giây với hàng trăm nghìn biểu ghi.
 */
export async function findDuplicates(tx: Tx, form: Pick<RecordForm, 'title' | 'isbn' | 'doi'>, except: string | null): Promise<Duplicate[]> {
  const [own] = await tx.query<{ key: string }>(sql`SELECT catalog.title_key(${form.title}) AS key`);
  const key = own?.key ?? '';
  const head = key.slice(0, 10);
  const tail = [...key].reverse().join('').slice(0, 10);
  const rows = await tx.query<Row>(sql`
    WITH near AS (
      SELECT id FROM (SELECT id FROM catalog.instance WHERE ${head} <> '' AND title_key ^@ ${head}
                       ORDER BY abs(length(title_key) - ${key.length}) LIMIT 300) a
      UNION SELECT id FROM (SELECT id FROM catalog.instance WHERE ${tail} <> '' AND title_tail ^@ ${tail}
                       ORDER BY abs(length(title_key) - ${key.length}) LIMIT 300) b
      UNION SELECT instance_id FROM catalog.identifier
             WHERE (scheme = 'isbn' AND value = ANY (${form.isbn})) OR (scheme = 'doi' AND value = ANY (${form.doi}))
    )
    SELECT i.id, i.title, i.published_year AS "publishedYear", i.visibility, i.title_key AS key,
           ARRAY(SELECT display_name FROM catalog.contribution c
                  WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id AND c.role = 'author' ORDER BY position) AS authors,
           EXISTS (SELECT FROM catalog.identifier d WHERE d.tenant_id = i.tenant_id AND d.instance_id = i.id
                    AND d.scheme = 'isbn' AND d.value = ANY (${form.isbn})) AS isbn,
           EXISTS (SELECT FROM catalog.identifier d WHERE d.tenant_id = i.tenant_id AND d.instance_id = i.id
                    AND d.scheme = 'doi' AND d.value = ANY (${form.doi})) AS doi
      FROM catalog.instance i JOIN near USING (id) WHERE i.id IS DISTINCT FROM ${except}::uuid AND i.id NOT IN (SELECT repository.hidden_instances())`);
  return rows
    .map(({ key: other, isbn, doi, ...row }) => ({
      ...row,
      score: isbn || doi ? 2 : titleSimilarity(key, other),
      reason: isbn ? ('isbn' as const) : doi ? ('doi' as const) : ('title' as const),
    }))
    .filter(({ score }) => score >= 0.85)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ score: _, ...row }) => row);
}

/** 0 tới 1. Nhận khoá đã bỏ dấu. "Tập 1" và "Tập 2" là hai cuốn khác nhau dù chỉ lệch một ký tự. */
export function titleSimilarity(rawA: string, rawB: string): number {
  const [a, b] = [rawA, rawB].map((key) => key.replace(/^(giao trinh|bai giang) (?=.)/, '')) as [string, string];
  const numbers = (key: string) => (key.match(/\b(\d+|[ivx]+)\b/g) ?? []).join(' ');
  if (!a || !b || numbers(a) !== numbers(b)) return 0;
  return 1 - editDistance(a, b) / Math.max(a.length, b.length);
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + Number(a[i - 1] !== b[j - 1]));
    }
    row = next;
  }
  return row[b.length]!;
}
