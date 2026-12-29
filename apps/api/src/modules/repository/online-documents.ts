import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { parsePolicy, type Policies, type PolicyView, StalePolicyError, today } from '../access/public.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { MAX_BYTES, parseLabel, PART_BYTES, type Uploads, type UploadTarget, type NewUpload, type UploadView } from './uploads.js';

export interface FileVersion {
  readonly version: number;
  readonly pages: number | null;
  readonly size: number;
  readonly hasText: boolean | null;
  readonly createdAt: string;
  /** Kết quả làm sạch và OCR (docs/16). null: tệp vào kho khi chưa có bộ xử lý. */
  readonly processing: {
    readonly removed: Readonly<Record<string, number>>;
    readonly ocr: { readonly tried: number; readonly recognised: number; readonly skipped: number } | null;
    readonly ocrProblem: string | null;
  } | null;
}
export interface OnlineDocument {
  readonly id: string;
  readonly label: string;
  /** Mới nhất trước. Bạn đọc mở phiên bản đầu danh sách. */
  readonly versions: FileVersion[];
  readonly policy: PolicyView;
}
export interface OnlineSection {
  readonly editable: boolean;
  readonly today: string;
  readonly maxBytes: number;
  readonly partBytes: number;
  readonly onsiteReady: boolean;
  readonly documents: OnlineDocument[];
  readonly uploads: UploadView[];
}

/**
 * Tài liệu số không thuộc riêng cơ sở nào, quyền đọc có hiệu lực với cả trường. Vì vậy phải là biên mục viên
 * toàn trường (role_grant.library_id trống); người phụ trách một cơ sở chỉ xem.
 */
export const mayEditOnline = ({ roles }: Principal) => roles.some(({ role, libraryId }) => role === 'cataloger' && libraryId === null);

/** Mục "Bản đọc online" của trang sửa biểu ghi. */
export class OnlineDocuments {
  constructor(
    private readonly db: Database,
    private readonly policies: Policies,
    private readonly uploads: Uploads,
  ) {}

  section(instanceId: string, user: Principal): Promise<OnlineSection> {
    return this.db.transaction(async (tx) => {
      const [found] = await tx.query(sql`SELECT 1 FROM catalog.instance WHERE id = ${instanceId} AND NOT repository.is_hidden(tenant_id, id)`);
      if (!found) throw new NotFoundException();
      const views = await this.policies.views(instanceId);
      const documents = await tx.query<Omit<OnlineDocument, 'policy'>>(sql`
        SELECT o.id, o.label, coalesce((
                 SELECT jsonb_agg(jsonb_build_object('version', f.version, 'pages', f.page_count, 'size', f.byte_size,
                          'hasText', f.has_text, 'createdAt', f.created_at, 'processing', f.processing) ORDER BY f.version DESC)
                   FROM repository.file f
                  WHERE (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id) AND f.role = 'reading' AND f.scan_status = 'clean'), '[]') AS versions
          FROM repository.digital_object o WHERE o.instance_id = ${instanceId} ORDER BY o.created_at, o.id`);
      return {
        editable: mayEditOnline(user), today: today(), maxBytes: MAX_BYTES, partBytes: PART_BYTES, onsiteReady: await this.policies.onsiteReady(),
        documents: documents.map((document) => ({ ...document, policy: views.get(document.id) as PolicyView })),
        uploads: await this.uploads.open(instanceId, actorOf(user)),
      };
    });
  }

  upload(target: UploadTarget, input: NewUpload, user: Principal): Promise<UploadView> {
    return this.uploads.begin(target, input, this.editor(user));
  }

  /** Đổi tên hiển thị và quyền đọc. Phiên đọc đang mở được hỏi lại decide() ở từng dải nên theo ngay quyền mới. */
  change(id: string, body: Record<string, unknown>, user: Principal): Promise<OnlineSection> {
    const actor = this.editor(user);
    if (!Number.isInteger(body.version)) throw invalid({ version: 'Thiếu số phiên bản' });
    const label = parseLabel(body.label);
    const parsed = parsePolicy(body.policy, today());
    const errors = { ...('error' in label && { label: label.error }), ...('errors' in parsed && parsed.errors) };
    if ('error' in label || 'errors' in parsed) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      const object = await this.lock(tx, id);
      if (object.label !== (body.oldLabel ?? object.label)) throw stale();
      let changes;
      try {
        changes = await this.policies.update(id, body.version as number, parsed.settings);
      } catch (error) {
        if (error instanceof StalePolicyError) throw stale();
        throw error;
      }
      if (label.label !== object.label) {
        await tx.query(sql`UPDATE repository.digital_object SET label = ${label.label} WHERE id = ${id}`);
        changes = { label: { from: object.label, to: label.label }, ...changes };
      }
      if (Object.keys(changes).length) {
        await audit(tx, actor, 'access.policy.update', object.instanceId, { objectId: id, object: object.label, changes });
      }
      return this.section(object.instanceId, user);
    });
  }

  /** Ngừng cho đọc: có hiệu lực ngay với cả người đang đọc. Bấm hai lần không sao. */
  close(id: string, user: Principal): Promise<OnlineSection> {
    const actor = this.editor(user);
    return this.db.transaction(async (tx) => {
      const object = await this.lock(tx, id);
      const changes = await this.policies.close(id);
      if (Object.keys(changes).length) {
        await audit(tx, actor, 'access.policy.close', object.instanceId, { objectId: id, object: object.label, changes });
      }
      return this.section(object.instanceId, user);
    });
  }

  /** Mã người làm, sau khi chắc chắn người đó được đổi tài liệu số. */
  editor(user: Principal): string {
    if (!mayEditOnline(user)) {
      throw new ForbiddenException('Bản đọc online dùng chung cho cả trường. Hãy nhờ người phụ trách biên mục toàn trường.');
    }
    return actorOf(user);
  }

  private async lock(tx: Tx, id: string): Promise<{ instanceId: string; label: string }> {
    const [object] = await tx.query<{ instanceId: string; label: string }>(sql`
      SELECT instance_id AS "instanceId", label FROM repository.digital_object
       WHERE id = ${id} AND NOT repository.is_hidden(tenant_id, instance_id) FOR UPDATE`);
    if (!object) throw new NotFoundException();
    return object;
  }
}

const stale = () => new ConflictException({ code: 'conflict', message: 'Người khác vừa đổi quyền đọc của tài liệu này. Chưa lưu gì của bạn.' });
