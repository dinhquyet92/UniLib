import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { today } from '../access/public.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import type { Notifier } from '../notification/public/notify.js';
import { RESTRICTED } from './restrictions.js';
import { UNIT_REVIEW } from './templates.js';

export interface UnitRef {
  readonly code: string;
  readonly name: string;
}
export interface UnitReviewerView {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
  /** Còn là giảng viên hay cán bộ đang hoạt động. Không còn thì không duyệt được và không tính là người duyệt của khoa. */
  readonly active: boolean;
}
export interface ReviewingUnit extends UnitRef {
  readonly open: boolean;
  /** Bản nộp đang chờ khoa này duyệt. */
  readonly pending: number;
  readonly reviewers: UnitReviewerView[];
}
export interface UnitReviewerList {
  /** Có loại tài liệu nộp nào đang đòi khoa duyệt không. */
  readonly required: boolean;
  readonly units: ReviewingUnit[];
}
type Body = Record<string, unknown>;

/**
 * Người duyệt luận văn của từng khoa (docs/dac-ta/phap-ly-vn.md, mục 3.6). Không phải vai trò: iam.role_grant chỉ có phạm vi cơ sở
 * thư viện, không có phạm vi khoa. Quyền xem bản nộp xét ở Submissions, bằng repository.active_reviewers().
 */
export class UnitReviewers {
  constructor(
    private readonly db: Database,
    private readonly notifier: Notifier,
  ) {}

  list(): Promise<UnitReviewerList> {
    return this.db.transaction((tx) => this.read(tx));
  }

