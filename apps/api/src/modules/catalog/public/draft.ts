import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { audit } from '../audit.js';
import { writeParts } from '../cataloging.service.js';
import type { RecordForm } from '../record-form.js';

/** Sách mới về, chưa biên mục (docs/dac-ta/acquisition.md, mục 3). */
export interface DraftBook {
  readonly title: string;
  readonly authors: readonly string[];
  readonly publisher: string | null;
  readonly publishedYear: number | null;
  /** ISBN-13 đã chuẩn hoá. */
  readonly isbn: string | null;
}

/**
 * Tạo biểu ghi nháp ('staff') để thủ thư biên mục tiếp; không công bố, không tạo bản in. Trùng ISBN với biểu ghi có sẵn thì
 * trả biểu ghi đó, không tạo mới.
 */
export async function createDraft(tx: Tx, book: DraftBook, actorId: string): Promise<string> {
  if (book.isbn) {
    // Hai đợt nhận cùng ISBN đến cùng lúc chỉ tạo một biểu ghi.
    await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`catalog:${tx.tenantId}:isbn:${book.isbn}`}, 0))`);
    const [found] = await tx.query<{ id: string }>(sql`
      SELECT instance_id AS id FROM catalog.identifier WHERE scheme = 'isbn' AND value = ${book.isbn} ORDER BY instance_id LIMIT 1`);
    if (found) return found.id;
  }
  const [row] = await tx.query<{ id: string }>(sql`
    INSERT INTO catalog.instance (kind, title, publisher, published_year, visibility)
    VALUES ('book', ${book.title}, ${book.publisher}, ${book.publishedYear}, 'staff') RETURNING id`);
  if (!row) throw new Error('Không tạo được biểu ghi');
  const form: RecordForm = {
    kind: 'book', title: book.title, subtitle: null, language: 'vi', publisher: book.publisher, publishedYear: book.publishedYear,
    abstract: { vi: null, en: null }, contributors: book.authors.map((name) => ({ name, role: 'author' as const })),
    subjects: [], isbn: book.isbn ? [book.isbn] : [], issn: [], doi: [],
  };
  await writeParts(tx, row.id, form, null);
  await audit(tx, actorId, 'catalog.instance.create', row.id, { from: 'acquisition' });
  return row.id;
}
