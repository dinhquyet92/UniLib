import { randomBytes } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContentCryptoError, decryptPage, encryptPage, KeyRing } from '@unilib/storage';
import { describe, expect, it } from 'vitest';

const tenant = '0000000a-0000-0000-0000-000000000000';
const file = '00000000-0000-0000-0000-0000000000e8';
const ring = (...versions: number[]) => new KeyRing(new Map(versions.map((v) => [v, randomBytes(32)])));

describe('Mã hoá phong bì ảnh trang', () => {
  it('Mã hoá rồi giải mã đúng; hai lần mã hoá cùng nội dung cho hai khối khác nhau', () => {
    const { dek } = ring(1).newDek(tenant, file);
    const page = randomBytes(5000);
    const [a, b] = [encryptPage(dek, file, 3, page), encryptPage(dek, file, 3, page)];
    expect(a.equals(b)).toBe(false);
    expect(decryptPage(dek, file, 3, a).equals(page)).toBe(true);
  });

  it('Sửa một byte, nhầm trang, nhầm tệp hoặc nhầm khoá thì lỗi', () => {
    const { dek } = ring(1).newDek(tenant, file);
    const block = encryptPage(dek, file, 3, randomBytes(100));
    const bad = Buffer.from(block);
    bad[40] = (bad[40] ?? 0) ^ 1;
    expect(() => decryptPage(dek, file, 3, bad)).toThrow(ContentCryptoError);
    expect(() => decryptPage(dek, file, 4, block)).toThrow(ContentCryptoError);
    expect(() => decryptPage(dek, '00000000-0000-0000-0000-0000000000e9', 3, block)).toThrow(ContentCryptoError);
    expect(() => decryptPage(randomBytes(32), file, 3, block)).toThrow(ContentCryptoError);
    expect(() => decryptPage(dek, file, 3, block.subarray(0, 10))).toThrow(ContentCryptoError);
  });

  it('Bọc và mở khoá; khoá bọc cho tệp này không mở được cho tệp khác hay trường khác', () => {
    const keys = ring(1);
    const { dek, wrapped } = keys.newDek(tenant, file);
    expect(wrapped.wrapped).toHaveLength(48);
    expect(wrapped.nonce).toHaveLength(12);
    expect(keys.unwrap(tenant, file, wrapped).equals(dek)).toBe(true);
    expect(() => keys.unwrap(tenant, '00000000-0000-0000-0000-0000000000e9', wrapped)).toThrow(ContentCryptoError);
    expect(() => keys.unwrap('0000000b-0000-0000-0000-000000000000', file, wrapped)).toThrow(ContentCryptoError);
  });

  it('Xoay KEK: bọc lại bằng phiên bản mới, khối ảnh cũ vẫn mở được; thiếu KEK thì lỗi', () => {
    const old = randomBytes(32);
    const before = new KeyRing(new Map([[1, old]]));
    const { dek, wrapped } = before.newDek(tenant, file);
    const block = encryptPage(dek, file, 1, Buffer.from('trang một'));
    const fresh = randomBytes(32);
    const after = new KeyRing(new Map([[1, old], [2, fresh]]));
    expect(after.current).toBe(2);
    const moved = after.rewrap(tenant, file, wrapped);
    expect(moved.kekVersion).toBe(2);
    expect(decryptPage(after.unwrap(tenant, file, moved), file, 1, block).toString()).toBe('trang một');
    // Máy chỉ còn KEK mới: mở được khoá đã bọc lại, không mở được khoá cũ.
    const onlyNew = new KeyRing(new Map([[2, fresh]]));
    expect(onlyNew.unwrap(tenant, file, moved).equals(dek)).toBe(true);
    expect(() => onlyNew.unwrap(tenant, file, wrapped)).toThrow(ContentCryptoError);
  });

  it('Nạp KEK từ thư mục bí mật, từ chối khoá sai cỡ hay thư mục không có khoá', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kek-'));
    await expect(KeyRing.load(dir)).rejects.toThrow(ContentCryptoError);
    await writeFile(join(dir, 'content-kek-1.key'), randomBytes(32));
    await writeFile(join(dir, 'content-kek-3.key'), randomBytes(32));
    await writeFile(join(dir, 'khac.txt'), 'bỏ qua');
    expect((await KeyRing.load(dir)).current).toBe(3);
    await writeFile(join(dir, 'content-kek-4.key'), randomBytes(16));
    await expect(KeyRing.load(dir)).rejects.toThrow(ContentCryptoError);
  });
});
