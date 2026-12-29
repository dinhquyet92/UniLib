import { ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { Addresses } from '../../tenancy/addresses.js';
import { parsePolicy, type Policies, type PolicySettings, today } from '../access/public.js';
import { assertException } from '../access/public/exception.js';
import { grantReview } from '../access/public/review.js';
import { actorOf, audit, createThesisRecord, invalid, publishThesisRecord, renameThesisRecord } from '../catalog/public.js';
import type { OpenPeriods, PeriodView } from './open-period.js';
import { dateOf, holds, MASK, RESTRICTED, type Restrictions, type SubmissionRestriction } from './restrictions.js';
import { recordSimilarity, type SimilarityGate, similarityOf, type SimilarityView } from './similarity.js';
import { type FieldErrors, metadataOf, missing, parseMetadata, type SubmissionMetadata } from './submission-form.js';
import type { UnitRef, UnitReviewers } from './unit-review.js';
import { MAX_BYTES, PART_BYTES, type Uploads, type UploadView } from './uploads.js';

export type SubmissionState =
  | 'draft' | 'submitted' | 'advisor_review' | 'unit_review' | 'library_review' | 'changes_requested' | 'approved' | 'published' | 'rejected';
/** Ai đang xem: quyết định phần nào hiện ra và nút nào bấm được. */
export type Viewer = 'submitter' | 'advisor' | 'unit' | 'library';

const EDITABLE: readonly SubmissionState[] = ['draft', 'changes_requested'];
const DRAFT_TITLE = 'Luận văn đang soạn';
export const MANAGER = 'repository_manager';
/** Trạng thái thư viện nhập được kết quả kiểm trùng lặp: đang duyệt, chưa công bố. */
const CHECKABLE: readonly SubmissionState[] = ['advisor_review', 'unit_review', 'library_review', 'approved'];

export interface SubmissionFile {
  readonly objectId: string;
  readonly label: string;
  /** Mới nhất trước. */
  readonly versions: { readonly version: number; readonly pages: number | null; readonly size: number; readonly hasText: boolean | null; readonly createdAt: string }[];
}
export interface SubmissionEvent {
  readonly at: string;
  readonly by: string;
  readonly from: SubmissionState;
  readonly to: SubmissionState;
  readonly note: string | null;
}
export interface SubmissionView {
  readonly id: string;
  readonly version: number;
  readonly state: SubmissionState;
  readonly viewer: Viewer;
  readonly target: { readonly id: string | null; readonly label: string; readonly degree: string | null };
  readonly metadata: SubmissionMetadata;
  readonly submitter: { readonly name: string; readonly code: string | null };
  readonly advisor: { readonly name: string; readonly email: string | null } | null;
  readonly createdAt: string;
  readonly submittedAt: string | null;
  readonly publishedAt: string | null;
  readonly updatedAt: string;
  readonly licenceAgreedAt: string | null;
  readonly instanceId: string;
  readonly handle: string | null;
  readonly files: SubmissionFile[];
  readonly uploads: UploadView[];
  readonly events: SubmissionEvent[];
  /** Quyền đọc thủ thư đã đặt khi duyệt; chỉ thủ thư thấy. */
  readonly access: { readonly settings: PolicySettings | null } | null;
  /** Đề nghị hay hạn chế công bố mới nhất (docs/dac-ta/phap-ly-vn.md, mục 3.6). */
  readonly restriction: SubmissionRestriction | null;
  /** Thời gian công khai toàn văn. null: trường chưa bật, hoặc GVHD đang xem. */
  readonly period: PeriodView | null;
  /** Khoa phải duyệt, chốt lúc nộp. null: chưa nộp hoặc loại này không qua khoa. reviewers: tên người duyệt, chỉ thư viện thấy. */
  readonly unit: (UnitRef & { readonly reviewers: string[] | null }) | null;
  /** Khoa chọn được khi soạn. null: loại này không qua khoa, hoặc người xem không phải người nộp. */
  readonly units: UnitRef[] | null;
  /** Kết quả kiểm trùng lặp, mới nhất trước. null: người xem không phải thư viện hay khoa. */
  readonly similarity: SimilarityView[] | null;
  readonly can: {
    readonly decideUnit: boolean; readonly recordSimilarity: boolean;
    readonly edit: boolean; readonly submit: boolean; readonly advise: boolean; readonly decide: boolean; readonly publish: boolean;
    readonly proposeRestriction: boolean; readonly cancelRestriction: boolean; readonly confirmRestriction: boolean;
  };
  readonly limits: { readonly maxBytes: number; readonly partBytes: number; readonly today: string };
}
export interface UnitQueue {
  readonly units: UnitRef[];
  /** Đang chờ khoa duyệt, cũ trước. */
  readonly waiting: SubmissionSummary[];
  /** Đã qua bước duyệt của khoa, mới đổi trước. */
  readonly handled: SubmissionSummary[];
}
export interface SubmissionSummary {
  readonly id: string;
  /** "Đề tài hạn chế" khi restricted và người xem không có vai trò repository_restricted. */
  readonly title: string;
  readonly restricted: boolean;
  readonly state: SubmissionState;
  readonly target: string;
  readonly submitter: string;
  readonly updatedAt: string;
  readonly submittedAt: string | null;
}

interface Row {
  readonly id: string;
  readonly version: number;
  readonly state: SubmissionState;
  readonly submitterId: string;
  readonly advisorId: string | null;
  readonly instanceId: string;
  readonly collectionId: string;
  readonly metadata: unknown;
  readonly access: { settings: PolicySettings | null } | null;
  readonly submittedAt: string | null;
  readonly targetId: string | null;
  readonly unitCode: string | null;
}

/**
 * Nộp và duyệt luận văn (docs/13). Tệp đi qua Uploads như tệp của thủ thư, gắn vào biểu ghi 'staff' của bản nộp,
 * không có chính sách đọc nên không ai đọc được cho tới khi công bố.
 */
export class Submissions {
  constructor(
    private readonly db: Database,
    private readonly policies: Policies,
    private readonly uploads: Uploads,
    private readonly addresses: Addresses,
    private readonly restrictions: Restrictions,
    private readonly periods: OpenPeriods,
    private readonly reviewers: UnitReviewers,
    private readonly similarity: SimilarityGate,
  ) {}

  targets() {
    return this.db.transaction((tx) => tx.query(sql`
      SELECT id, degree, coalesce(label->>'vi', label->>'en') AS label FROM repository.submission_target
       WHERE open ORDER BY degree, label->>'vi'`));
  }

  /** Bản nộp của tôi, và bản nộp ghi tôi là GVHD (từ lúc được nộp lần đầu). */
  mine(user: Principal): Promise<{ submissions: SubmissionSummary[]; reviewing: SubmissionSummary[] }> {
    const me = actorOf(user);
    return this.db.transaction(async (tx) => ({
      submissions: await summaries(tx, { submitter: me }),
      reviewing: await summaries(tx, { advisor: me }),
    }));
  }

  /** Hàng chờ của thư viện. Bản nháp chưa từng nộp thì thư viện không thấy. */
  queue(state: SubmissionState | null, user: Principal): Promise<SubmissionSummary[]> {
    return this.db.transaction((tx) => summaries(tx, { state, oldestFirst: true, mask: !holds(user, RESTRICTED) }));
  }

  /** Loại nhận nộp và việc có phải hỏi bí mật nhà nước trước khi soạn không. */
  async start() {
    return { askStateSecret: await this.restrictions.enabled() };
  }

  /**
   * stateSecret: "Đề tài có thuộc phạm vi bí mật nhà nước không?", hỏi trước khi nhập nhan đề. Trả lời có thì không tạo gì,
   * không ghi gì, kể cả nhật ký. Trường đã bật tính năng thì bắt buộc trả lời.
   */
  async create(body: { targetId?: unknown; stateSecret?: unknown }, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    if (body.stateSecret === true) {
      throw new ConflictException({ code: 'state_secret', message: 'Không nộp đề tài thuộc phạm vi bí mật nhà nước qua hệ thống này. Hãy nộp trực tiếp theo hướng dẫn của trường.' });
    }
    if (body.stateSecret !== false && (await this.restrictions.enabled())) {
      throw invalid({ stateSecret: 'Hãy trả lời câu hỏi về bí mật nhà nước trước' });
    }
    if (typeof body.targetId !== 'string' || !UUID.test(body.targetId)) throw invalid({ targetId: 'Hãy chọn loại tài liệu nộp' });
    return this.db.transaction(async (tx) => {
      const [target] = await tx.query<{ collectionId: string }>(sql`
        SELECT collection_id AS "collectionId" FROM repository.submission_target WHERE id = ${body.targetId as string} AND open`);
      if (!target) throw invalid({ targetId: 'Loại này hiện không nhận nộp' });
      const [unit] = await tx.query<{ orgUnit: string | null }>(sql`
        SELECT org_unit AS "orgUnit" FROM iam.affiliation
         WHERE person_id = ${me} AND kind IN ('postgraduate','undergraduate') AND valid @> ${today()}::date
         ORDER BY kind = 'postgraduate' DESC, lower(valid) DESC LIMIT 1`);
      const instanceId = await createThesisRecord(tx, DRAFT_TITLE);
      const metadata: SubmissionMetadata = { ...metadataOf({}), orgUnit: unit?.orgUnit ?? null };
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO repository.submission (submitter_id, instance_id, collection_id, target_id, metadata)
        VALUES (${me}, ${instanceId}, ${target.collectionId}, ${body.targetId as string}, ${JSON.stringify(metadata)})
        RETURNING id`);
      return this.view(tx, row?.id as string, 'submitter');
    });
  }

  get(id: string, user: Principal): Promise<SubmissionView> {
    return this.db.transaction(async (tx) => this.view(tx, id, await this.viewerOf(tx, id, user)));
  }

  getForLibrary(id: string, user: Principal): Promise<SubmissionView> {
    return this.db.transaction(async (tx) => {
      await this.libraryRow(tx, id, false, user);
      return this.view(tx, id, 'library', holds(user, RESTRICTED));
    });
  }

  /** Người nộp lưu bản nháp. Chưa đủ mục vẫn lưu được; GVHD phải là giảng viên đang hoạt động. */
  save(id: string, body: { metadata?: unknown; advisorEmail?: unknown; version?: unknown }, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    const parsed = parseMetadata(body.metadata);
    if ('errors' in parsed) throw invalid(parsed.errors);
    return this.db.transaction(async (tx) => {
      const row = await this.own(tx, id, me);
      await this.expect(tx, row, body.version, 'submitter');
      if (!EDITABLE.includes(row.state)) throw busy();
      const advisorId = await advisorOf(tx, body.advisorEmail, me);
      await tx.query(sql`
        UPDATE repository.submission
           SET metadata = ${JSON.stringify(parsed.metadata)}, advisor_id = ${advisorId}, version = version + 1, updated_at = now()
         WHERE id = ${id}`);
      await renameThesisRecord(tx, row.instanceId, parsed.metadata.title || DRAFT_TITLE);
      return this.view(tx, id, 'submitter');
    });
  }

  /** Mở lượt tải: tài liệu mới (label), hoặc phiên bản mới của tệp đã có (objectId). */
  async upload(id: string, body: { fileName?: unknown; size?: unknown; label?: unknown; objectId?: unknown }, user: Principal): Promise<UploadView> {
    const me = actorOf(user);
    const row = await this.db.transaction(async (tx) => {
      const found = await this.own(tx, id, me);
      if (!EDITABLE.includes(found.state)) throw busy();
      return found;
    });
    if (body.objectId !== undefined) {
      if (typeof body.objectId !== 'string' || !UUID.test(body.objectId)) throw new NotFoundException();
      const [object] = await this.db.transaction((tx) => tx.query(sql`
        SELECT 1 FROM repository.digital_object WHERE id = ${body.objectId as string} AND instance_id = ${row.instanceId}`));
      if (!object) throw new NotFoundException();
      return this.uploads.begin({ objectId: body.objectId }, { fileName: body.fileName, size: body.size }, me);
    }
    // Chưa ai đọc được cho tới khi công bố: quyền đọc do thủ thư đặt lúc duyệt.
    return this.uploads.begin({ instanceId: row.instanceId }, { fileName: body.fileName, size: body.size, label: body.label ?? 'Toàn văn', policy: { level: 'closed' } }, me);
  }

  /** Mã người gửi, sau khi chắc lượt tải thuộc bản nộp của người đó và bản nộp còn sửa được. */
  async uploader(uploadId: string, user: Principal, write: boolean): Promise<string> {
    const me = actorOf(user);
    const [found] = await this.db.transaction((tx) => tx.query<{ state: SubmissionState }>(sql`
      SELECT s.state FROM repository.upload u
        JOIN repository.submission s ON (s.tenant_id, s.instance_id) = (u.tenant_id, u.instance_id)
       WHERE u.id = ${uploadId} AND u.created_by = ${me} AND s.submitter_id = ${me}`));
    if (!found) throw new NotFoundException();
    if (write && !EDITABLE.includes(found.state)) throw busy();
    return me;
  }

  /** Nộp, hoặc nộp lại sau khi sửa. Sang thẳng GVHD vì tệp đã quét xong trước khi nộp. */
  submit(id: string, body: { agree?: unknown; version?: unknown }, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    return this.db.transaction(async (tx) => {
      const row = await this.own(tx, id, me);
      await this.expect(tx, row, body.version, 'submitter');
      if (!EDITABLE.includes(row.state)) throw busy();
      const metadata = metadataOf(row.metadata);
      const errors: FieldErrors = missing(metadata);
      if (!row.advisorId) errors.advisorEmail = 'Hãy nhập email trường của giảng viên hướng dẫn';
      else if (!(await isLecturer(tx, row.advisorId))) errors.advisorEmail = 'Người này không còn là giảng viên đang hoạt động của trường';
      const files = await this.filesProblem(tx, row.instanceId);
      if (files) errors.files = files;
      const unitCode = (await this.needsUnit(tx, row.targetId)) ? metadata.orgUnit : undefined;
      const unit = unitCode === undefined ? null : await this.reviewers.problem(tx, unitCode, me);
      if (unit) errors.orgUnit = unit;
      if (body.agree !== true) errors.agree = 'Hãy đọc và đồng ý thoả thuận bản quyền';
      if (Object.keys(errors).length) throw invalid(errors);
      await tx.query(sql`UPDATE repository.submission SET unit_code = ${unitCode ?? null} WHERE id = ${id}`);
      await this.move(tx, row, 'advisor_review', me, null, { agree: true });
      return this.view(tx, id, 'submitter');
    });
  }

  advise(id: string, body: { decision?: unknown; note?: unknown; version?: unknown }, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    const decision = body.decision;
    if (decision !== 'approve' && decision !== 'changes') throw invalid({ decision: 'Hãy chọn đồng ý hoặc trả lại' });
    const note = noteOf(body.note, decision === 'changes');
    return this.db.transaction(async (tx) => {
      const row = await this.row(tx, id, true);
      if (!row || row.advisorId !== me || row.submittedAt === null) throw new NotFoundException();
      await this.expect(tx, row, body.version, 'advisor');
      if (row.state !== 'advisor_review') throw busy('Bản nộp này không còn chờ bạn duyệt');
      await this.move(tx, row, decision === 'changes' ? 'changes_requested' : row.unitCode ? 'unit_review' : 'library_review', me, note);
      return this.view(tx, id, 'advisor');
    });
  }

  /** Người nộp đề nghị hạn chế công bố. Làm được cả khi đang duyệt hay đã công bố, trừ bản đã bị từ chối. */
  proposeRestriction(id: string, body: Record<string, unknown>, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    return this.db.transaction(async (tx) => {
      const row = await this.own(tx, id, me);
      await this.restrictions.assertEnabled();
      if (row.state === 'rejected') throw busy('Bản nộp đã bị từ chối');
      await this.restrictions.propose(tx, row.instanceId, me, body);
      return this.view(tx, id, 'submitter');
    });
  }

  cancelRestriction(id: string, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    return this.db.transaction(async (tx) => {
      const row = await this.own(tx, id, me);
      await this.restrictions.cancel(tx, row.instanceId, me);
      return this.view(tx, id, 'submitter');
    });
  }

  confirmRestriction(id: string, body: Record<string, unknown>, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    return this.db.transaction(async (tx) => {
      const row = await this.row(tx, id, true);
      if (!row || row.advisorId !== me || row.submittedAt === null) throw new NotFoundException();
      await this.restrictions.confirm(tx, row.instanceId, me, body);
      return this.view(tx, id, 'advisor');
    });
  }

  /** Ngày thông báo tuyển sinh của khoá, để biết quy tắc công khai toàn văn nào áp dụng. Trống: chưa biết. */
  setAdmissionNotice(id: string, body: { admissionNoticeOn?: unknown; version?: unknown }, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    const raw = body.admissionNoticeOn;
    const day = raw === null || raw === '' ? null : dateOf(raw);
    if (day === null && raw !== null && raw !== '') throw invalid({ admissionNoticeOn: 'Hãy chọn ngày thông báo tuyển sinh' });
    return this.db.transaction(async (tx) => {
      const row = await this.libraryRow(tx, id, true, user);
      await this.restrictions.assertEnabled();
      await this.expect(tx, row, body.version, 'library', user);
      await tx.query(sql`UPDATE repository.submission SET admission_notice_on = ${day}, version = version + 1, updated_at = now() WHERE id = ${id}`);
      await audit(tx, me, 'repository.submission.admission_notice', id, { admissionNoticeOn: day });
      return this.view(tx, id, 'library', holds(user, RESTRICTED));
    });
  }

  /** Thủ thư sửa siêu dữ liệu trước khi duyệt. */
  correct(id: string, body: { metadata?: unknown; version?: unknown }, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    const parsed = parseMetadata(body.metadata);
    if ('errors' in parsed) throw invalid(parsed.errors);
    const errors = missing(parsed.metadata);
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      const row = await this.libraryRow(tx, id, true, user);
      await this.expect(tx, row, body.version, 'library', user);
      if (row.state !== 'library_review') throw busy('Chỉ sửa được khi bản nộp đang chờ thư viện duyệt');
      await tx.query(sql`
        UPDATE repository.submission SET metadata = ${JSON.stringify(parsed.metadata)}, version = version + 1, updated_at = now()
         WHERE id = ${id}`);
      await renameThesisRecord(tx, row.instanceId, parsed.metadata.title);
      await audit(tx, me, 'repository.submission.correct', id, {});
      return this.view(tx, id, 'library', holds(user, RESTRICTED));
    });
  }

  decide(id: string, body: { decision?: unknown; note?: unknown; access?: unknown; version?: unknown }, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    const decision = body.decision;
    if (decision !== 'approve' && decision !== 'changes' && decision !== 'reject') throw invalid({ decision: 'Hãy chọn duyệt, trả lại hoặc từ chối' });
    const note = noteOf(body.note, decision !== 'approve');
    let access: { settings: PolicySettings | null } | null = null;
    if (decision === 'approve') {
      const parsed = parsePolicy(body.access, today());
      if ('errors' in parsed) throw invalid(Object.fromEntries(Object.entries(parsed.errors).map(([key, value]) => [`access.${key}`, value as string])));
      access = { settings: parsed.settings };
    }
    return this.db.transaction(async (tx) => {
      const row = await this.libraryRow(tx, id, true, user);
      await this.expect(tx, row, body.version, 'library', user);
      if (row.state !== 'library_review') throw busy('Bản nộp này không còn chờ thư viện duyệt');
      if (decision === 'approve') {
        const errors = missing(metadataOf(row.metadata));
        if (Object.keys(errors).length) throw invalid(errors);
        // Báo ngay lúc duyệt, thay vì để tới lúc công bố mới bị từ chối.
        if (access?.settings && !(await this.restrictions.active(tx, row.instanceId))) {
          for (const objectId of (await this.policies.views(row.instanceId)).keys()) await assertException(tx, objectId, access.settings);
        }
        await this.move(tx, row, 'approved', me, note, { access });
        // Hệ thống đào tạo xét điều kiện tốt nghiệp (docs/04 mục 4.6). Không có nhan đề hay nội dung.
        await tx.query(sql`
          INSERT INTO platform.outbox (type, subject, data)
          SELECT 'vn.edu.unilib.submission.approved.v1', 'submissions/' || ${id},
                 jsonb_build_object('submissionId', ${id}::text, 'personCode', p.external_id, 'approvedAt', now())
            FROM iam.person p WHERE p.id = ${row.submitterId}`);
      } else {
        await this.move(tx, row, decision === 'reject' ? 'rejected' : 'changes_requested', me, note);
      }
      return this.view(tx, id, 'library', holds(user, RESTRICTED));
    });
  }

  /**
   * Thủ thư đọc thử toàn văn trước khi duyệt hay công bố. Endpoint đã đòi vai trò ở ứng dụng quản trị; trình đọc nằm
   * ở cổng bạn đọc nên trả về địa chỉ đăng nhập cổng rồi mở thẳng tài liệu.
   */
  preview(id: string, user: Principal): Promise<{ urls: Record<string, string> }> {
    return this.opened(actorOf(user), async (tx) => {
      const row = await this.libraryRow(tx, id, false, user);
      // Tài liệu hạn chế: chỉ người có repository_restricted. Tài liệu thường: chỉ thủ thư kho số.
      const role = (await this.restrictions.active(tx, row.instanceId)) ? RESTRICTED : MANAGER;
      if (!holds(user, role)) throw noPreview();
      if (row.state !== 'library_review' && row.state !== 'approved') throw busy('Chỉ đọc thử khi bản nộp đang chờ thư viện');
      return row;
    });
  }

  /** Công khai biểu ghi, cấp handle, áp quyền đọc đã đặt khi duyệt cho mọi tệp. */
  publish(id: string, body: { version?: unknown }, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    return this.db.transaction(async (tx) => {
      const row = await this.libraryRow(tx, id, true, user);
      await this.expect(tx, row, body.version, 'library', user);
      if (row.state !== 'approved') throw busy('Chỉ công bố được bản nộp đã duyệt');
      const kind = await this.restrictions.active(tx, row.instanceId);
      if (kind === 'hidden') throw busy('Biểu ghi đang bị ẩn nên không công bố được');
      // Hạn chế toàn văn: công bố thông tin mô tả, còn tệp thì đóng dù lúc duyệt đặt quyền nào.
      const approved = row.access?.settings ?? null;
      const settings = approved && kind ? { ...approved, level: 'closed' as const } : approved;
      const views = await this.policies.views(row.instanceId);
      for (const [objectId, view] of views) {
        await tx.query(sql`SELECT 1 FROM repository.digital_object WHERE id = ${objectId} FOR UPDATE`);
        if (settings) await this.policies.update(objectId, view.version, settings);
        else if (view.version > 0) await this.policies.close(objectId);
      }
      const metadata = metadataOf(row.metadata);
      const [people] = await tx.query<{ author: string; advisor: string | null }>(sql`
        SELECT s.full_name AS author, a.full_name AS advisor FROM iam.person s
          LEFT JOIN iam.person a ON a.id = ${row.advisorId}::uuid WHERE s.id = ${row.submitterId}`);
      await publishThesisRecord(tx, row.instanceId, {
        title: metadata.title, subtitle: metadata.subtitle, language: metadata.language, year: metadata.year as number,
        abstract: metadata.abstract, author: people?.author ?? '', advisor: people?.advisor ?? null, keywords: metadata.keywords,
      }, row.collectionId, me);
      await this.move(tx, row, 'published', me, null);
      return this.view(tx, id, 'library', holds(user, RESTRICTED));
    });
  }

  /** Kết quả kiểm trùng lặp thủ thư nhập tay. Không đổi trạng thái: tỷ lệ chỉ để người xem xét. */
  recordSimilarity(id: string, body: Record<string, unknown>, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    return this.db.transaction(async (tx) => {
      const row = await this.libraryRow(tx, id, true, user);
      if (!CHECKABLE.includes(row.state)) throw busy('Chỉ nhập kết quả khi bản nộp đang được duyệt');
      await this.similarity.submit(tx, row);
      await recordSimilarity(tx, this.similarity.key, id, body, me);
      return this.view(tx, id, 'library', holds(user, RESTRICTED));
    });
  }

  // ---------------------------------------------------------------- duyệt theo khoa

  async reviewedUnits(user: Principal): Promise<UnitRef[]> {
    const me = actorOf(user);
    return user.app === 'admin' ? this.db.transaction((tx) => this.reviewers.unitsOf(tx, me)) : [];
  }

  async unitQueue(user: Principal): Promise<UnitQueue> {
    const me = actorOf(user);
    if (user.app !== 'admin') return { units: [], waiting: [], handled: [] };
    return this.db.transaction(async (tx) => {
      const units = await this.reviewers.unitsOf(tx, me);
      const all = await unitSummaries(tx, units.map(({ code }) => code), me, holds(user, RESTRICTED));
      return { units, waiting: all.filter((s) => s.state === 'unit_review'), handled: all.filter((s) => s.state !== 'unit_review') };
    });
  }

  getForUnit(id: string, user: Principal): Promise<SubmissionView> {
    return this.db.transaction(async (tx) => {
      await this.unitRow(tx, id, false, user);
      return this.view(tx, id, 'unit', holds(user, RESTRICTED));
    });
  }

  /** Đồng ý thì sang thư viện, còn lại trả về người nộp. Từ chối hẳn là việc của thư viện. */
  decideForUnit(id: string, body: { decision?: unknown; note?: unknown; version?: unknown }, user: Principal): Promise<SubmissionView> {
    const me = actorOf(user);
    const { decision } = body;
    if (decision !== 'approve' && decision !== 'changes') throw invalid({ decision: 'Hãy chọn đồng ý hoặc trả lại' });
    const note = noteOf(body.note, decision === 'changes');
    return this.db.transaction(async (tx) => {
      const row = await this.unitRow(tx, id, true, user);
      await this.expect(tx, row, body.version, 'unit', user);
      if (row.state !== 'unit_review') throw busy('Bản nộp này không còn chờ khoa duyệt');
      await this.move(tx, row, decision === 'approve' ? 'library_review' : 'changes_requested', me, note);
      return this.view(tx, id, 'unit', holds(user, RESTRICTED));
    });
  }

  previewForUnit(id: string, user: Principal): Promise<{ urls: Record<string, string> }> {
    const me = actorOf(user);
    return this.opened(me, async (tx) => {
      const row = await this.unitRow(tx, id, false, user);
      if ((await this.restrictions.active(tx, row.instanceId)) && !holds(user, RESTRICTED)) throw noPreview();
      if (row.state !== 'unit_review') throw busy('Chỉ đọc thử khi bản nộp đang chờ khoa duyệt');
      return row;
    });
  }

  // ---------------------------------------------------------------- phần trong

  /** Cấp phép đọc thử rồi trả về địa chỉ mở từng tệp ở cổng bạn đọc. check: tìm bản nộp và kiểm quyền. */
  private async opened(me: string, check: (tx: Tx) => Promise<Row>): Promise<{ urls: Record<string, string> }> {
    const web = await this.addresses.of('web');
    if (!web) throw new ServiceUnavailableException('Trường chưa có tên miền cổng bạn đọc');
    return this.db.transaction(async (tx) => {
      const row = await check(tx);
      await grantReview(tx, me, row.instanceId);
      await audit(tx, me, 'repository.submission.preview', row.id, {});
      const objects = await tx.query<{ id: string }>(sql`SELECT id FROM repository.digital_object WHERE instance_id = ${row.instanceId}`);
      return { urls: Object.fromEntries(objects.map((o) => [o.id, `${web}/api/auth/login?ve=${encodeURIComponent(`/vi/doc/${o.id}`)}`])) };
    });
  }

  private async needsUnit(tx: Tx, targetId: string | null): Promise<boolean> {
    const [target] = await tx.query<{ needed: boolean }>(sql`SELECT unit_review AS needed FROM repository.submission_target WHERE id = ${targetId}::uuid`);
    return target?.needed ?? false;
  }

  /**
   * Chỉ người duyệt của đúng khoa, trong ứng dụng quản trị, và không phải bản của chính mình; người khác nhận 404 như không có.
   * Đề tài phải che nhan đề thì chỉ người giữ repository_restricted mở được, và họ duyệt thay khoa để bản nộp không kẹt.
   */
  private async unitRow(tx: Tx, id: string, lock: boolean, user: Principal): Promise<Row> {
    const me = actorOf(user);
    const row = user.app === 'admin' ? await this.row(tx, id, lock) : null;
    if (!row || row.submittedAt === null || row.unitCode === null || row.submitterId === me) throw new NotFoundException();
    const masked = await this.restrictions.masked(tx, row.instanceId);
    const mine = (await this.reviewers.unitsOf(tx, me)).some(({ code }) => code === row.unitCode);
    if (!mine && !(masked && holds(user, RESTRICTED))) throw new NotFoundException();
    const [reached] = await tx.query(sql`
      SELECT 1 FROM repository.submission_event WHERE submission_id = ${id} AND to_state = 'unit_review' LIMIT 1`);
    if (!reached) throw new NotFoundException();
    await this.restrictions.assertVisible(tx, row.instanceId, user);
    return row;
  }

  /** agree: người nộp vừa đồng ý thoả thuận. access: quyền đọc thủ thư đặt khi duyệt. */
  private async move(
    tx: Tx, row: Row, to: SubmissionState, actor: string, note: string | null,
    { agree = false, access }: { agree?: boolean; access?: { settings: PolicySettings | null } | null } = {},
  ): Promise<void> {
    await tx.query(sql`
      UPDATE repository.submission
         SET state = ${to}, version = version + 1, updated_at = now(),
             licence_agreed_at = CASE WHEN ${agree}::boolean THEN now() ELSE licence_agreed_at END,
             submitted_at = CASE WHEN ${agree}::boolean THEN coalesce(submitted_at, now()) ELSE submitted_at END,
             access = CASE WHEN ${access !== undefined}::boolean THEN ${access === undefined ? null : JSON.stringify(access)}::jsonb ELSE access END,
             published_at = CASE WHEN ${to} = 'published' THEN now() ELSE published_at END
       WHERE id = ${row.id}`);
    await tx.query(sql`
      INSERT INTO repository.submission_event (submission_id, actor_id, from_state, to_state, note)
      VALUES (${row.id}, ${actor}, ${row.state}, ${to}, ${note})`);
    // Thông báo cho người nộp và GVHD. Sự kiện ra ngoài trường được nên không kèm nhan đề hay ghi chú duyệt.
    await tx.query(sql`
      INSERT INTO platform.outbox (type, subject, data)
      SELECT 'vn.edu.unilib.submission.state_changed.v1', 'submissions/' || s.id,
             jsonb_build_object('submissionId', s.id, 'personCode', p.external_id, 'advisorCode', a.external_id, 'state', s.state)
        FROM repository.submission s
        JOIN iam.person p ON (p.tenant_id, p.id) = (s.tenant_id, s.submitter_id)
        LEFT JOIN iam.person a ON (a.tenant_id, a.id) = (s.tenant_id, s.advisor_id)
       WHERE s.id = ${row.id}`);
    if (row.state === 'unit_review') await this.reviewers.settled(row.id);
    if (to === 'unit_review') await this.reviewers.announce(tx, row.id);
  }

  /** Lệch phiên bản: báo kèm bản hiện tại để màn hình hiện lại, không ghi gì. */
  private async expect(tx: Tx, row: Row, version: unknown, viewer: Viewer, user?: Principal): Promise<void> {
    if (!Number.isInteger(version)) throw invalid({ version: 'Thiếu số phiên bản' });
    if (row.version !== version) {
      throw new ConflictException({ code: 'conflict', message: 'Bản nộp vừa được người khác thay đổi. Chưa lưu gì của bạn.', current: await this.view(tx, row.id, viewer, !!user && holds(user, RESTRICTED)) });
    }
  }

  private async row(tx: Tx, id: string, lock: boolean): Promise<Row | null> {
    if (!UUID.test(id)) return null;
    if (lock) await tx.query(sql`SELECT 1 FROM repository.submission WHERE id = ${id} FOR UPDATE`);
    const [row] = await tx.query<Row>(sql`
      SELECT id, version, state, submitter_id AS "submitterId", advisor_id AS "advisorId", instance_id AS "instanceId",
             collection_id AS "collectionId", metadata, access, submitted_at AS "submittedAt", target_id AS "targetId", unit_code AS "unitCode"
        FROM repository.submission WHERE id = ${id}`);
    return row ?? null;
  }

  private async own(tx: Tx, id: string, me: string): Promise<Row> {
    const row = await this.row(tx, id, true);
    if (!row || row.submitterId !== me) throw new NotFoundException();
    return row;
  }

  /** Đề tài hạn chế thì người không có vai trò repository_restricted không xem, không xử lý được. */
  private async libraryRow(tx: Tx, id: string, lock: boolean, user: Principal): Promise<Row> {
    const row = await this.row(tx, id, lock);
    if (!row || row.submittedAt === null) throw new NotFoundException();
    await this.restrictions.assertVisible(tx, row.instanceId, user);
    return row;
  }

  private async viewerOf(tx: Tx, id: string, user: Principal): Promise<Viewer> {
    const me = actorOf(user);
    const row = await this.row(tx, id, false);
    if (row?.submitterId === me) return 'submitter';
    if (row && row.advisorId === me && row.submittedAt !== null) return 'advisor';
    throw new NotFoundException();
  }

  /** null: đủ tệp để nộp. */
  private async filesProblem(tx: Tx, instanceId: string): Promise<string | null> {
    const [row] = await tx.query<{ ready: number; pending: number; failed: number }>(sql`
      SELECT (SELECT count(*)::int FROM repository.digital_object o WHERE o.instance_id = ${instanceId}
                 AND EXISTS (SELECT FROM repository.file f WHERE (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id)
                              AND f.role = 'reading' AND f.scan_status = 'clean')) AS ready,
             (SELECT count(*)::int FROM repository.upload WHERE instance_id = ${instanceId}
                 AND state IN ('receiving','queued','scanning','storing')) AS pending,
             (SELECT count(*)::int FROM repository.upload WHERE instance_id = ${instanceId}
                 AND state IN ('rejected','infected','failed')) AS failed`);
    if (row?.pending) return 'Hãy chờ tệp quét xong rồi nộp';
    if (row?.failed) return 'Có tệp bị từ chối. Hãy cất lời báo đi, tải lại tệp đúng rồi nộp';
    if (!row?.ready) return 'Hãy tải lên toàn văn dạng PDF';
    return null;
  }

  /** cleared: thủ thư đang xem có vai trò repository_restricted. */
  private async view(tx: Tx, id: string, viewer: Viewer, cleared = false): Promise<SubmissionView> {
    const [row] = await tx.query<Record<string, unknown>>(sql`
      SELECT s.id, s.version, s.state, s.metadata, s.instance_id AS "instanceId", s.access, s.submitter_id AS "submitterId",
             s.created_at AS "createdAt", s.submitted_at AS "submittedAt", s.published_at AS "publishedAt",
             s.updated_at AS "updatedAt", s.licence_agreed_at AS "licenceAgreedAt",
             t.id AS "targetId", coalesce(t.label->>'vi', c.name->>'vi', 'Luận văn') AS "targetLabel", t.degree, coalesce(t.unit_review, false) AS "unitReview",
             s.unit_code AS "unitCode", u.name->>'vi' AS "unitName",
             p.full_name AS "submitterName", p.external_id AS "submitterCode",
             a.full_name AS "advisorName", a.email AS "advisorEmail",
             (SELECT value FROM catalog.identifier d WHERE (d.tenant_id, d.instance_id) = (s.tenant_id, s.instance_id) AND d.scheme = 'handle') AS handle
        FROM repository.submission s
        JOIN iam.person p ON (p.tenant_id, p.id) = (s.tenant_id, s.submitter_id)
        LEFT JOIN iam.person a ON (a.tenant_id, a.id) = (s.tenant_id, s.advisor_id)
        LEFT JOIN repository.submission_target t ON (t.tenant_id, t.id) = (s.tenant_id, s.target_id)
        LEFT JOIN iam.org_unit u ON (u.tenant_id, u.code) = (s.tenant_id, s.unit_code)
        LEFT JOIN catalog.collection c ON (c.tenant_id, c.id) = (s.tenant_id, s.collection_id)
       WHERE s.id = ${id}`);
    if (!row) throw new NotFoundException();
    const state = row.state as SubmissionState;
    const instanceId = row.instanceId as string;
    const files = await tx.query<SubmissionFile & Record<string, unknown>>(sql`
      SELECT o.id AS "objectId", o.label, coalesce((
               SELECT jsonb_agg(jsonb_build_object('version', f.version, 'pages', f.page_count, 'size', f.byte_size,
                        'hasText', f.has_text, 'createdAt', f.created_at) ORDER BY f.version DESC)
                 FROM repository.file f
                WHERE (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id) AND f.role = 'reading' AND f.scan_status = 'clean'), '[]') AS versions
        FROM repository.digital_object o WHERE o.instance_id = ${instanceId} ORDER BY o.created_at, o.id`);
    const events = await tx.query<SubmissionEvent & Record<string, unknown>>(sql`
      SELECT e.at, p.full_name AS by, e.from_state AS "from", e.to_state AS "to", e.note
        FROM repository.submission_event e JOIN iam.person p ON (p.tenant_id, p.id) = (e.tenant_id, e.actor_id)
       WHERE e.submission_id = ${id} ORDER BY e.at DESC, e.id DESC`);
    const editable = viewer === 'submitter' && EDITABLE.includes(state);
    const restriction = await this.restrictions.latest(tx, instanceId, viewer === 'submitter' || viewer === 'advisor' || cleared);
    const pending = restriction?.state === 'proposed' || restriction?.state === 'confirmed';
    const enabled = await this.restrictions.enabled();
    const unitCode = row.unitCode as string | null;
    const reviewers = unitCode && viewer === 'library' ? await tx.query<{ name: string }>(sql`
      SELECT p.full_name AS name FROM iam.person p JOIN repository.submission s ON s.id = ${id} AND s.submitter_id <> p.id
       WHERE p.id IN (SELECT repository.active_reviewers(s.tenant_id, s.unit_code)) ORDER BY 1`) : null;
    const staff = viewer === 'library' || viewer === 'unit';
    return {
      id, version: row.version as number, state, viewer,
      target: { id: row.targetId as string | null, label: row.targetLabel as string, degree: row.degree as string | null },
      metadata: metadataOf(row.metadata),
      submitter: { name: row.submitterName as string, code: viewer === 'submitter' ? null : (row.submitterCode as string | null) },
      advisor: row.advisorName ? { name: row.advisorName as string, email: row.advisorEmail as string | null } : null,
      createdAt: row.createdAt as string, submittedAt: row.submittedAt as string | null, publishedAt: row.publishedAt as string | null,
      updatedAt: row.updatedAt as string, licenceAgreedAt: row.licenceAgreedAt as string | null,
      instanceId, handle: row.handle as string | null,
      files: files.map((file) => ({ ...file, versions: file.versions.map((v) => ({ ...v, size: Number(v.size) })) })),
      uploads: viewer === 'submitter' ? await this.uploads.open(instanceId, row.submitterId as string) : [],
      events,
      access: viewer === 'library' ? (row.access as { settings: PolicySettings | null } | null) : null,
      restriction,
      period: viewer === 'advisor' || viewer === 'unit' ? null : await this.periods.view(tx, id),
      unit: unitCode ? { code: unitCode, name: row.unitName as string, reviewers: reviewers?.map(({ name }) => name) ?? null } : null,
      units: editable && row.unitReview ? await this.reviewers.available(tx, row.submitterId as string) : null,
      similarity: staff ? await similarityOf(tx, id) : null,
      can: {
        proposeRestriction: enabled && viewer === 'submitter' && state !== 'rejected' && !pending && restriction?.state !== 'active',
        cancelRestriction: viewer === 'submitter' && pending,
        confirmRestriction: viewer === 'advisor' && restriction?.state === 'proposed',
        edit: editable, submit: editable,
        advise: viewer === 'advisor' && state === 'advisor_review',
        decideUnit: viewer === 'unit' && state === 'unit_review',
        recordSimilarity: viewer === 'library' && CHECKABLE.includes(state) && !pending && restriction?.state !== 'active',
        decide: viewer === 'library' && state === 'library_review',
        publish: viewer === 'library' && state === 'approved',
      },
      limits: { maxBytes: MAX_BYTES, partBytes: PART_BYTES, today: today() },
    };
  }
}

/**
 * submitter: bản nộp của người này. advisor: bản ghi người này là GVHD, đã từng nộp, bản đang chờ lên trước.
 * Không có cả hai: hàng chờ của thư viện, chỉ bản đã từng nộp.
 */
async function summaries(
  tx: Tx, { submitter = null, advisor = null, state = null, oldestFirst = false, mask = false }:
    { submitter?: string | null; advisor?: string | null; state?: SubmissionState | null; oldestFirst?: boolean; mask?: boolean },
): Promise<SubmissionSummary[]> {
  return tx.query<SubmissionSummary & Record<string, unknown>>(sql`
    SELECT s.id, CASE WHEN ${mask}::boolean AND m.restricted THEN ${MASK} ELSE coalesce(nullif(s.metadata->>'title', ''), ${DRAFT_TITLE}) END AS title,
           m.restricted, s.state,
           coalesce(t.label->>'vi', 'Luận văn') AS target, p.full_name AS submitter,
           s.updated_at AS "updatedAt", s.submitted_at AS "submittedAt"
      FROM repository.submission s
      JOIN iam.person p ON (p.tenant_id, p.id) = (s.tenant_id, s.submitter_id)
      LEFT JOIN repository.submission_target t ON (t.tenant_id, t.id) = (s.tenant_id, s.target_id)
      CROSS JOIN LATERAL (SELECT repository.is_masked(s.tenant_id, s.instance_id) AS restricted) m
     WHERE CASE WHEN ${submitter}::uuid IS NOT NULL THEN s.submitter_id = ${submitter}::uuid
                WHEN ${advisor}::uuid IS NOT NULL THEN s.advisor_id = ${advisor}::uuid AND s.submitted_at IS NOT NULL
                ELSE s.submitted_at IS NOT NULL END
       AND (${state}::text IS NULL OR s.state = ${state})
     ORDER BY CASE WHEN ${oldestFirst}::boolean THEN s.updated_at END ASC,
              (s.state = 'advisor_review' AND s.advisor_id = ${advisor}::uuid) DESC, s.updated_at DESC, s.id
     LIMIT 200`);
}

/**
 * Bản nộp đã tới bước duyệt của các khoa này, trừ bản của chính người xem; bản đang chờ lên trước, cũ trước. cleared: người giữ
 * repository_restricted, thấy thêm đề tài phải che nhan đề ở mọi khoa vì chỉ họ duyệt được.
 */
function unitSummaries(tx: Tx, units: readonly string[], me: string, cleared: boolean): Promise<SubmissionSummary[]> {
  return tx.query<SubmissionSummary & Record<string, unknown>>(sql`
    SELECT s.id, CASE WHEN m.restricted AND NOT ${cleared}::boolean THEN ${MASK} ELSE coalesce(nullif(s.metadata->>'title', ''), ${DRAFT_TITLE}) END AS title,
           m.restricted, s.state, coalesce(t.label->>'vi', 'Luận văn') AS target, p.full_name AS submitter,
           s.updated_at AS "updatedAt", s.submitted_at AS "submittedAt"
      FROM repository.submission s
      JOIN iam.person p ON (p.tenant_id, p.id) = (s.tenant_id, s.submitter_id)
      LEFT JOIN repository.submission_target t ON (t.tenant_id, t.id) = (s.tenant_id, s.target_id)
      CROSS JOIN LATERAL (SELECT repository.is_masked(s.tenant_id, s.instance_id) AS restricted) m
     WHERE s.unit_code IS NOT NULL AND s.submitter_id <> ${me}
       AND (s.unit_code = ANY (${[...units]}::text[]) OR (m.restricted AND ${cleared}::boolean))
       AND EXISTS (SELECT FROM repository.submission_event e
                    WHERE (e.tenant_id, e.submission_id) = (s.tenant_id, s.id) AND e.to_state = 'unit_review')
     ORDER BY s.state = 'unit_review' DESC, CASE WHEN s.state = 'unit_review' THEN s.updated_at END ASC, s.updated_at DESC, s.id
     LIMIT 200`);
}

/** Email trường của GVHD sang mã hồ sơ. Trống: chưa chọn. */
async function advisorOf(tx: Tx, raw: unknown, me: string): Promise<string | null> {
  if (raw === undefined || raw === null || raw === '') return null;
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) throw invalid({ advisorEmail: 'Email không đúng' });
  const [person] = await tx.query<{ id: string }>(sql`
    SELECT p.id FROM iam.person p WHERE p.email = ${email} AND p.status = 'active'
       AND EXISTS (SELECT FROM iam.affiliation a WHERE (a.tenant_id, a.person_id) = (p.tenant_id, p.id)
                     AND a.kind = 'lecturer' AND a.valid @> ${today()}::date)`);
  if (!person) throw invalid({ advisorEmail: 'Không tìm thấy giảng viên đang công tác có email này' });
  if (person.id === me) throw invalid({ advisorEmail: 'Không tự làm giảng viên hướng dẫn cho mình được' });
  return person.id;
}

async function isLecturer(tx: Tx, personId: string): Promise<boolean> {
  const [row] = await tx.query(sql`
    SELECT 1 FROM iam.person p WHERE p.id = ${personId} AND p.status = 'active'
       AND EXISTS (SELECT FROM iam.affiliation a WHERE (a.tenant_id, a.person_id) = (p.tenant_id, p.id)
                     AND a.kind = 'lecturer' AND a.valid @> ${today()}::date)`);
  return !!row;
}

function noteOf(raw: unknown, required: boolean): string | null {
  const note = typeof raw === 'string' ? raw.normalize('NFC').replace(/\r\n?/g, '\n').trim() : '';
  if (required && !note) throw invalid({ note: 'Hãy ghi rõ điều cần sửa hoặc lý do' });
  if (note.length > 4000) throw invalid({ note: 'Tối đa 4.000 ký tự' });
  return note || null;
}

const noPreview = () => new ForbiddenException({ code: 'restricted', message: 'Bạn không có vai trò đọc thử tài liệu này.' });
const busy = (message = 'Bản nộp đang được duyệt, chưa sửa được') => new ConflictException({ code: 'state', message });
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
