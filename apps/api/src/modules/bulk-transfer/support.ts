import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, invalid } from '../catalog/public.js';
import type { Features } from '../events/public/features.js';

export const FEATURE = 'bulk_transfer';
/** Một gói xuất hoặc nhập bằng lệnh tối đa chừng này mục (Giả định, docs/dac-ta/bao-quan-thong-ke.md mục 3.6). */
export const MAX_ITEMS = 10_000;
/** Một lần nhập từ trình duyệt tối đa chừng này mục; gói lớn hơn dùng lệnh `bulk-import`. */
export const MAX_BROWSER_ITEMS = 200;

export { invalid };

/**
 * Giai đoạn này dùng vai trò `cataloger` toàn trường. Khi nhánh fixity thêm vai trò `preservation` thì chuyển sang vai trò đó
 * (docs/dac-ta/bao-quan-thong-ke.md, mục 12). Người phụ trách một cơ sở không dùng được: gói chạm cả trường.
 */
export function wholeSchool(user: Principal): string {
  if (!user.roles.some(({ role, libraryId }) => role === 'cataloger' && libraryId === null)) {
    throw new ForbiddenException('Nhập/xuất hàng loạt chạm cả trường, nên chỉ người phụ trách biên mục toàn trường làm được.');
  }
  return actorOf(user);
}

export async function mustBeOn(features: Features): Promise<void> {
  if (!(await features.isOn(FEATURE))) {
    throw new ConflictException({ code: 'feature_off', message: 'Tính năng nhập/xuất hàng loạt đang tắt. Quản trị trường bật ở mục Tính năng.' });
  }
}

export interface JobView {
  readonly id: string;
  readonly kind: 'export' | 'import';
  readonly status: 'queued' | 'running' | 'done' | 'failed' | 'undone';
  readonly name: string;
  readonly by: string;
  readonly options: Record<string, unknown>;
  readonly total: number;
  readonly processed: number;
  readonly destPath: string | null;
  readonly manifestSha256: string | null;
  readonly error: string | null;
  readonly createdAt: string;
  readonly finishedAt: string | null;
}

export const jobs = (tx: Tx, kind: 'export' | 'import', only: string | null, limit = 20): Promise<JobView[]> =>
  tx.query<JobView>(sql`
    SELECT j.id, j.kind, j.status, j.name, p.full_name AS by, j.options, j.total, j.processed, j.dest_path AS "destPath",
           encode(j.manifest_sha256, 'hex') AS "manifestSha256", j.error, j.created_at AS "createdAt", j.finished_at AS "finishedAt"
      FROM preservation.transfer_job j JOIN iam.person p ON (p.tenant_id, p.id) = (j.tenant_id, j.requested_by)
     WHERE j.kind = ${kind} AND (${only}::uuid IS NULL OR j.id = ${only})
     ORDER BY j.id DESC LIMIT ${limit}`);
