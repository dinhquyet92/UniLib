import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ObjectStorage } from '@unilib/storage';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { parsePolicy, type PolicySettings, today } from '../access/public.js';
import { invalid } from '../catalog/public.js';

/** Bằng giới hạn của clamd trong compose.yaml; lớn hơn thì máy quét không xem hết được. */
export const MAX_BYTES = 200 * 1024 * 1024;
/** Mỗi yêu cầu chỉ mang một phần, nên không yêu cầu nào kéo dài và đứt mạng chỉ phải gửi lại một phần. */
export const PART_BYTES = 8 * 1024 * 1024;
export const NOT_PDF = 'Tệp này không phải PDF. Hãy mở bằng phần mềm gốc rồi xuất ra PDF';

export type UploadState =
  | 'receiving' | 'queued' | 'scanning' | 'storing' | 'done' | 'rejected' | 'infected' | 'failed' | 'cancelled';

export interface NewUpload {
  readonly fileName: unknown;
  readonly size: unknown;
  /** Chỉ cho tài liệu mới. */
  readonly label?: unknown;
  readonly policy?: unknown;
}
export type UploadTarget = { readonly instanceId: string } | { readonly objectId: string };

export interface UploadView {
  readonly id: string;
  readonly objectId: string;
  readonly isNew: boolean;
  readonly label: string;
  readonly fileName: string;
  readonly size: number;
  readonly partSize: number;
  /** Số phần đã nhận; gửi tiếp từ phần kế sau. */
  readonly received: number;
  readonly state: UploadState;
  readonly problem: string | null;
  readonly by: string | null;
  readonly mine: boolean;
  readonly cancellable: boolean;
  /** Lần cuối có tiến triển. */
  readonly updatedAt: string;
}

export const partKey = (id: string, n: number) => `${id}/${n}`;

/** Mỗi tệp nạp vào được cất hai bản: bản gốc và bản đọc (Ingestion). */
const COPIES = 2;

/** Dung lượng trường đã dùng: mọi tệp đã vào kho, cộng chỗ giữ cho các lượt tải đang làm. Đơn vị byte. */
export async function storageUsage(tx: Tx): Promise<{ used: number; limit: number }> {
  const [row] = await tx.query<{ used: number; limit: number }>(sql`
    SELECT (SELECT coalesce(sum(byte_size), 0) FROM repository.file)::float8
         + ${COPIES} * (SELECT coalesce(sum(byte_size), 0) FROM repository.upload
                         WHERE state IN ('receiving','queued','scanning','storing'))::float8 AS used,
           (SELECT storage_bytes FROM tenancy.my_tenant)::float8 AS limit`);
  return row!;
}

/**
 * Hạn mức dung lượng của trường (tenancy.tenant.storage_bytes, docs/18). Khoá theo trường trong giao dịch, nên hai
 * người bắt đầu tải cùng lúc không cùng lọt qua khi chỉ còn chỗ cho một người.
 */
