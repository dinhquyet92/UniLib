import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from './audit.js';
import { writeParts } from './cataloging.service.js';
import { instanceEvent } from './events.js';
import { assignHandle } from './handles.js';
import type { RecordForm } from './record-form.js';

/**
 * Biểu ghi của một bản nộp luận văn (docs/13). Kho số gọi qua public.ts; biên mục vẫn là nơi duy nhất
 * ghi vào bảng của catalog. Biểu ghi ở trạng thái 'staff' cho tới khi công bố, nên không lộ ra ngoài.
 */
export interface ThesisRecord {
  readonly title: string;
  readonly subtitle: string | null;
  readonly language: string;
  readonly year: number;
  readonly abstract: { readonly vi: string | null; readonly en: string | null };
  readonly author: string;
  readonly advisor: string | null;
  readonly keywords: readonly string[];
}

/** Tạo biểu ghi nháp để tệp tải lên có chỗ gắn vào. */
export async function createThesisRecord(tx: Tx, title: string): Promise<string> {
  const [row] = await tx.query<{ id: string }>(sql`
    INSERT INTO catalog.instance (kind, title, visibility) VALUES ('thesis', ${title}, 'staff') RETURNING id`);
  if (!row) throw new Error('Không tạo được biểu ghi');
  return row.id;
}

/** Nhan đề tạm trong lúc soạn, để thủ thư tìm thấy khi cần. */
export async function renameThesisRecord(tx: Tx, instanceId: string, title: string): Promise<void> {
  await tx.query(sql`
    UPDATE catalog.instance SET title = ${title}, updated_at = now()
     WHERE id = ${instanceId} AND kind = 'thesis' AND visibility = 'staff' AND title IS DISTINCT FROM ${title}`);
}

/**
 * Ghi siêu dữ liệu đã duyệt, đưa vào bộ sưu tập, công khai và cấp handle trong cùng giao dịch của bên gọi.
 * CSDL chặn nếu bản nộp chưa ở trạng thái đã duyệt. Trả về handle, hoặc null nếu trường chưa có tiền tố.
 */
export async function publishThesisRecord(
  tx: Tx, instanceId: string, record: ThesisRecord, collectionId: string, actorId: string,
): Promise<string | null> {
  await tx.query(sql`SELECT 1 FROM catalog.instance WHERE id = ${instanceId} FOR UPDATE`);
  const form: RecordForm = {
    kind: 'thesis', title: record.title, subtitle: record.subtitle, language: record.language, publisher: null,
    publishedYear: record.year, abstract: record.abstract,
    contributors: [{ name: record.author, role: 'author' }, ...(record.advisor ? [{ name: record.advisor, role: 'advisor' as const }] : [])],
    subjects: [...new Set(record.keywords)], isbn: [], issn: [], doi: [],
  };
  const { vi, en } = record.abstract;
  await tx.query(sql`
    UPDATE catalog.instance
       SET kind = 'thesis', title = ${form.title}, subtitle = ${form.subtitle}, language = ${form.language},
           published_year = ${form.publishedYear},
           abstract = ${vi || en ? JSON.stringify({ ...(vi && { vi }), ...(en && { en }) }) : null},
           visibility = 'public', first_public_at = coalesce(first_public_at, now()), version = version + 1, updated_at = now()
     WHERE id = ${instanceId}`);
  await tx.query(sql`DELETE FROM catalog.contribution WHERE instance_id = ${instanceId}`);
  await tx.query(sql`DELETE FROM catalog.instance_subject WHERE instance_id = ${instanceId}`);
  await writeParts(tx, instanceId, form, null);
  await tx.query(sql`
    INSERT INTO catalog.instance_collection (instance_id, collection_id) VALUES (${instanceId}, ${collectionId})
    ON CONFLICT DO NOTHING`);
  await assignHandle(tx, instanceId);
  await instanceEvent(tx, 'published', instanceId);
  await audit(tx, actorId, 'catalog.instance.publish', instanceId, { from: 'submission' });
  const [handle] = await tx.query<{ value: string }>(sql`
    SELECT value FROM catalog.identifier WHERE instance_id = ${instanceId} AND scheme = 'handle'`);
  return handle?.value ?? null;
}
