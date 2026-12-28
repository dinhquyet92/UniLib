import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { loadObjects } from '../access-facts.js';
import { ANONYMOUS, decide, type ReasonCode } from '../decide.js';
import { today } from '../online-access.js';

/** Trạng thái truy cập nhìn từ ngoài (docs/dac-ta/repo-chuan.md, mục 3.1). */
export type AccessState = 'open' | 'embargoed' | 'restricted' | 'metadata_only';

/** Mã COAR Access Rights của từng trạng thái. */
export const COAR_ACCESS: Record<AccessState, string> = {
  open: 'http://purl.org/coar/access_right/c_abf2',
  embargoed: 'http://purl.org/coar/access_right/c_f1cf',
  restricted: 'http://purl.org/coar/access_right/c_16ec',
  metadata_only: 'http://purl.org/coar/access_right/c_14cb',
};

/** Giá trị info:eu-repo cho dc:rights (docs/10, mục 10.7). */
export const EU_REPO_ACCESS: Record<AccessState, string> = {
  open: 'info:eu-repo/semantics/openAccess',
  embargoed: 'info:eu-repo/semantics/embargoedAccess',
  restricted: 'info:eu-repo/semantics/restrictedAccess',
  metadata_only: 'info:eu-repo/semantics/closedAccess',
};

/** Bảng 3.1: lý do của decide() cho khách chưa đăng nhập thành trạng thái. */
const STATE_OF: Readonly<Record<ReasonCode, AccessState>> = {
  ok: 'open',
  embargo: 'embargoed',
  sign_in: 'restricted',
  not_member: 'restricted',
  affiliation: 'restricted',
  course: 'restricted',
  offsite: 'restricted',
  no_copies: 'restricted',
  no_download: 'restricted',
  licence_expired: 'restricted',
  licence_not_started: 'restricted',
  closed: 'metadata_only',
  withdrawn: 'metadata_only',
};
export const stateOf = (reason: ReasonCode): AccessState => STATE_OF[reason];
/** Mở nhất đứng đầu: trạng thái của cả tài liệu là trạng thái mở nhất trong các tệp. */
const OPENNESS: readonly AccessState[] = ['open', 'embargoed', 'restricted', 'metadata_only'];

export interface LicenceView {
  readonly name: string;
  readonly basis: string;
  readonly rightsUri: string | null;
  /** Câu bản quyền theo ngôn ngữ. null: chưa khai báo. */
  readonly statement: Record<string, string> | null;
  readonly holder: string | null;
  readonly allowDownload: boolean;
  readonly allowPrint: boolean;
}

export interface FileRights {
  readonly objectId: string;
  readonly label: string;
  /** Kiểu của bản đọc đã quét sạch; null: chưa có tệp nào dùng được. */
  readonly mediaType: string | null;
  readonly status: AccessState;
  /** Chỉ khi status = 'embargoed'. */
  readonly embargoUntil: string | null;
  /** null: tệp chưa có chính sách nên chưa có giấy phép. */
  readonly licence: LicenceView | null;
}

export interface InstanceRights {
  readonly instanceId: string;
  readonly status: AccessState;
  readonly embargoUntil: string | null;
  readonly licence: LicenceView | null;
  readonly files: FileRights[];
}

interface LicenceRow extends LicenceView {
  readonly objectId: string;
}

/**
 * Trạng thái truy cập và giấy phép của tài liệu, như một khách chưa đăng nhập ở ngoài thư viện thấy. Chỉ hỏi
 * decide() qua loadObjects, không lặp lại luật. Tài liệu không công khai không có mặt trong kết quả.
 */
@Injectable()
export class AccessStatus {
  constructor(@Inject(Database) private readonly db: Database) {}

  async of(instanceIds: readonly string[]): Promise<Map<string, InstanceRights>> {
    if (instanceIds.length === 0) return new Map();
    return this.db.transaction(async (tx) => {
      const visible = await tx.query<{ id: string }>(sql`
        SELECT id FROM catalog.instance WHERE id = ANY (${instanceIds}::uuid[]) AND visibility = 'public'`);
      const ids = visible.map(({ id }) => id);
      if (ids.length === 0) return new Map();
      const context = { today: today(), onsite: false, pagesPerHour: 1 };
      const objects = (await loadObjects(tx, { instanceIds: ids }, null)).map((object) => ({
        object, state: stateOf(decide(ANONYMOUS, 'download', object, context).reason),
      }));
      const licences = new Map((objects.length === 0 ? [] : await tx.query<LicenceRow>(sql`
        SELECT p.digital_object_id AS "objectId", l.name, l.basis, l.allow_download AS "allowDownload", l.allow_print AS "allowPrint",
               r.rights_uri AS "rightsUri", r.statement, r.holder
          FROM access.policy p
          JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
          LEFT JOIN access.licence_rights r ON (r.tenant_id, r.licence_id) = (l.tenant_id, l.id)
         WHERE p.digital_object_id = ANY (${objects.map(({ object }) => object.id)}::uuid[])`)).map(({ objectId, ...licence }) => [objectId, licence]));

      const media = new Map((objects.length === 0 ? [] : await tx.query<{ objectId: string; mediaType: string }>(sql`
        SELECT DISTINCT ON (digital_object_id) digital_object_id AS "objectId", media_type AS "mediaType"
          FROM repository.file
         WHERE digital_object_id = ANY (${objects.map(({ object }) => object.id)}::uuid[]) AND role = 'reading' AND scan_status = 'clean'
         ORDER BY digital_object_id, version DESC`)).map(({ objectId, mediaType }) => [objectId, mediaType]));

      return new Map(ids.map((instanceId) => {
        const files = objects.filter(({ object }) => object.instanceId === instanceId).map(({ object, state }): FileRights => ({
          objectId: object.id, label: object.label, mediaType: media.get(object.id) ?? null, status: state,
          embargoUntil: state === 'embargoed' ? object.embargoUntil : null, licence: licences.get(object.id) ?? null,
        }));
        const best = [...files].sort((a, b) => OPENNESS.indexOf(a.status) - OPENNESS.indexOf(b.status)
          || (a.embargoUntil ?? '9999').localeCompare(b.embargoUntil ?? '9999'))[0];
        return [instanceId, {
          instanceId, status: best?.status ?? 'metadata_only', embargoUntil: best?.embargoUntil ?? null, licence: best?.licence ?? null, files,
        }];
      }));
    });
  }
}
