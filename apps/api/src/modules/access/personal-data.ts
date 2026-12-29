import { sql, type Sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, iso, type EraseResult, type EraseScope } from '../privacy/public/source.js';

type When = Date | string | null;

/**
 * Dữ liệu đọc tài liệu số của một bạn đọc. Không trả vé, mã băm thiết bị, khoá công khai hay mã giấy phép LCP;
 * đó là bí mật của hệ thống chứ không phải thông tin của bạn.
 */
export const accessPersonalData = declarePersonalData({
  key: 'access',
  label: { vi: 'Đọc tài liệu số', en: 'Reading digital documents' },
  purpose: {
    vi: 'Cho mượn và đọc tài liệu số theo quyền, giới hạn nhịp đọc, đọc thử bản nộp chờ duyệt, và đăng ký thiết bị đọc offline.',
    en: 'Lending and reading digital documents according to your rights, limiting reading pace, previewing submissions awaiting review, and registering offline reading devices.',
  },
  keep: {
    vi: 'Phiên đọc tự xoá sau 30 ngày; số trang đã phát xoá sau 1 ngày; yêu cầu thêm hay đặt lại thiết bị đã xử lý xoá sau 30 ngày. Lượt mượn số, quyền đọc thử và thiết bị đã đăng ký được giữ cùng tài khoản; thiết bị bị gỡ hiện ra như đã thu hồi.',
    en: 'Reading sessions are deleted after 30 days; pages-served counters after 1 day; handled device add/reset requests after 30 days. Digital loans, preview grants and registered devices are kept with your account; removed devices show as revoked.',
  },
  basis: 'service',
  tables: ['access.digital_loan', 'access.read_session', 'access.read_usage', 'access.review_grant', 'access.reader_device', 'access.device_request'],
  export: async (tx, personId) => {
    const loans = await tx.query<{ title: string; label: string; startsAt: When; dueAt: When; endedAt: When }>(sql`
      SELECT repository.shown_title(i.tenant_id, i.id, i.title) AS title, o.label, d.starts_at AS "startsAt", d.due_at AS "dueAt", d.ended_at AS "endedAt"
        FROM access.digital_loan d
        JOIN repository.digital_object o ON (o.tenant_id, o.id) = (d.tenant_id, d.digital_object_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
       WHERE d.person_id = ${personId} ORDER BY d.starts_at DESC LIMIT ${EXPORT_LIMIT}`);
    const sessions = await tx.query<{ title: string; label: string; onsite: boolean; startedAt: When; closedAt: When }>(sql`
      SELECT repository.shown_title(i.tenant_id, i.id, i.title) AS title, o.label, s.onsite, s.started_at AS "startedAt", s.closed_at AS "closedAt"
        FROM access.read_session s
        JOIN repository.digital_object o ON (o.tenant_id, o.id) = (s.tenant_id, s.digital_object_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
       WHERE s.person_id = ${personId} ORDER BY s.started_at DESC LIMIT ${EXPORT_LIMIT}`);
    const usage = await tx.query<{ title: string; label: string; slot: When; pages: number }>(sql`
      SELECT repository.shown_title(i.tenant_id, i.id, i.title) AS title, o.label, u.slot, u.pages
        FROM access.read_usage u
        JOIN repository.digital_object o ON (o.tenant_id, o.id) = (u.tenant_id, u.digital_object_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
       WHERE u.person_id = ${personId} ORDER BY u.slot DESC LIMIT ${EXPORT_LIMIT}`);
    const grants = await tx.query<{ title: string; expiresAt: When }>(sql`
      SELECT repository.shown_title(i.tenant_id, i.id, i.title) AS title, g.expires_at AS "expiresAt"
        FROM access.review_grant g
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (g.tenant_id, g.instance_id)
       WHERE g.person_id = ${personId} ORDER BY g.expires_at DESC LIMIT ${EXPORT_LIMIT}`);
    const devices = await tx.query<{ name: string; isPrimary: boolean; createdAt: When; lastSeenAt: When; revokedAt: When; revokedBy: string | null }>(sql`
      SELECT name, is_primary AS "isPrimary", created_at AS "createdAt", last_seen_at AS "lastSeenAt", revoked_at AS "revokedAt", revoked_by AS "revokedBy"
        FROM access.reader_device WHERE person_id = ${personId} ORDER BY created_at DESC LIMIT ${EXPORT_LIMIT}`);
    const requests = await tx.query<{ kind: string; deviceName: string; status: string; createdAt: When; expiresAt: When; effectiveAt: When }>(sql`
      SELECT kind, device_name AS "deviceName", status, created_at AS "createdAt", expires_at AS "expiresAt", effective_at AS "effectiveAt"
        FROM access.device_request WHERE person_id = ${personId} ORDER BY created_at DESC LIMIT ${EXPORT_LIMIT}`);
    return {
      digital_loan: loans.map((r) => ({ title: r.title, file: r.label, startsAt: iso(r.startsAt), dueAt: iso(r.dueAt), endedAt: iso(r.endedAt) })),
      read_session: sessions.map((r) => ({ title: r.title, file: r.label, onsite: r.onsite, startedAt: iso(r.startedAt), closedAt: iso(r.closedAt) })),
      read_usage: usage.map((r) => ({ title: r.title, file: r.label, slot: iso(r.slot), pages: r.pages })),
      review_grant: grants.map((r) => ({ title: r.title, expiresAt: iso(r.expiresAt) })),
      reader_device: devices.map((r) => ({ name: r.name, isPrimary: r.isPrimary, createdAt: iso(r.createdAt), lastSeenAt: iso(r.lastSeenAt), revokedAt: iso(r.revokedAt), revokedBy: r.revokedBy })),
      device_request: requests.map((r) => ({ kind: r.kind, deviceName: r.deviceName, status: r.status, createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt), effectiveAt: iso(r.effectiveAt) })),
    };
  },
  erase: async (tx, personId, scope: EraseScope): Promise<EraseResult> => {
    // Các bảng này không có bảng con tham chiếu tới chúng nên xoá theo thứ tự nào cũng được.
    const count = async (statement: Sql): Promise<number> => (await tx.query<{ n: number }>(statement))[0]?.n ?? 0;
    let deleted = 0;
    let anonymised = 0;
    deleted += await count(sql`WITH x AS (DELETE FROM access.read_session WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM x`);
    deleted += await count(sql`WITH x AS (DELETE FROM access.read_usage WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM x`);
    deleted += await count(sql`WITH x AS (DELETE FROM access.reader_device WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM x`);
    deleted += await count(sql`WITH x AS (DELETE FROM access.device_request WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM x`);
    if (scope === 'full') {
      deleted += await count(sql`WITH x AS (DELETE FROM access.review_grant WHERE person_id = ${personId} RETURNING 1) SELECT count(*)::int AS n FROM x`);
      // Lượt mượn đã đóng: bỏ liên kết (CHECK chỉ cho NULL khi đã đóng). Lượt còn mở giữ nguyên.
      anonymised += await count(sql`
        WITH u AS (UPDATE access.digital_loan SET person_id = NULL
                    WHERE person_id = ${personId} AND ended_at IS NOT NULL RETURNING 1)
        SELECT count(*)::int AS n FROM u`);
    }
    // 'optional' không đụng lượt mượn số và quyền đọc thử nên chúng cũng còn.
    const kept = await count(sql`
      SELECT ((SELECT count(*) FROM access.digital_loan WHERE person_id = ${personId})
            + (SELECT count(*) FROM access.review_grant WHERE person_id = ${personId}))::int AS n`);
    return { deleted, anonymised, kept };
  },
});