async function checkQuota(tx: Tx, size: number): Promise<void> {
  await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended('repository.quota:' || tenancy.current_tenant()::text, 0))`);
  const { used, limit } = await storageUsage(tx);
  if (used + COPIES * size <= limit) return;
  const left = Math.max(0, limit - used) / COPIES;
  throw invalid({
    file: `Thư viện đã dùng gần hết dung lượng được cấp (${gb(used)} trên ${gb(limit)}), chỉ còn chỗ cho tệp tới ${gb(left)}. `
      + 'Hãy báo quản trị nền tảng để tăng hạn mức',
  });
}
const gb = (bytes: number) => `${(bytes / 1024 ** 3).toLocaleString('vi-VN', { maximumFractionDigits: bytes < 1024 ** 3 ? 3 : 1 })} GB`;
export const partCount = ({ size, partSize }: { size: number; partSize: number }) => Math.ceil(size / partSize);

/**
 * Nhận tệp từ trình duyệt hoặc lệnh ingest vào khu cách ly, từng phần một. Phần này chỉ cầm khoá
 * 'upload', tức chỉ ghi được vào khu cách ly; việc quét và cất vào kho là của Ingestion.
 */
export class Uploads {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly storage: ObjectStorage,
  ) {}

  /** by null: lệnh ingest. */
  begin(target: UploadTarget, input: NewUpload, by: string | null): Promise<UploadView> {
    const errors: Record<string, string> = {};
    const fileName = typeof input.fileName === 'string' ? input.fileName.normalize('NFC').replace(/[\p{C}/\\]+/gu, ' ').trim().slice(-255) : '';
    const size = input.size as number;
    if (!Number.isInteger(size) || size < 1) errors.file = 'Tệp trống';
    else if (size > MAX_BYTES) errors.file = `Tệp lớn hơn ${MAX_BYTES / 1024 / 1024} MB. Hãy giảm dung lượng hoặc tách thành nhiều tệp`;
    let label: string | null = null;
    let policy: PolicySettings | null = null;
    if ('instanceId' in target) {
      const read = parseLabel(input.label);
      if ('error' in read) errors.label = read.error;
      else ({ label } = read);
      const parsed = parsePolicy(input.policy, today());
      if ('errors' in parsed) Object.assign(errors, parsed.errors);
      else policy = parsed.settings;
      // Căn cứ gắn với tài liệu số, mà tài liệu này chưa có: báo ngay thay vì để tệp hỏng lúc vào kho.
      if (policy?.basis === 'statutory_exception' && policy.level !== 'closed') {
        errors.basis = 'Hãy tải tệp lên với mức "chưa cho ai đọc", khai căn cứ ở mục "Ngoại lệ bản quyền", rồi mới mở';
      }
    }
    if (Object.keys(errors).length) throw invalid(errors);

    return this.db.transaction(async (tx) => {
      const [found] = 'instanceId' in target
        ? await tx.query<{ instanceId: string }>(sql`SELECT id AS "instanceId" FROM catalog.instance WHERE id = ${target.instanceId} FOR KEY SHARE`)
        : await tx.query<{ instanceId: string }>(sql`SELECT instance_id AS "instanceId" FROM repository.digital_object WHERE id = ${target.objectId}`);
      if (!found) throw new NotFoundException();
      await checkQuota(tx, size);
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO repository.upload (instance_id, digital_object_id, is_new, label, policy, file_name, byte_size, part_size, created_by)
        VALUES (${found.instanceId}, coalesce(${'objectId' in target ? target.objectId : null}::uuid, uuidv7()), ${'instanceId' in target},
                ${label}, ${policy && JSON.stringify(policy)}, ${fileName || 'khong-ten.pdf'}, ${size}, ${PART_BYTES}, ${by})
        RETURNING id`);
      return this.one(tx, row?.id as string, by);
    });
  }

  /** n đếm từ 1 và phải theo thứ tự. Gửi lại phần đã nhận thì bỏ qua, vì câu trả lời trước có thể đã rơi mất. */
  async receive(id: string, n: number, data: Buffer, by: string | null): Promise<UploadView> {
    const upload = await this.db.transaction((tx) => this.own(tx, id, by));
    if (upload.state !== 'receiving') throw stopped(upload);
    if (n <= upload.received) return upload;
    const parts = partCount(upload);
    if (n !== upload.received + 1 || n > parts) throw new ConflictException({ code: 'order', message: 'Sai thứ tự phần tệp', received: upload.received });
    // Cỡ từng phần tính từ cỡ đã khai và đã duyệt, nên tổng không bao giờ vượt giới hạn.
    const expected = n < parts ? upload.partSize : upload.size - (parts - 1) * upload.partSize;
    if (data.length !== expected) throw invalid({ file: 'Phần tệp gửi lên bị thiếu hoặc thừa. Có thể tệp đã bị sửa trong lúc tải, hãy chọn lại tệp' });
    if (n === 1 && !looksLikePdf(data)) { // chữ ký nhị phân, không phải đuôi tệp
      return this.db.transaction(async (tx) => {
        await tx.query(sql`UPDATE repository.upload SET state = 'rejected', problem = ${NOT_PDF}, updated_at = now() WHERE id = ${id} AND state = 'receiving'`);
        return this.one(tx, id, by);
      });
    }
    try {
      await this.storage.put(this.tenants.require().slug, 'quarantine', partKey(id, n), data, data.length, 'application/octet-stream');
    } catch (error) {
      console.error('Không ghi được vào khu cách ly:', (error as Error).message);
      throw new ServiceUnavailableException({ code: 'storage', message: 'Kho tệp đang gặp sự cố' });
    }
    return this.db.transaction(async (tx) => {
      await tx.query(sql`
        UPDATE repository.upload SET received = ${n}, updated_at = now()
         WHERE id = ${id} AND state = 'receiving' AND received = ${n - 1}`);
      const now = await this.one(tx, id, by);
      if (now.received < n) throw stopped(now); // bị huỷ trong lúc đang ghi; phần vừa ghi sẽ được dọn
      return now;
    });
  }

  /** Đã gửi đủ: xếp hàng chờ quét. Gọi lại không sao. */
  finish(id: string, by: string | null): Promise<UploadView> {
    return this.db.transaction(async (tx) => {
      const upload = await this.own(tx, id, by);
      if (upload.state === 'cancelled') throw stopped(upload);
      if (upload.state !== 'receiving') return upload;
      if (upload.received < partCount(upload)) throw new ConflictException({ code: 'order', message: 'Chưa gửi đủ tệp', received: upload.received });
      await tx.query(sql`UPDATE repository.upload SET state = 'queued', next_at = now(), updated_at = now() WHERE id = ${id} AND state = 'receiving'`);
      return this.one(tx, id, by);
    });
  }

  /** Huỷ lượt đang làm, hoặc cất đi lời báo của lượt hỏng. Đồng nghiệp cũng huỷ được, phòng khi người tải đã về. */
  cancel(id: string, by: string | null): Promise<UploadView> {
    return this.db.transaction(async (tx) => {
      await tx.query(sql`
        UPDATE repository.upload SET state = 'cancelled', claim = NULL, updated_at = now()
         WHERE id = ${id} AND (state IN ('rejected','infected','failed') OR (state IN ('receiving','queued','scanning') AND version IS NULL))`);
      const upload = await this.one(tx, id, by);
      if (upload.state !== 'cancelled') {
        throw new ConflictException({ code: 'too_late', message: upload.state === 'done' ? 'Tệp đã vào kho, không huỷ được nữa' : 'Tệp đang được cất vào kho, không huỷ được nữa' });
      }
      return upload;
    });
  }

  /** Thử lại lượt hỏng do sự cố hệ thống. Tệp vẫn còn ở khu cách ly nên không phải tải lại. */
  retry(id: string, by: string | null): Promise<UploadView> {
    return this.db.transaction(async (tx) => {
      const changed = await tx.query(sql`
        UPDATE repository.upload SET state = 'queued', attempts = 0, problem = NULL, next_at = now(), updated_at = now()
         WHERE id = ${id} AND state = 'failed' AND cleaned_at IS NULL RETURNING id`);
      const upload = await this.one(tx, id, by);
      if (!changed.length && upload.state === 'cancelled') throw stopped(upload);
      return upload;
    });
  }

  get(id: string, by: string | null): Promise<UploadView> {
    return this.db.transaction((tx) => this.one(tx, id, by));
  }

  /** Lượt chưa xong, và lượt hỏng mà chưa ai cất đi: đóng thẻ rồi quay lại vẫn thấy vì sao. */
  open(instanceId: string, by: string | null): Promise<UploadView[]> {
    return this.db.transaction((tx) => views(tx, { instanceId }, by));
  }

  private async one(tx: Tx, id: string, by: string | null): Promise<UploadView> {
    const [upload] = await views(tx, { id }, by);
    if (!upload) throw new NotFoundException();
    return upload;
  }

  /** Chỉ người mở lượt tải mới gửi tiếp được tệp cho lượt đó. */
  private async own(tx: Tx, id: string, by: string | null): Promise<UploadView> {
    const upload = await this.one(tx, id, by);
    if (!upload.mine) throw new NotFoundException();
    return upload;
  }
}

