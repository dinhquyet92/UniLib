import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, iso, type EraseResult, type Hold } from '../privacy/public/source.js';

/** `advisor_id` và các ghi chú duyệt là việc của giảng viên, thư viện nên không xuất. */
export const repositoryData = declarePersonalData({
  key: 'repository',
  label: { vi: 'Bản nộp luận văn, khoá luận', en: 'Thesis submissions' },
  purpose: {
    vi: 'Giữ bản nộp của bạn để giảng viên hướng dẫn và thư viện duyệt, rồi công bố vào kho học liệu của trường.',
    en: 'Keeps your submission for review by your advisor and the library, then publishing in the school repository.',
  },
  keep: {
    vi: 'Giữ tới khi bạn yêu cầu xoá (khi chưa công bố) hoặc rời trường. Bản đã công bố là tài liệu của kho nên có thể phải giữ lại theo quy định lưu trữ. Không có hạn tự động.',
    en: 'Kept until you ask for erasure (while unpublished) or leave the school. A published work belongs to the repository and may have to be kept under archive rules. There is no automatic expiry.',
  },
  basis: 'service',
  tables: ['repository.submission'],
  export: async (tx, personId) => {
    const rows = await tx.query<{ title: string; state: string; licenceAgreedAt: Date | null; updatedAt: Date }>(sql`
      SELECT coalesce(metadata ->> 'title', '') AS title, state, licence_agreed_at AS "licenceAgreedAt", updated_at AS "updatedAt"
        FROM repository.submission WHERE submitter_id = ${personId}
       ORDER BY updated_at DESC LIMIT ${EXPORT_LIMIT}`);
    return { submission: rows.map((r) => ({ ...r, licenceAgreedAt: iso(r.licenceAgreedAt), updatedAt: iso(r.updatedAt) })) };
  },
  // Tên tác giả là thông tin trích dẫn: giữ mọi bản nộp.
  erase: async (tx, personId): Promise<EraseResult> => {
    const [{ n }] = (await tx.query<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM repository.submission WHERE submitter_id = ${personId}`)) as [{ n: number }];
    return { deleted: 0, anonymised: 0, kept: n };
  },
  holds: async (tx, personId) => {
    const out: Hold[] = [];
    const [{ n }] = (await tx.query<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM repository.submission
       WHERE submitter_id = ${personId} AND state NOT IN ('draft', 'published', 'rejected')`)) as [{ n: number }];
    if (n > 0) out.push({ code: 'thesis_in_review', message: { vi: `Còn ${n} bản nộp luận văn chưa xong`, en: `${n} thesis submission(s) not yet finished` } });
    return out;
  },
});
