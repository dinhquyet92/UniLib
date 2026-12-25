import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';

/** Giữ kết quả bao lâu để trả lại khi gọi lặp. */
export const KEEP_DAYS = 7;
/** Bảng platform.idempotency_key dùng chung: mọi client_id của mượn trả bắt đầu bằng tiền tố này, dọn cũng chỉ dọn phần này. */
export const PREFIX = 'circulation:';

/**
 * Làm một thao tác ghi đúng một lần cho mỗi khoá, trong cùng giao dịch với thao tác. Hai yêu cầu cùng khoá đến cùng lúc: yêu
 * cầu sau đứng chờ ở câu INSERT tới khi yêu cầu trước xong. Thao tác bị từ chối thì giao dịch huỷ, khoá không bị chiếm.
 */
export async function once<T>(tx: Tx, client: string, key: string | undefined, request: readonly unknown[], work: () => Promise<T>): Promise<T> {
  if (key === undefined) return work();
  if (!/^[^\p{C}]{1,128}$/u.test(key)) throw new BadRequestException({ code: 'invalid', message: 'Khoá idempotency dài 1 đến 128 ký tự' });
  const clientId = PREFIX + client;
  const hash = createHash('sha256').update(JSON.stringify(request)).digest();
  const [fresh] = await tx.query(sql`
    INSERT INTO platform.idempotency_key (client_id, key, request_hash) VALUES (${clientId}, ${key}, ${hash})
    ON CONFLICT (tenant_id, client_id, key) DO NOTHING RETURNING 1`);
  if (!fresh) {
    const [seen] = await tx.query<{ hash: Buffer; response: T }>(sql`
      SELECT request_hash AS hash, response FROM platform.idempotency_key WHERE client_id = ${clientId} AND key = ${key}`);
    if (!seen!.hash.equals(hash)) {
      throw new ConflictException({ code: 'idempotency_mismatch', message: 'Khoá idempotency này đã dùng cho một yêu cầu khác' });
    }
    return seen!.response;
  }
  const result = await work();
  await tx.query(sql`UPDATE platform.idempotency_key SET response = ${JSON.stringify(result)} WHERE client_id = ${clientId} AND key = ${key}`);
  return result;
}
