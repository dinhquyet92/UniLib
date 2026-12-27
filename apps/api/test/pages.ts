import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

/**
 * Cho bản đọc của một tài liệu số có bản dựng trang (role 'page_images', khoá bọc), như worker đã dựng xong.
 * Chỉ dùng cho bài thử không đọc ảnh: khối ảnh không có trong kho, khoá là số ngẫu nhiên.
 * Không ghi gì nếu bản dựng đã có. Tài liệu được bảo vệ chưa có bản dựng thì mở phiên đọc trả 503 preparing.
 */
export async function ensurePages(admin: Pool, objectId: string, pages = 3): Promise<void> {
  const { rows } = await admin.query(
    `SELECT tenant_id, version FROM repository.file WHERE digital_object_id = $1 AND role = 'reading' ORDER BY version DESC LIMIT 1`, [objectId]);
  const reading = rows[0];
  if (!reading) return;
  const have = await admin.query(`SELECT 1 FROM repository.file WHERE digital_object_id = $1 AND role = 'page_images' AND version = $2`, [objectId, reading.version]);
  if (have.rowCount) return;
  const id = randomUUID();
  await admin.query(
    `INSERT INTO repository.file (tenant_id, id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, page_count, scan_status, processing)
     VALUES ($1, $2, $3, $4, 'page_images', $5, 'application/octet-stream', $6, sha256('x'), $7, 'clean', '{"outline": []}')`,
    [reading.tenant_id, id, objectId, reading.version, `${objectId}/${reading.version}/pages`, pages * 100, pages]);
  for (let page = 1; page <= pages; page++)
    await admin.query(`INSERT INTO repository.page_image (tenant_id, file_id, page, width, height, byte_size) VALUES ($1, $2, $3, 1240, 1754, 100)`, [reading.tenant_id, id, page]);
  await admin.query(`INSERT INTO repository.file_key (tenant_id, file_id, kek_version, nonce, wrapped) VALUES ($1, $2, 1, $3, $4)`, [reading.tenant_id, id, randomBytes(12), randomBytes(48)]);
}
