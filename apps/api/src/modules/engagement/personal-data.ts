import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, iso, type Cell, type EraseResult } from '../privacy/public/source.js';

// Nhan đề chỉ hiện khi tài liệu đang công khai, giống màn hình Tủ sách (shelves.ts): không để gói xuất lộ nhan đề tài liệu đã bị hạn chế.
const TITLE = sql`CASE WHEN i.visibility = 'public' THEN i.title END`;

/** Ghi chú, trang đang đọc, tủ sách: dữ liệu bạn tự tạo khi đọc. */
export const engagementData = declarePersonalData({
  key: 'engagement',
  label: { vi: 'Ghi chú, trang đang đọc và tủ sách', en: 'Notes, reading position and shelves' },
  purpose: {
    vi: 'Lưu ghi chú của bạn trên tài liệu, nhớ trang đang đọc dở để mở tiếp ở thiết bị khác, và giữ các tủ sách bạn tự lập.',
    en: 'Keeps your notes on documents, remembers where you stopped reading so you can continue on another device, and keeps the shelves you made.',
  },
  keep: {
    vi: 'Giữ tới khi bạn tự xoá (ghi chú, tủ sách) hoặc yêu cầu xoá dữ liệu, hoặc khi rời trường. Không có hạn tự động.',
    en: 'Kept until you delete it (notes, shelves), ask for your data to be erased, or leave the school. There is no automatic expiry.',
  },
  basis: 'service',
  tables: ['engagement.annotation', 'engagement.reading_position', 'engagement.shelf', 'engagement.shelf_item'],
  export: async (tx, personId) => {
    const notes = await tx.query<{ id: string; title: string | null; label: string; target: Cell; body: string | null; sharedWith: string | null; createdAt: Date; updatedAt: Date }>(sql`
      SELECT a.id, ${TITLE} AS title, d.label, a.target, a.body, c.code AS "sharedWith",
             a.created_at AS "createdAt", a.updated_at AS "updatedAt"
        FROM engagement.annotation a
        JOIN repository.digital_object d ON (d.tenant_id, d.id) = (a.tenant_id, a.digital_object_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (d.tenant_id, d.instance_id)
        LEFT JOIN course.section s ON (s.tenant_id, s.id) = (a.tenant_id, a.shared_section_id)
        LEFT JOIN course.course c ON (c.tenant_id, c.id) = (s.tenant_id, s.course_id)
       WHERE a.person_id = ${personId}
       ORDER BY a.created_at DESC LIMIT ${EXPORT_LIMIT}`);
    const positions = await tx.query<{ title: string | null; label: string; page: number; updatedAt: Date }>(sql`
      SELECT ${TITLE} AS title, d.label, p.page, p.updated_at AS "updatedAt"
        FROM engagement.reading_position p
        JOIN repository.digital_object d ON (d.tenant_id, d.id) = (p.tenant_id, p.digital_object_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (d.tenant_id, d.instance_id)
       WHERE p.person_id = ${personId}
       ORDER BY p.updated_at DESC LIMIT ${EXPORT_LIMIT}`);
    const shelves = await tx.query<{ name: string; createdAt: Date }>(sql`
      SELECT name, created_at AS "createdAt" FROM engagement.shelf
       WHERE person_id = ${personId} ORDER BY name LIMIT ${EXPORT_LIMIT}`);
    const items = await tx.query<{ shelf: string; title: string | null; addedAt: Date }>(sql`
      SELECT s.name AS shelf, ${TITLE} AS title, t.added_at AS "addedAt"
        FROM engagement.shelf_item t
        JOIN engagement.shelf s ON (s.tenant_id, s.id) = (t.tenant_id, t.shelf_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (t.tenant_id, t.instance_id)
       WHERE t.person_id = ${personId}
       ORDER BY s.name, t.added_at DESC LIMIT ${EXPORT_LIMIT}`);
    return {
      annotation: notes.map((r) => ({ ...r, createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt) })),
      reading_position: positions.map((r) => ({ ...r, updatedAt: iso(r.updatedAt) })),
      shelf: shelves.map((r) => ({ ...r, createdAt: iso(r.createdAt) })),
      shelf_item: items.map((r) => ({ ...r, addedAt: iso(r.addedAt) })),
    };
  },
  // 'optional' và 'full' như nhau: cả bốn bảng đều do bạn đọc tự tạo và không phục vụ nghĩa vụ nào.
  erase: async (tx, personId): Promise<EraseResult> => {
    // Bốn bảng có RLS `owner_only` theo app.person_id; người phụ trách xử lý yêu cầu không phải chủ nên tự đặt rồi trả lại giá trị cũ.
    const [{ prev }] = (await tx.query<{ prev: string | null }>(sql`
      SELECT current_setting('app.person_id', true) AS prev`)) as [{ prev: string | null }];
    await tx.query(sql`SELECT set_config('app.person_id', ${personId}, true)`);
    try {
      const count = async (rows: Promise<readonly { n: number }[]>) => (await rows)[0]?.n ?? 0;
      const notes = await count(tx.query<{ n: number }>(sql`
        WITH d AS (DELETE FROM engagement.annotation WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM d`));
      const positions = await count(tx.query<{ n: number }>(sql`
        WITH d AS (DELETE FROM engagement.reading_position WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM d`));
      const items = await count(tx.query<{ n: number }>(sql`
        WITH d AS (DELETE FROM engagement.shelf_item WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM d`));
      const shelves = await count(tx.query<{ n: number }>(sql`
        WITH d AS (DELETE FROM engagement.shelf WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM d`));
      return { deleted: notes + positions + items + shelves, anonymised: 0, kept: 0 };
    } finally {
      await tx.query(sql`SELECT set_config('app.person_id', ${prev ?? ''}, true)`);
    }
  },
});
