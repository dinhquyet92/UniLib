import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, iso } from './public/source.js';

/** Hồ sơ, quan hệ với trường, và chính các yêu cầu, đồng ý đã ghi ở module này. */
export const iamPersonalData = declarePersonalData({
  key: 'iam',
  label: { vi: 'Hồ sơ và yêu cầu về dữ liệu', en: 'Profile and data requests' },
  purpose: { vi: 'Nhận ra bạn khi đăng nhập, biết bạn thuộc đơn vị nào, và lưu bằng chứng về các lựa chọn, yêu cầu của bạn.', en: 'Recognise you at sign-in, know your unit, and keep evidence of your choices and requests.' },
  keep: { vi: 'Trong thời gian bạn học hoặc làm việc ở trường; yêu cầu và lựa chọn đồng ý giữ 5 năm.', en: 'While you study or work at the school; requests and consent choices are kept for 5 years.' },
  basis: 'service',
  tables: ['iam.affiliation', 'iam.role_grant', 'iam.account_mismatch', 'privacy.request', 'privacy.consent_event'],
  async export(tx, personId) {
    const [profile, affiliations, roles, requests, consents] = await Promise.all([
      tx.query(sql`SELECT external_id AS code, email, full_name AS name, status, source, keep_history AS "keepHistory", created_at AS "createdAt"
                     FROM iam.person WHERE id = ${personId}`),
      tx.query(sql`SELECT kind, org_unit AS unit, lower(valid) AS "from", upper(valid) AS "to" FROM iam.affiliation WHERE person_id = ${personId} LIMIT ${EXPORT_LIMIT}`),
      tx.query(sql`SELECT g.role, l.code AS library, g.expires_at AS "expiresAt" FROM iam.role_grant g
                     LEFT JOIN iam.library l ON (l.tenant_id, l.id) = (g.tenant_id, g.library_id) WHERE g.person_id = ${personId} LIMIT ${EXPORT_LIMIT}`),
      tx.query(sql`SELECT kind, state, detail, received_at AS "receivedAt", due_at AS "dueAt", extended_until AS "extendedUntil", closed_at AS "closedAt", outcome
                     FROM privacy.request WHERE person_id = ${personId} ORDER BY received_at DESC LIMIT ${EXPORT_LIMIT}`),
      tx.query(sql`SELECT purpose, granted, version, channel, at FROM privacy.consent_event WHERE person_id = ${personId} ORDER BY at DESC LIMIT ${EXPORT_LIMIT}`),
    ]);
    const dates = <T extends Record<string, unknown>>(rows: T[]) =>
      rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? iso(v) : (v as never)])));
    return { profile: dates(profile), affiliations: dates(affiliations), roles: dates(roles), requests: dates(requests), consents: dates(consents) };
  },
});
