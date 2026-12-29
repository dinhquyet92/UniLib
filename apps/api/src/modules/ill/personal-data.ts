import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, type EraseResult, type EraseScope, iso } from '../privacy/public/source.js';

type When = Date | string | null;

/** Yêu cầu liên thư viện của một bạn đọc (phía trường mượn). Không trả tên đối tác hay người xử lý. */
export const illPersonalData = declarePersonalData({
  key: 'ill',
  label: { vi: 'Yêu cầu liên thư viện', en: 'Interlibrary loan requests' },
  purpose: {
    vi: 'Nhờ thư viện mượn sách hoặc xin bản sao bài từ thư viện khác khi trường không có, và theo dõi hạn trả.',
    en: 'Asking the library to borrow a book or get a copy of an article from another library when this one does not hold it, and tracking the return date.',
  },
  keep: {
    vi: 'Giữ đến 180 ngày sau khi yêu cầu đóng, rồi bỏ liên kết với bạn và xoá ghi chú của bạn; chỉ còn số liệu không nhận ra người.',
    en: 'Kept for up to 180 days after the request closes, then it is unlinked from you and your note is deleted; only figures that cannot identify you remain.',
  },
  basis: 'service',
  tables: ['ill.request'],
  export: async (tx, personId) => {
    const rows = await tx.query<{ kind: string; state: string; title: string; author: string | null; isbn: string | null; issn: string | null; citation: string | null; pages: string | null; note: string | null; neededBy: When; dueAt: When; reason: string | null; createdAt: When; closedAt: When }>(sql`
      SELECT kind, state, title, author, isbn, issn, citation, pages, note, needed_by AS "neededBy", due_at AS "dueAt",
             reason, created_at AS "createdAt", closed_at AS "closedAt"
        FROM ill.request WHERE role = 'borrower' AND person_id = ${personId} ORDER BY created_at DESC LIMIT ${EXPORT_LIMIT}`);
    return {
      request: rows.map((r) => ({
        kind: r.kind, state: r.state, title: r.title, author: r.author, isbn: r.isbn, issn: r.issn, citation: r.citation,
        pages: r.pages, note: r.note, neededBy: iso(r.neededBy), dueAt: iso(r.dueAt), cancelReason: r.reason,
        createdAt: iso(r.createdAt), closedAt: iso(r.closedAt),
      })),
    };
  },
  /**
   * 'optional': huỷ yêu cầu chưa ai xử lý. 'full': thêm bỏ liên kết, xoá lời ghi của mọi yêu cầu đã đóng (như việc nền ẩn danh, nhưng
   * không chờ 180 ngày). Yêu cầu còn đang chạy (đã duyệt, đang gửi, đang mượn) giữ nguyên và tính vào `kept`.
   * Bảng có RLS theo `app.person_id`, nên đặt giá trị đó trong hàm rồi trả lại.
   */
  erase: async (tx, personId, scope: EraseScope): Promise<EraseResult> => {
    const [before] = await tx.query<{ v: string | null }>(sql`SELECT current_setting('app.person_id', true) AS v`);
    await tx.query(sql`SELECT set_config('app.person_id', ${personId}, true)`);
    {
      await tx.query(sql`
        UPDATE ill.request SET state = 'cancelled', closed_at = now(), reason = 'Bạn đọc xoá dữ liệu cá nhân'
         WHERE role = 'borrower' AND person_id = ${personId} AND state = 'requested' RETURNING 1 AS ok`);
      // Không dùng RETURNING: dòng mới đã mất person_id nên không còn qua được chính sách đọc.
      const [todo] = scope === 'full' ? await tx.query<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM ill.request WHERE role = 'borrower' AND person_id = ${personId} AND closed_at IS NOT NULL AND anonymized_at IS NULL`) : [];
      if (todo && todo.n > 0) {
        await tx.query(sql`
          UPDATE ill.request SET person_id = NULL, note = NULL, reason = NULL, fee_note = NULL, anonymized_at = now()
           WHERE role = 'borrower' AND person_id = ${personId} AND closed_at IS NOT NULL AND anonymized_at IS NULL`);
      }
      const [left] = await tx.query<{ n: number }>(sql`SELECT count(*)::int AS n FROM ill.request WHERE role = 'borrower' AND person_id = ${personId}`);
      await tx.query(sql`SELECT set_config('app.person_id', ${before?.v ?? ''}, true)`);
      return { deleted: 0, anonymised: todo?.n ?? 0, kept: left?.n ?? 0 };
    }
  },
  // Sách đang mượn về mà chưa trả thì chưa xoá được.
  holds: async (tx, personId) => {
    const [row] = await tx.query<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM ill.request WHERE role = 'borrower' AND person_id = ${personId} AND state = 'received' AND kind = 'loan' AND closed_at IS NULL`);
    return row && row.n > 0
      ? [{ code: 'ill_open', message: { vi: 'Còn sách mượn liên thư viện chưa trả.', en: 'You still have an interlibrary loan that has not been returned.' } }]
      : [];
  },
});
