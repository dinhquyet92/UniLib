import { ConflictException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfig } from '../../../config.js';
import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

/** Danh tính nào được ghi dấu: mã sinh viên hay cán bộ, hoặc `sub` của tài khoản đăng nhập. */
export type IdentityField = 'code' | 'idp_subject';

export class ErasureNotConfigured extends ConflictException {
  constructor() {
    super('Chưa đặt khoá privacy-key trong SECRETS_DIR nên chưa xoá danh tính được');
  }
}

let cached: { readonly dir: string; readonly key: string } | undefined;

/** Khoá HMAC ở <SECRETS_DIR>/privacy-key. Không xoay: xoay là mất khả năng nhận ra người đã xoá. null: chưa đặt. */
async function key(): Promise<string | null> {
  const dir = loadConfig().secretsDir;
  if (cached?.dir === dir) return cached.key;
  try {
    const text = (await readFile(join(dir, 'privacy-key'), 'utf8')).trim();
    if (text.length < 32) throw new Error('Khoá privacy-key phải dài ít nhất 32 ký tự');
    cached = { dir, key: text };
    return text;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** HMAC-SHA256(khoá, trường ‖ trường ‖ giá trị); trường lấy vào để mã và `sub` trùng chuỗi cũng không trùng dấu. */
export async function identityHash(field: IdentityField, value: string): Promise<Buffer> {
  const secret = await key();
  if (!secret) throw new ErasureNotConfigured();
  return createHmac('sha256', secret).update(`${field}\u0000${value}`).digest();
}

/** Những giá trị trong `values` đã bị xoá danh tính. Chưa đặt khoá thì chưa ai bị xoá, trả rỗng. */
export async function erasedValues(tx: Tx, field: IdentityField, values: readonly string[]): Promise<Set<string>> {
  if (values.length === 0 || (await key()) === null) return new Set();
  const hashes = await Promise.all(values.map((value) => identityHash(field, value)));
  const rows = await tx.query<{ code_hash: Buffer }>(sql`SELECT code_hash FROM privacy.erased_identity WHERE code_hash = ANY (${hashes}::bytea[])`);
  const found = new Set(rows.map((row) => row.code_hash.toString('hex')));
  return new Set(values.filter((_, i) => found.has(hashes[i]!.toString('hex'))));
}

/** Ghi dấu. Chỉ module privacy gọi, khi xoá. */
export async function markErased(tx: Tx, requestId: string, identities: readonly { field: IdentityField; value: string }[]): Promise<void> {
  for (const { field, value } of identities) {
    await tx.query(sql`
      INSERT INTO privacy.erased_identity (code_hash, request_id) VALUES (${await identityHash(field, value)}, ${requestId})
      ON CONFLICT DO NOTHING`);
  }
}

/** Người phụ trách gỡ dấu khi người đó quay lại học. */
export async function unmarkErased(tx: Tx, field: IdentityField, value: string): Promise<boolean> {
  const rows = await tx.query(sql`DELETE FROM privacy.erased_identity WHERE code_hash = ${await identityHash(field, value)} RETURNING 1 AS ok`);
  return rows.length > 0;
}
