import { randomUUID } from 'node:crypto';
import { type KeyRing, type ObjectStorage, encryptPage } from '@unilib/storage';
import type pg from 'pg';
import sharp from 'sharp';

export interface SeededPages {
  readonly fileId: string;
  readonly storageKey: string;
  readonly pages: number;
  /** Ảnh gốc từng trang, chưa đóng dấu. */
  readonly originals: readonly Buffer[];
}

export const PAGE_WIDTH = 620;
export const pageHeight = (page: number) => 800 + page;

/** Ảnh một trang thật: nền trắng, chữ, nhiễu nhẹ để WebP không nén thành khối phẳng. */
export async function pageImage(page: number): Promise<Buffer> {
  const noise = Buffer.alloc(PAGE_WIDTH * pageHeight(page) * 3);
  for (let i = 0; i < noise.length; i++) noise[i] = 235 + ((i * 7919 + page * 31) % 20);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_WIDTH}" height="${pageHeight(page)}">
<text x="40" y="120" font-size="48" font-family="DejaVu Sans, Arial, sans-serif" fill="#111">Trang ${page}</text></svg>`;
  return sharp(noise, { raw: { width: PAGE_WIDTH, height: pageHeight(page), channels: 3 } })
    .composite([{ input: Buffer.from(svg) }]).webp({ quality: 90 }).toBuffer();
}

/**
 * Dựng sẵn bản page_images của một tài liệu số đã có bản 'reading' phiên bản 1: khối mã hoá trong kho,
 * dòng file, page_image và file_key, đúng như worker sẽ ghi.
 */
export async function seedPages(
  admin: pg.Pool, storage: ObjectStorage, ring: KeyRing, school: { readonly id: string; readonly slug: string },
  objectId: string, options: { readonly pages?: number; readonly outline?: unknown } = {},
): Promise<SeededPages> {
  const pages = options.pages ?? 3;
  const fileId = randomUUID();
  const storageKey = `${objectId}/1/pages`;
  const { dek, wrapped } = ring.newDek(school.id, fileId);
  const originals: Buffer[] = [];
  const blocks: Buffer[] = [];
  for (let page = 1; page <= pages; page++) {
    const image = await pageImage(page);
    originals.push(image);
    blocks.push(encryptPage(dek, fileId, page, image));
  }
  await admin.query(
    `INSERT INTO repository.file (tenant_id, id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, page_count, scan_status, processing)
     VALUES ($1, $2, $3, 1, 'page_images', $4, 'application/octet-stream', $5, sha256('x'), $6, 'clean', $7)`,
    [school.id, fileId, objectId, storageKey, blocks.reduce((sum, b) => sum + b.length, 0), pages,
      JSON.stringify({ render: { width: PAGE_WIDTH, format: 'webp', quality: 78 }, outline: options.outline ?? [{ title: 'Mở đầu', page: 1, children: [{ title: 'Chương 1', page: 2, children: [] }] }] })]);
  for (let page = 1; page <= pages; page++) {
    await storage.put(school.slug, 'serving', `${storageKey}/${page}`, blocks[page - 1]!, blocks[page - 1]!.length, 'application/octet-stream');
    await admin.query(
      `INSERT INTO repository.page_image (tenant_id, file_id, page, width, height, byte_size) VALUES ($1, $2, $3, $4, $5, $6)`,
      [school.id, fileId, page, PAGE_WIDTH, pageHeight(page), blocks[page - 1]!.length]);
  }
  await admin.query(
    `INSERT INTO repository.file_key (tenant_id, file_id, kek_version, nonce, wrapped) VALUES ($1, $2, $3, $4, $5)`,
    [school.id, fileId, wrapped.kekVersion, wrapped.nonce, wrapped.wrapped]);
  return { fileId, storageKey, pages, originals };
}
