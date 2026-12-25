import type { ObjectStorage } from '@unilib/storage';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { PART_BYTES, type Uploads } from './uploads.js';

export interface Unprocessed {
  readonly objectId: string;
  readonly version: number;
  readonly size: number;
  readonly fileName: string;
}

/**
 * Tài liệu vào kho khi chưa có bộ xử lý cách ly (docs/16): chưa làm sạch, chưa OCR. Gửi bản gốc đi lại đúng đường
 * tải lên thành một phiên bản mới, worker quét và xử lý như mọi tệp; quyền đọc theo tài liệu số nên giữ nguyên.
 * Chạy lại được: tài liệu đã có bản đọc đã xử lý, hoặc đang có lượt tải dở hay hỏng, thì bỏ qua.
 */
export class Reprocessing {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly uploads: Uploads,
    private readonly storage: ObjectStorage,
  ) {}

  pending(limit: number): Promise<Unprocessed[]> {
    return this.db.transaction((tx) => tx.query<Unprocessed & Record<string, unknown>>(sql`
      SELECT r.digital_object_id AS "objectId", r.version, o.byte_size::float8 AS size,
             coalesce((SELECT u.file_name FROM repository.upload u
                        WHERE u.digital_object_id = r.digital_object_id AND u.version = r.version), 'toan-van.pdf') AS "fileName"
        FROM repository.file r
        JOIN repository.file o ON (o.tenant_id, o.digital_object_id, o.version, o.role) = (r.tenant_id, r.digital_object_id, r.version, 'original')
       WHERE r.role = 'reading' AND r.processing IS NULL AND r.media_type = 'application/pdf' AND r.scan_status = 'clean'
         AND NOT EXISTS (SELECT FROM repository.file n
                          WHERE (n.tenant_id, n.digital_object_id) = (r.tenant_id, r.digital_object_id) AND n.role = 'reading' AND n.version > r.version)
         AND NOT EXISTS (SELECT FROM repository.upload u
                          WHERE u.digital_object_id = r.digital_object_id AND u.state NOT IN ('done','cancelled'))
       ORDER BY r.digital_object_id LIMIT ${limit}`));
  }

  /** Xếp hàng một tài liệu. Trả về mã lượt tải để theo dõi. */
  async queue({ objectId, version, size, fileName }: Unprocessed): Promise<string> {
    const { slug } = this.tenants.require();
    const original = await this.storage.get(slug, 'originals', `${objectId}/${version}/original`);
    const upload = await this.uploads.begin({ objectId }, { fileName, size }, null);
    try {
      let part = 0;
      let held: Buffer[] = [];
      let bytes = 0;
      const flush = async (length: number) => {
        const all = Buffer.concat(held);
        await this.uploads.receive(upload.id, ++part, all.subarray(0, length), null);
        held = all.length > length ? [all.subarray(length)] : [];
        bytes = all.length - length;
      };
      for await (const chunk of original.body) {
        held.push(chunk as Buffer);
        bytes += (chunk as Buffer).length;
        while (bytes >= PART_BYTES) await flush(PART_BYTES);
      }
      if (bytes) await flush(bytes);
      await this.uploads.finish(upload.id, null);
    } catch (error) {
      await this.uploads.cancel(upload.id, null); // không để lượt dở chặn lần chạy sau
      throw error;
    }
    return upload.id;
  }
}
