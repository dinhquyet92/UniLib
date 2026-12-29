import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, iso, type EraseResult, type EraseScope } from '../privacy/public/source.js';

export const spaceData = declarePersonalData({
  key: 'space',
  label: { vi: 'Đặt phòng học', en: 'Room bookings' },
  purpose: {
    vi: 'Giữ lịch đặt phòng của bạn để tránh trùng giờ, cho bạn nhận phòng và để thư viện biết phòng nào đã dùng.',
    en: 'Keeps your room bookings to avoid clashes, let you check in, and show the library which rooms were used.',
  },
  keep: {
    vi: 'Giữ tới khi bạn yêu cầu xoá hoặc rời trường. Không có hạn tự động.',
    en: 'Kept until you ask for erasure or leave the school. There is no automatic expiry.',
  },
  basis: 'service',
  tables: ['space.booking'],
  export: async (tx, personId) => {
    const rows = await tx.query<{ room: string; from: Date; to: Date; state: string; createdAt: Date }>(sql`
      SELECT r.name AS room, lower(b.slot) AS "from", upper(b.slot) AS "to", b.state, b.created_at AS "createdAt"
        FROM space.booking b
        JOIN space.room r ON (r.tenant_id, r.id) = (b.tenant_id, b.room_id)
       WHERE b.person_id = ${personId}
       ORDER BY lower(b.slot) DESC LIMIT ${EXPORT_LIMIT}`);
    return { booking: rows.map((r) => ({ ...r, from: iso(r.from), to: iso(r.to), createdAt: iso(r.createdAt) })) };
  },
  erase: async (tx, personId, scope: EraseScope): Promise<EraseResult> => {
    if (scope === 'optional') return { deleted: 0, anonymised: 0, kept: 0 };
    // Đặt chỗ còn hiệu lực ('booked') phải huỷ trước: CHECK chỉ cho bỏ liên kết khi state <> 'booked'.
    // Huỷ cả lượt đã quá giờ mà chưa nhận phòng, vì lượt đó cũng không còn dùng được.
    await tx.query(sql`UPDATE space.booking SET state = 'cancelled' WHERE person_id = ${personId} AND state = 'booked'`);
    const [a] = await tx.query<{ n: number }>(sql`
      WITH u AS (UPDATE space.booking SET person_id = NULL WHERE person_id = ${personId} RETURNING 1)
      SELECT count(*)::int AS n FROM u`);
    return { deleted: 0, anonymised: a?.n ?? 0, kept: 0 };
  },
});
