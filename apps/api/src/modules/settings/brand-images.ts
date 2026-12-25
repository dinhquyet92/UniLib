import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import type { FileProcessor, VirusScanner } from '../repository/public/scan.js';

export type ImageKind = 'logo' | 'favicon' | 'hero';
const MB = 1024 * 1024;
const LIMIT: Record<ImageKind, number> = { logo: MB, favicon: MB, hero: 5 * MB };
const MAX_ATTEMPTS = 5;
const PROBLEMS: Record<string, string> = {
  broken: 'Không đọc được ảnh. Hãy xuất lại tệp PNG, JPEG, WebP hoặc SVG',
  too_large: 'Ảnh quá lớn (quá 40 triệu điểm ảnh hoặc quá dung lượng cho phép)',
  too_complex: 'Ảnh quá phức tạp, vẽ mãi không xong',
};

export interface ImageStatus {
  readonly id: string;
  readonly kind: ImageKind;
  readonly state: 'queued' | 'done' | 'rejected';
  readonly problem: string | null;
}

/** Chữ ký nội dung, không tin đuôi tệp. SVG là văn bản nên chỉ nhận khi mở đầu là thẻ. */
export function looksLikeImage(data: Buffer): boolean {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true;
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return true;
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return true;
  return /^(\uFEFF)?\s*<(\?xml|!--|!DOCTYPE svg|svg[\s>])/i.test(data.toString('utf8', 0, 200));
}

/**
 * Tải ảnh nhận diện: API chỉ xếp hàng, worker quét virus rồi vẽ lại trong container cách ly. Bản gốc (có thể là SVG chứa
 * mã) bị xoá ngay sau đó và không bao giờ được phát ra.
 */
export class BrandImages {
  constructor(
    private readonly db: Database,
    private readonly scanner: VirusScanner,
    /** null: chưa cài bộ xử lý tệp. */
    private readonly processor: FileProcessor | null,
  ) {}

  upload(kind: string, data: unknown, user: Principal): Promise<ImageStatus> {
    const actor = actorOf(user);
    if (kind !== 'logo' && kind !== 'favicon' && kind !== 'hero') throw new NotFoundException();
    if (!Buffer.isBuffer(data) || !looksLikeImage(data)) throw invalid({ file: 'Chỉ nhận ảnh PNG, JPEG, WebP hoặc SVG' });
    if (data.length > LIMIT[kind]) throw invalid({ file: `Ảnh tối đa ${LIMIT[kind] / MB} MB` });
    return this.db.transaction(async (tx) => {
      // Ảnh không còn bản nhận diện nào giữ thì dọn, để tải thử nhiều lần không phình CSDL.
      await tx.query(sql`
        DELETE FROM platform.brand_image i
         WHERE i.kind = ${kind} AND i.state <> 'queued' AND i.created_at < now() - interval '1 day'
           AND NOT EXISTS (SELECT FROM platform.brand b
                            WHERE b.tenant_id = i.tenant_id AND i.id::text IN (b.logo_key, b.favicon_key, b.hero_key))`);
      const [row] = await tx.query<ImageStatus & Record<string, unknown>>(sql`
        INSERT INTO platform.brand_image (kind, source, created_by) VALUES (${kind}, ${data}, ${actor})
        RETURNING id, kind, state, problem`);
      await audit(tx, actor, 'platform.brand.upload_image', 'brand', { imageId: row!.id, kind });
      return row!;
    });
  }

  async status(id: string): Promise<ImageStatus> {
    const [row] = await this.db.transaction((tx) => tx.query<ImageStatus & Record<string, unknown>>(sql`
      SELECT id, kind, state, problem FROM platform.brand_image WHERE id = ${id}`));
    if (!row) throw new NotFoundException();
    return row;
  }

  async content(id: string): Promise<{ image: Buffer; mediaType: string }> {
    const [row] = await this.db.transaction((tx) => tx.query<{ image: Buffer; mediaType: string }>(sql`
      SELECT image, media_type AS "mediaType" FROM platform.brand_image WHERE id = ${id} AND state = 'done'`));
    if (!row) throw new NotFoundException();
    return row;
  }

  @BackgroundJob({ name: 'Quét và vẽ lại ảnh nhận diện', everyMs: 2_000, scope: 'tenant', drain: true })
  async next(signal: AbortSignal): Promise<boolean> {
    // next_at đẩy ra xa để worker khác không làm trùng; chết giữa chừng thì sau đó làm lại.
    const [job] = await this.db.transaction((tx) => tx.query<{ id: string; kind: ImageKind; source: Buffer; attempts: number }>(sql`
      UPDATE platform.brand_image SET attempts = attempts + 1, next_at = now() + interval '5 minutes'
       WHERE id = (SELECT id FROM platform.brand_image WHERE state = 'queued' AND next_at <= now()
                    ORDER BY next_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, kind, source, attempts`));
    if (!job) return false;
    try {
      if (!this.processor) return await this.reject(job.id, 'Máy chủ chưa cài bộ xử lý tệp nên chưa nhận được ảnh');
      const scan = await this.scanner.scan(Readable.from([job.source]), signal);
      if (!scan.clean) return await this.reject(job.id, `Ảnh nhiễm mã độc (${scan.found}) nên không được nhận`);
      const result = await this.processor.image(job.kind, job.source, signal);
      if (!result.ok) return await this.reject(job.id, PROBLEMS[result.problem] ?? PROBLEMS.broken!);
      try {
        const image = await readFile(result.path);
        await this.db.transaction((tx) => tx.query(sql`
          UPDATE platform.brand_image SET state = 'done', source = NULL, image = ${image}, media_type = ${result.mediaType}
           WHERE id = ${job.id} AND state = 'queued'`));
      } finally {
        await this.processor.dispose(result);
      }
    } catch (error) {
      console.error('Chưa vẽ lại được ảnh nhận diện:', (error as Error).message);
      if (job.attempts >= MAX_ATTEMPTS) await this.reject(job.id, 'Máy quét virus hoặc bộ xử lý tệp đang gặp sự cố. Hãy tải lại sau');
      else await this.db.transaction((tx) => tx.query(sql`
        UPDATE platform.brand_image SET next_at = now() + make_interval(secs => ${30 * job.attempts}) WHERE id = ${job.id}`));
    }
    return true;
  }

  private async reject(id: string, problem: string): Promise<true> {
    await this.db.transaction((tx) => tx.query(sql`
      UPDATE platform.brand_image SET state = 'rejected', source = NULL, problem = ${problem} WHERE id = ${id} AND state = 'queued'`));
    return true;
  }
}
