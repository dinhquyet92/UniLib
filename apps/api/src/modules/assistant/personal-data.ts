import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, type EraseResult } from '../privacy/public/source.js';

/** Chỉ có số tiền theo ngày; câu hỏi và câu trả lời không được lưu. */
export const assistantData = declarePersonalData({
  key: 'assistant',
  label: { vi: 'Mức dùng trợ lý AI', en: 'AI assistant usage' },
  purpose: {
    vi: 'Tính chi phí trợ lý AI theo ngày của riêng bạn để giữ hạn mức dùng. Không lưu nội dung câu hỏi.',
    en: 'Tracks your own daily AI assistant cost to enforce the usage limit. The content of your questions is not stored.',
  },
  keep: {
    vi: 'Tự xoá sau 30 ngày.',
    en: 'Deleted automatically after 30 days.',
  },
  basis: 'service',
  tables: ['assistant.spend_person'],
  export: async (tx, personId) => {
    const rows = await tx.query<{ day: string; cost: number }>(sql`
      SELECT day::text AS day, cost::float8 AS cost FROM assistant.spend_person
       WHERE person_id = ${personId} ORDER BY day DESC LIMIT ${EXPORT_LIMIT}`);
    return { spend_person: rows };
  },
  erase: async (tx, personId): Promise<EraseResult> => {
    const [{ n }] = (await tx.query<{ n: number }>(sql`
      WITH d AS (DELETE FROM assistant.spend_person WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM d`)) as [{ n: number }];
    return { deleted: n, anonymised: 0, kept: 0 };
  },
});