export const looksLikePdf = (head: Buffer) => head.subarray(0, 5).toString('latin1') === '%PDF-';

export function parseLabel(value: unknown): { label: string } | { error: string } {
  const label = typeof value === 'string' ? value.normalize('NFC').replace(/[\s\p{C}]+/gu, ' ').trim() : '';
  if (!label) return { error: 'Hãy đặt tên cho bạn đọc thấy, ví dụ “Toàn văn”' };
  return label.length > 100 ? { error: 'Tối đa 100 ký tự' } : { label };
}

const stopped = ({ state, problem }: UploadView) =>
  new ConflictException({ code: 'stopped', message: problem ?? (state === 'cancelled' ? 'Lượt tải này đã bị huỷ hoặc đã hết hạn' : 'Lượt tải này đã nhận đủ tệp'), state });

function views(tx: Tx, by: { id: string } | { instanceId: string }, person: string | null): Promise<UploadView[]> {
  const id = 'id' in by ? by.id : null;
  const instanceId = 'instanceId' in by ? by.instanceId : null;
  return tx.query<UploadView & Record<string, unknown>>(sql`
    SELECT u.id, u.digital_object_id AS "objectId", u.is_new AS "isNew", coalesce(u.label, o.label, '') AS label, u.file_name AS "fileName",
           u.byte_size::float8 AS size, u.part_size AS "partSize", u.received, u.state, u.problem, p.full_name AS by,
           u.created_by IS NOT DISTINCT FROM ${person}::uuid AS mine, u.updated_at AS "updatedAt",
           u.state IN ('receiving','queued','scanning') AND u.version IS NULL AS cancellable
      FROM repository.upload u
      LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (u.tenant_id, u.created_by)
      LEFT JOIN repository.digital_object o ON (o.tenant_id, o.id) = (u.tenant_id, u.digital_object_id)
     WHERE u.id = ${id}::uuid OR (u.instance_id = ${instanceId}::uuid AND u.state NOT IN ('done','cancelled'))
     ORDER BY u.id`);
}
