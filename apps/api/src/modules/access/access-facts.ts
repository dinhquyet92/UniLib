import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { mayReview, type Resource, type Subject } from './decide.js';

export interface DigitalObject extends Resource {
  readonly id: string;
  readonly instanceId: string;
  readonly label: string;
  readonly title: string;
  readonly visibility: 'public' | 'staff' | 'withdrawn';
  /** Cho phép lưu đệm mã hoá trên máy bạn đọc (docs/dac-ta/doc-offline.md). */
  readonly offlineAllowed: boolean;
}

interface Row extends Omit<DigitalObject, 'published' | 'copies'> {
  readonly limit: number | null;
  readonly inUse: number;
  readonly mine: boolean;
}

/** Mọi dữ kiện để quyết định, đọc lại từ CSDL mỗi lần nên thay đổi quyền có hiệu lực ngay. */
export async function loadObjects(
  tx: Tx,
  by: { readonly instanceId: string } | { readonly objectId: string } | { readonly instanceIds: readonly string[] },
  personId: string | null,
): Promise<DigitalObject[]> {
  const instanceId = 'instanceId' in by ? by.instanceId : null;
  const objectId = 'objectId' in by ? by.objectId : null;
  const instanceIds = 'instanceIds' in by ? by.instanceIds : null;
  const rows = await tx.query<Row>(sql`
    SELECT o.id, o.instance_id AS "instanceId", o.label, i.title, i.visibility, p.level,
           EXISTS (SELECT FROM repository.file f
                    WHERE (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id)
                      AND f.role IN ('reading','hls') AND f.scan_status = 'clean') AS "hasFile",
           lower(l.valid)::text AS "licenceFrom", upper(l.valid)::text AS "licenceUntil",
           p.embargo_until::text AS "embargoUntil",
           p.affiliations, p.course_ids AS "courseIds",
           coalesce(p.onsite_only, false) AS "onsiteOnly", coalesce(p.offline_allowed, false) AS "offlineAllowed", coalesce(l.allow_download, false) AS "allowDownload",
           l.concurrent_limit AS "limit", loans."inUse", loans.mine,
           EXISTS (SELECT FROM repository.restriction x
                    WHERE (x.tenant_id, x.instance_id) = (o.tenant_id, o.instance_id) AND x.state = 'active') AS restricted,
           EXISTS (SELECT FROM iam.role_grant r
                    WHERE r.tenant_id = o.tenant_id AND r.person_id = ${personId}::uuid
                      AND r.role = 'repository_restricted' AND (r.expires_at IS NULL OR r.expires_at > now())) AS cleared,
           -- Đọc thử khi duyệt: người hướng dẫn lúc chờ họ; người duyệt của khoa lúc chờ khoa, sau khi bấm "Đọc thử"; thủ thư kho số, hay người phụ trách tài liệu hạn chế, lúc chờ thư
           -- viện, sau khi bấm "Đọc thử". Tài liệu hạn chế thì mayReview() ở decide.ts thu hẹp tiếp.
           EXISTS (SELECT FROM repository.submission s
                    WHERE (s.tenant_id, s.instance_id) = (o.tenant_id, o.instance_id) AND (
                          (s.state = 'advisor_review' AND s.advisor_id = ${personId}::uuid)
                       OR (s.state = 'unit_review' AND s.submitter_id <> ${personId}::uuid
                           AND EXISTS (SELECT FROM access.review_grant g
                                        WHERE (g.tenant_id, g.instance_id) = (s.tenant_id, s.instance_id)
                                          AND g.person_id = ${personId}::uuid AND g.expires_at > now())
                           AND (${personId}::uuid IN (SELECT repository.active_reviewers(s.tenant_id, s.unit_code))
                                OR EXISTS (SELECT FROM iam.role_grant r
                                            WHERE r.tenant_id = s.tenant_id AND r.person_id = ${personId}::uuid
                                              AND r.role = 'repository_restricted' AND (r.expires_at IS NULL OR r.expires_at > now()))))
                       OR (s.state IN ('library_review','approved')
                           AND EXISTS (SELECT FROM access.review_grant g
                                        WHERE (g.tenant_id, g.instance_id) = (s.tenant_id, s.instance_id)
                                          AND g.person_id = ${personId}::uuid AND g.expires_at > now())
                           AND EXISTS (SELECT FROM iam.role_grant r
                                        WHERE r.tenant_id = s.tenant_id AND r.person_id = ${personId}::uuid
                                          AND r.role IN ('repository_manager','repository_restricted') AND (r.expires_at IS NULL OR r.expires_at > now())))
                    )) AS reviewing,
           -- Yêu cầu bản sao đã duyệt của chính người này. RLS chỉ cho thấy khi app.person_id là người đó (hoặc thủ thư kho số).
           EXISTS (SELECT FROM access.copy_request c
                    WHERE (c.tenant_id, c.digital_object_id) = (o.tenant_id, o.id) AND c.person_id = ${personId}::uuid
                      AND c.status = 'approved' AND c.valid_until > now() AND c.downloads_left > 0) AS exception
      FROM repository.digital_object o
      JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
      LEFT JOIN access.policy  p ON (p.tenant_id, p.digital_object_id) = (o.tenant_id, o.id)
      LEFT JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS "inUse", coalesce(bool_or(d.person_id = ${personId}::uuid), false) AS mine
          FROM access.digital_loan d
         WHERE (d.tenant_id, d.digital_object_id) = (o.tenant_id, o.id)
           AND d.ended_at IS NULL AND d.due_at > clock_timestamp()) loans
     WHERE (o.instance_id = ${instanceId}::uuid OR o.id = ${objectId}::uuid OR o.instance_id = ANY (${instanceIds}::uuid[]))
     ORDER BY o.id`);
  return rows.map(({ limit, inUse, mine, ...row }) => ({
    ...row,
    reviewing: mayReview(row),
    published: row.visibility === 'public',
    copies: { limit, inUse, mine },
  }));
}

/** null: người này không còn là thành viên đang hoạt động. */
export async function loadMember(tx: Tx, personId: string, today: string): Promise<Subject | null> {
  const [person] = await tx.query<{ affiliations: string[]; courseIds: string[] }>(sql`
    SELECT ARRAY(SELECT DISTINCT kind FROM iam.affiliation a
                  WHERE (a.tenant_id, a.person_id) = (p.tenant_id, p.id) AND a.valid @> ${today}::date) AS affiliations,
           ARRAY(SELECT DISTINCT s.course_id FROM course.enrolment e
                   JOIN course.section s ON (s.tenant_id, s.id) = (e.tenant_id, e.section_id)
                  WHERE (e.tenant_id, e.person_id) = (p.tenant_id, p.id) AND s.valid @> ${today}::date) AS "courseIds"
      FROM iam.person p WHERE id = ${personId} AND status = 'active'`);
  return person ? { signedIn: true, personId, ...person } : null;
}

/** Địa chỉ này có thuộc mạng của một cơ sở thư viện nào không. */
export async function isOnsite(tx: Tx, ip: string | null): Promise<boolean> {
  if (ip === null) return false;
  const [row] = await tx.query<{ onsite: boolean }>(sql`
    SELECT EXISTS (SELECT FROM iam.library WHERE ${ip}::inet <<= ANY (networks)) AS onsite`);
  return row?.onsite ?? false;
}
