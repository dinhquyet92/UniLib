import { createHash, randomUUID } from 'node:crypto';
import type { ObjectStorage } from '@unilib/storage';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { inspectPdf, type PdfReport } from './pdf-inspector.js';
import type { VirusScanner } from './virus-scanner.js';

/** Bằng giới hạn của clamd trong compose.yaml; lớn hơn thì máy quét không xem hết được. */
export const MAX_BYTES = 200 * 1024 * 1024;
const PDF = 'application/pdf';

/** Tệp không được nhận, kèm câu nói cho nhân viên. */
export class RejectedFileError extends Error {}

export interface StoredFile extends PdfReport {
  readonly objectId: string;
  readonly version: number;
  readonly size: number;
  readonly sha256: Buffer;
}

export interface IngestionStorage {
  readonly upload: ObjectStorage;
  readonly worker: ObjectStorage;
}

/**
 * Đưa một PDF vào kho theo docs/05 mục 5.4: cách ly, quét virus, mở thử, rồi mới chép sang
 * nơi lưu bản gốc và nơi phát. Hỏng ở bước nào thì cũng chưa có dòng nào trong CSDL.
 */
export class Ingestion {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly storage: IngestionStorage,
    private readonly scanner: VirusScanner,
  ) {}

  /** objectId: thêm phiên bản mới cho tài liệu số đã có. */
  async store(content: Buffer, objectId: string | null): Promise<StoredFile> {
    const { slug } = this.tenants.require();
    if (content.length > MAX_BYTES) throw new RejectedFileError(`Tệp lớn hơn ${MAX_BYTES / 1024 / 1024} MB`);
    // Chữ ký nhị phân, không phải đuôi tệp.
    if (content.subarray(0, 5).toString('latin1') !== '%PDF-') throw new RejectedFileError('Tệp này không phải PDF');
    const sha256 = createHash('sha256').update(content).digest();
    const id = objectId ?? randomUUID();
    const version = objectId ? await this.nextVersion(objectId) : 1;

    const { upload, worker } = this.storage;
    const incoming = randomUUID();
    await upload.put(slug, 'quarantine', incoming, content, content.length, PDF);

    // Quét đúng thứ đã nằm trong kho, và chắc chắn đó là thứ vừa tính băm.
    const quarantined = await read(worker, slug, incoming);
    if (!createHash('sha256').update(quarantined).digest().equals(sha256)) throw new Error('Tệp bị đổi khi tải lên');
    const scan = await this.scanner.scan(slices(quarantined));
    if (!scan.clean) {
      await this.audit('repository.file.infected', id, { sha256: sha256.toString('hex'), found: scan.found });
      throw new RejectedFileError(`Tệp nhiễm mã độc (${scan.found}). Tệp nằm trong khu cách ly và tự xoá sau 7 ngày`);
    }
    const inspection = await inspectPdf(quarantined);
    if (!inspection.ok) {
      await worker.delete(slug, 'quarantine', incoming);
      throw new RejectedFileError(inspection.problem);
    }

    // Chưa có bước dựng lại PDF, nên bản đọc hiện giống hệt bản gốc.
    await worker.put(slug, 'originals', key(id, version, 'original'), quarantined, quarantined.length, PDF);
    await worker.put(slug, 'serving', key(id, version, 'reading'), quarantined, quarantined.length, PDF);
    await worker.delete(slug, 'quarantine', incoming);
    return { objectId: id, version, size: content.length, sha256, pages: inspection.pages, hasText: inspection.hasText };
  }

  /** Ghi vào CSDL. Gọi trong cùng giao dịch với việc đặt quyền đọc. */
  async record(file: StoredFile, target: { instanceId: string; label: string } | null): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (target) {
        await tx.query(sql`
          INSERT INTO repository.digital_object (id, instance_id, label)
          VALUES (${file.objectId}, ${target.instanceId}, ${target.label})`);
      }
      for (const role of ['original', 'reading'] as const) {
        await tx.query(sql`
          INSERT INTO repository.file (digital_object_id, version, role, storage_key, media_type, byte_size, sha256, page_count, scan_status)
          VALUES (${file.objectId}, ${file.version}, ${role}, ${key(file.objectId, file.version, role)}, ${PDF},
                  ${file.size}, ${file.sha256}, ${file.pages}, 'clean')`);
      }
      await this.audit('repository.file.ingested', file.objectId, { version: file.version, sha256: file.sha256.toString('hex') });
    });
  }

  private async nextVersion(objectId: string): Promise<number> {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ version: number }>(sql`
        SELECT (SELECT coalesce(max(version), 0) + 1 FROM repository.file WHERE digital_object_id = o.id)::int AS version
          FROM repository.digital_object o WHERE id = ${objectId}`),
    );
    if (!row) throw new RejectedFileError('Không có tài liệu số này');
    return row.version;
  }

  private async audit(action: string, resource: string, detail: object): Promise<void> {
    await this.db.transaction((tx) =>
      tx.query(sql`
        INSERT INTO platform.audit_log (actor_kind, action, resource, detail)
        VALUES ('system', ${action}, ${resource}, ${JSON.stringify(detail)})`),
    );
  }
}

const key = (objectId: string, version: number, role: string) => `${objectId}/${version}/${role}`;

async function read(storage: ObjectStorage, slug: string, name: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of (await storage.get(slug, 'quarantine', name)).body) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function* slices(content: Buffer, size = 1024 * 1024) {
  for (let at = 0; at < content.length; at += size) yield content.subarray(at, at + size);
}