  add(body: Body, user: Principal): Promise<UnitReviewerList> {
    const me = actorOf(user);
    const code = typeof body.unitCode === 'string' ? body.unitCode : '';
    const person = typeof body.person === 'string' ? body.person.trim() : '';
    const errors: Record<string, string> = {};
    if (!code) errors.unitCode = 'Hãy chọn khoa';
    if (!person || person.length > 320) errors.person = 'Hãy nhập email trường hoặc mã cán bộ';
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      const [unit] = await tx.query(sql`SELECT 1 FROM iam.org_unit WHERE code = ${code} AND active`);
      if (!unit) throw invalid({ unitCode: 'Khoa này không có trong danh mục hoặc đã ngừng dùng' });
      const found = await tx.query<{ id: string }>(sql`
        SELECT p.id FROM iam.person p WHERE (p.email = ${person.toLowerCase()} OR p.external_id = ${person}) AND p.status = 'active'
           AND EXISTS (SELECT FROM iam.affiliation a WHERE (a.tenant_id, a.person_id) = (p.tenant_id, p.id)
                         AND a.kind IN ('lecturer','staff') AND a.valid @> ${today()}::date)`);
      if (found.length !== 1) throw invalid({ person: 'Không tìm thấy giảng viên hay cán bộ đang công tác có email hoặc mã này' });
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO repository.unit_reviewer (unit_code, reviewer_id, added_by) VALUES (${code}, ${found[0]!.id}, ${me})
        ON CONFLICT (tenant_id, unit_code, reviewer_id) DO NOTHING RETURNING id`);
      if (!row) throw invalid({ person: 'Người này đã là người duyệt của khoa' });
      await audit(tx, me, 'repository.unit_reviewer.add', `org_unit:${code}`, { personId: found[0]!.id });
      return this.read(tx);
    });
  }

  /** Không bỏ khi còn bản nộp chờ khoa mà không ai khác duyệt được, để bản nộp không kẹt. */
  remove(id: string, user: Principal): Promise<UnitReviewerList> {
    const me = actorOf(user);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ code: string; personId: string }>(sql`
        SELECT unit_code AS code, reviewer_id AS "personId" FROM repository.unit_reviewer WHERE id = ${id}`);
      if (!row) throw new NotFoundException();
      // Bản nộp lấy khoá chia sẻ trên cùng dòng lúc nộp, nên không có bản mới chen vào giữa.
      await tx.query(sql`SELECT 1 FROM iam.org_unit WHERE code = ${row.code} FOR UPDATE`);
      const [stuck] = await tx.query(sql`
        SELECT 1 FROM repository.submission s
         WHERE s.unit_code = ${row.code} AND s.state IN ('advisor_review','unit_review')
           AND NOT EXISTS (SELECT FROM repository.active_reviewers(s.tenant_id, s.unit_code) r
                            WHERE r <> s.submitter_id AND r <> ${row.personId}::uuid) LIMIT 1`);
      if (stuck) {
        throw new ConflictException({ code: 'state', message: 'Khoa còn bản nộp đang duyệt mà không có người duyệt nào khác. Hãy thêm người khác trước rồi mới bỏ người này.' });
      }
      await tx.query(sql`DELETE FROM repository.unit_reviewer WHERE id = ${id}`);
      await audit(tx, me, 'repository.unit_reviewer.remove', `org_unit:${row.code}`, { personId: row.personId });
      return this.read(tx);
    });
  }

  // ---------------------------------------------------------------- Submissions gọi, trong giao dịch của nó

  /** Khoa đang dùng và có người duyệt khác người nộp: chọn khoa khác các khoa này thì không nộp được. */
  available(tx: Tx, submitterId: string): Promise<UnitRef[]> {
    return tx.query<UnitRef & Record<string, unknown>>(sql`
      SELECT u.code, u.name->>'vi' AS name FROM iam.org_unit u
       WHERE u.active AND EXISTS (SELECT FROM repository.active_reviewers(u.tenant_id, u.code) r WHERE r <> ${submitterId}::uuid)
       ORDER BY u.position, u.code`);
  }

  /** Lúc nộp: khoá khoa để không ai bỏ người duyệt cuối cùng giữa chừng. Trả về lời báo lỗi, null là nộp được. */
  async problem(tx: Tx, code: string | null, submitterId: string): Promise<string | null> {
    if (!code) return 'Hãy chọn khoa. Loại tài liệu này phải được khoa duyệt.';
    const [unit] = await tx.query(sql`SELECT 1 FROM iam.org_unit WHERE code = ${code} AND active FOR SHARE`);
    if (!unit) return 'Khoa này không có trong danh mục. Hãy chọn lại khoa.';
    const [reviewer] = await tx.query(sql`
      SELECT 1 FROM iam.org_unit u, repository.active_reviewers(u.tenant_id, u.code) r WHERE u.code = ${code} AND r <> ${submitterId}::uuid LIMIT 1`);
    return reviewer ? null : 'Khoa này chưa có người duyệt nên chưa nộp được. Hãy báo thư viện.';
  }

  /** Khoa người này đang duyệt. */
  unitsOf(tx: Tx, personId: string): Promise<UnitRef[]> {
    return tx.query<UnitRef & Record<string, unknown>>(sql`
      SELECT u.code, u.name->>'vi' AS name FROM iam.org_unit u
       WHERE EXISTS (SELECT FROM repository.active_reviewers(u.tenant_id, u.code) r WHERE r = ${personId}::uuid) ORDER BY u.position, u.code`);
  }

  /** Báo người duyệt của khoa. Đề tài phải che nhan đề thì báo người phụ trách tài liệu hạn chế, vì chỉ họ mở được. */
  async announce(tx: Tx, submissionId: string): Promise<void> {
    const people = await tx.query<{ id: string }>(sql`
      SELECT p.id FROM repository.submission s JOIN iam.person p ON p.tenant_id = s.tenant_id AND p.id <> s.submitter_id AND p.status = 'active'
       WHERE s.id = ${submissionId}
         AND CASE WHEN repository.is_masked(s.tenant_id, s.instance_id)
                  THEN EXISTS (SELECT FROM iam.role_grant g WHERE (g.tenant_id, g.person_id) = (p.tenant_id, p.id)
                                 AND g.role = ${RESTRICTED} AND (g.expires_at IS NULL OR g.expires_at > now()))
                  ELSE p.id IN (SELECT repository.active_reviewers(s.tenant_id, s.unit_code)) END`);
    for (const { id: personId } of people) await this.notifier.send({ personId, template: UNIT_REVIEW, data: {}, ref: refOf(submissionId) });
  }

  settled(submissionId: string): Promise<void> {
    return this.notifier.cancel(refOf(submissionId));
  }

  private async read(tx: Tx): Promise<UnitReviewerList> {
    const [flag] = await tx.query<{ required: boolean }>(sql`SELECT EXISTS (SELECT FROM repository.submission_target WHERE unit_review AND open) AS required`);
    const units = await tx.query<ReviewingUnit & Record<string, unknown>>(sql`
      SELECT u.code, u.name->>'vi' AS name, u.active AS open,
             (SELECT count(*)::int FROM repository.submission s WHERE (s.tenant_id, s.unit_code) = (u.tenant_id, u.code) AND s.state = 'unit_review') AS pending,
             coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'name', p.full_name, 'email', p.email,
                                'active', r.reviewer_id IN (SELECT repository.active_reviewers(u.tenant_id, u.code))) ORDER BY p.full_name, r.id)
                         FROM repository.unit_reviewer r JOIN iam.person p ON (p.tenant_id, p.id) = (r.tenant_id, r.reviewer_id)
                        WHERE (r.tenant_id, r.unit_code) = (u.tenant_id, u.code)), '[]') AS reviewers
        FROM iam.org_unit u
       WHERE u.active OR EXISTS (SELECT FROM repository.unit_reviewer r WHERE (r.tenant_id, r.unit_code) = (u.tenant_id, u.code))
       ORDER BY u.active DESC, u.position, u.code`);
    return { required: flag!.required, units };
  }
}

/** Khác submissions/<mã>: bộ nhận sự kiện của module thông báo xoá mọi thư đang chờ có mã đó. */
const refOf = (submissionId: string) => `unit-reviews/${submissionId}`;
