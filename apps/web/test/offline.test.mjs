// Quy tắc thuần và khuôn khối của đọc offline. Chạy: node --test test/offline.test.mjs (Node 22.18+ đọc được .ts).
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { decryptBlock } from '../src/lib/offline/block.ts';
import { aad, choicesUpTo, DAY_MS, effectiveLimit, isStale, MB, pickEvictions } from '../src/lib/offline/policy.ts';

// Cổng media (packages/storage, cache-crypto) mã hoá bằng node:crypto; trình duyệt giải bằng WebCrypto. Hai bên phải khớp.
function gatewayEncrypt(key, plain, aadText) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aadText));
  return Buffer.concat([Buffer.from([1]), nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}
const toKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
const ab = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);

test('khối do cổng mã hoá, trình duyệt giải được; sai AAD hay sửa một byte thì hỏng', async () => {
  const raw = randomBytes(32);
  const key = await toKey(raw);
  const plain = Buffer.from('RIFF....WEBPanh trang');
  const text = aad('file-1', 7, 'dev-1');
  const block = gatewayEncrypt(raw, plain, text);
  assert.deepEqual(Buffer.from(await decryptBlock(key, ab(block), text)), plain);
  assert.equal(await decryptBlock(key, ab(block), aad('file-1', 8, 'dev-1')), null, 'nhầm trang');
  assert.equal(await decryptBlock(key, ab(block), aad('file-2', 7, 'dev-1')), null, 'nhầm tệp');
  assert.equal(await decryptBlock(key, ab(block), aad('file-1', 7, 'dev-2')), null, 'nhầm máy');
  const bent = Buffer.from(block);
  bent[40] ^= 1;
  assert.equal(await decryptBlock(key, ab(bent), text), null, 'sửa một byte');
  assert.equal(await decryptBlock(await toKey(randomBytes(32)), ab(block), text), null, 'khoá khác');
  assert.equal(await decryptBlock(key, ab(Buffer.from([2, ...block.subarray(1)])), text), null, 'sai phiên bản khuôn');
  assert.equal(await decryptBlock(key, new ArrayBuffer(10), text), null, 'quá ngắn');
});

test('quá 30 ngày không gặp mạng thì coi là cũ', () => {
  const now = 100 * DAY_MS;
  assert.equal(isStale(undefined, now), false);
  assert.equal(isStale(now - 29 * DAY_MS, now), false);
  assert.equal(isStale(now - 31 * DAY_MS, now), true);
});

test('mức hiệu lực là nhỏ nhất của mức chọn, trần trường và chỗ trình duyệt còn cho', () => {
  assert.equal(effectiveLimit(300, 2048, null, 0), 300 * MB);
  assert.equal(effectiveLimit(1024, 500, null, 0), 500 * MB, 'trần của trường');
  // Trình duyệt chỉ còn 120 MB trống (trừ 50 MB chừa lại) và đệm đang giữ 40 MB: tối đa 110 MB.
  assert.equal(effectiveLimit(300, 2048, { usage: 880 * MB, quota: 1000 * MB }, 40 * MB), 110 * MB);
  assert.equal(effectiveLimit(300, 2048, { usage: 999 * MB, quota: 1000 * MB }, 0), 0);
});

test('các mức chọn không vượt trần của trường', () => {
  assert.deepEqual(choicesUpTo(2048), [100, 300, 1024, 2048]);
  assert.deepEqual(choicesUpTo(500), [100, 300]);
  assert.deepEqual(choicesUpTo(50), [100], 'luôn còn mức nhỏ nhất');
});

test('đầy thì xoá nguyên cuốn lâu không đọc nhất, giữ cuốn đang mở', () => {
  const book = (fileId, mb, lastRead) => ({ fileId, title: fileId, bytes: mb * MB, pages: 10, lastRead });
  const books = [book('a', 100, 3), book('b', 100, 1), book('c', 100, 2), book('hien-tai', 50, 0)];
  assert.deepEqual(pickEvictions(books, 'hien-tai', 400 * MB, 10 * MB), []);
  assert.deepEqual(pickEvictions(books, 'hien-tai', 400 * MB, 80 * MB), ['b'], 'cuốn đọc lâu nhất đi trước, kể cả khi cuốn đang mở còn cũ hơn');
  assert.deepEqual(pickEvictions(books, 'hien-tai', 400 * MB, 180 * MB), ['b', 'c']);
  assert.equal(pickEvictions(books, 'hien-tai', 100 * MB, 80 * MB), null, 'xoá hết cuốn khác vẫn không đủ');
});
