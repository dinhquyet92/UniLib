// Bài thử QR: so ma trận với vector do gói `qrcode` (node-qrcode, MIT, độc lập với gói ta dùng) sinh ra, mức M.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { qrMatrix, qrPath, qrRows } from '../../src/lib/nhan/qr.ts';

const { ref, golden } = JSON.parse(readFileSync(new URL('./qr-vectors.json', import.meta.url), 'utf8'));

test('khớp từng ô với gói `qrcode` (cùng nội dung, cùng kiểu, mức M)', () => {
  assert.deepEqual(qrRows(qrMatrix('TV-000101')), ref.rows);
});

// Nội dung cho phép gói `qrcode` và gói ta chọn mặt nạ khác nhau (cả hai hợp lệ): giữ ma trận đã được bộ giải mã jsQR (MIT) đọc lại đúng
// nội dung lúc tạo vector, để phát hiện thay đổi ngoài ý muốn; thêm kiểm cấu trúc bên dưới.
for (const [text, rows] of Object.entries(golden)) {
  test(`ma trận không đổi: ${text.slice(0, 30)}`, () => assert.deepEqual(qrRows(qrMatrix(text)), rows));
  test(`thông tin định dạng hợp lệ, mức M: ${text.slice(0, 30)}`, () => {
    const m = qrMatrix(text);
    const at = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
    const raw = at.reduce((value, [r, c]) => (value << 1) | (m[r][c] ? 1 : 0), 0) ^ 0x5412;
    let rest = raw; // phần dư BCH(15,5) với đa thức 0x537 phải bằng 0
    for (let bit = 14; bit >= 10; bit--) if (rest & (1 << bit)) rest ^= 0x537 << (bit - 10);
    assert.equal(rest, 0);
    assert.equal(raw >> 13, 0b00, 'mức sửa lỗi M có chỉ báo 00');
  });
}

test('họa tiết định vị: ba góc có khung 7×7 và đường đường thời gian xen kẽ', () => {
  const m = qrMatrix('SV2026001');
  for (const [r, c] of [[0, 0], [0, m.length - 7], [m.length - 7, 0]]) {
    for (let i = 0; i < 7; i++) assert.ok(m[r][c + i] && m[r + 6][c + i] && m[r + i][c] && m[r + i][c + 6]);
    assert.ok(m[r + 3][c + 3]);
  }
  for (let i = 8; i < m.length - 8; i++) assert.equal(m[6][i], i % 2 === 0);
});

test('đường vẽ phủ đúng số ô đen; nội dung trống bị từ chối', () => {
  const m = qrMatrix('TV-000101');
  const dark = m.flat().filter(Boolean).length;
  const area = [...qrPath(m).matchAll(/h(\d+)v1/g)].reduce((sum, [, w]) => sum + Number(w), 0);
  assert.equal(area, dark);
  assert.throws(() => qrMatrix(''));
});
