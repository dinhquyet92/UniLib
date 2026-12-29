import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import type { UsageSink } from '../analytics/public/usage.js';
import { loadObjects } from './access-facts.js';
import { ANONYMOUS, decide } from './decide.js';
import { today } from './online-access.js';
import type { Grant } from './read-sessions.js';

/** Một tệp như người chưa đăng nhập thấy. */
export interface PublicFile {
  /** Mã tài liệu số, không phải mã tệp: thay phiên bản thì liên kết cũ vẫn đúng. */
  readonly id: string;
  readonly instanceId: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly pages: number | null;
  /** Ai cũng tải được ngay lúc này. */
  readonly downloadable: boolean;
}

interface Stored extends PublicFile {
  readonly key: string;
}

/** LMS suy ra định dạng từ phần mở rộng, nên tên tệp luôn phải có. */
const EXTENSION: Record<string, string> = {
  'application/pdf': 'pdf', 'application/epub+zip': 'epub', 'application/zip': 'zip', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4',
};
const NAME_LENGTH = 100;

/**
 * Tệp cho giao diện DSpace: LMS và mọi bên gọi ẩn danh. Luôn xét như khách ở ngoài thư viện, kể cả khi
 * yêu cầu đến từ mạng thư viện, vì người bấm liên kết là sinh viên chứ không phải máy đang hỏi.
 */
export class PublicFiles {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly usage: UsageSink,
  ) {}

  /** Tệp của một tài liệu đang công khai, gồm cả tệp hạn chế. Tệp chưa mở cho ai thì không nhắc tới. */
  async of(instanceId: string): Promise<PublicFile[]> {
    return (await this.load({ instanceId })).map(({ key: _, ...file }) => file);
  }

  /** null: không có, đã gỡ hoặc chưa mở cho ai; bên ngoài không phân biệt được. */
  async find(objectId: string): Promise<PublicFile | null> {
    const [found] = await this.load({ objectId });
    if (!found) return null;
    const { key: _, ...file } = found;
    return file;
  }

  /** media-gateway hỏi trước khi phát một tệp mở. counted: false khi chỉ hỏi thăm (HEAD) hoặc xin tiếp một dải của lượt đã đếm. */
  async grant(objectId: string, counted = true): Promise<Grant> {
    const [file] = await this.load({ objectId });
    if (!file) return { ok: false, status: 404, reason: 'not_found' };
    if (!file.downloadable) return { ok: false, status: 401, reason: 'restricted' };
    if (counted) this.usage.record({ kind: 'request', instanceId: file.instanceId, objectId });
    const { key, size, mediaType, pages, name } = file;
    return { ok: true, slug: this.tenants.require().slug, key, size, mediaType, pages, fileName: name, delayMs: 0 };
  }

  private load(by: { readonly instanceId: string } | { readonly objectId: string }): Promise<Stored[]> {
    return this.db.transaction(async (tx) => {
      const context = { today: today(), onsite: false, pagesPerHour: 1 };
      const objects = (await loadObjects(tx, by, null))
        .map((object) => ({ object, decision: decide(ANONYMOUS, 'download', object, context) }))
        .filter(({ decision: { reason } }) => reason !== 'closed' && reason !== 'withdrawn');
      if (objects.length === 0) return [];
      const files = await tx.query<{ objectId: string; key: string; size: string; mediaType: string; pages: number | null }>(sql`
        SELECT DISTINCT ON (digital_object_id) digital_object_id AS "objectId", storage_key AS key, byte_size AS size,
               media_type AS "mediaType", page_count AS pages
          FROM repository.file
         WHERE digital_object_id = ANY (${objects.map(({ object }) => object.id)}::uuid[])
           AND role = 'reading' AND scan_status = 'clean'
         ORDER BY digital_object_id, version DESC`);
      const byObject = new Map(files.map((file) => [file.objectId, file]));
      return objects.flatMap(({ object, decision }) => {
        const file = byObject.get(object.id);
        if (!file) return [];
        return {
          id: object.id, instanceId: object.instanceId, name: fileName(object.title, object.label, file.mediaType),
          mediaType: file.mediaType, size: Number(file.size), pages: file.pages, downloadable: decision.allow, key: file.key,
        };
      });
    });
  }
}

/** Nhan đề rút gọn ở ranh giới từ, nhãn của tệp, rồi phần mở rộng. */
export function fileName(title: string, label: string, mediaType: string): string {
  const clean = (text: string) => text.normalize('NFC').replace(/[\p{Cc}\p{Cf}/\\:*?"<>|]+/gu, ' ').replace(/\s+/g, ' ').trim();
  let short = clean(title);
  if (short.length > NAME_LENGTH) short = `${short.slice(0, NAME_LENGTH).replace(/\s+\S*$/, '').trim()}…`;
  return `${short} - ${clean(label)}.${EXTENSION[mediaType] ?? 'bin'}`;
}
