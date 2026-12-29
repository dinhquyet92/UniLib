// Bài thử chia trang và vị trí ô của mẫu nhãn.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callLines, cellOrigin, paginate, perPage, TEMPLATES, templateOf } from '../../src/features/in-nhan/templates.ts';

const get = (id) => TEMPLATES.find((template) => template.id === id);

test('mọi mẫu nằm gọn trong trang', () => {
  for (const t of TEMPLATES) {
    const right = t.margin.left + t.cols * t.cell.w + (t.cols - 1) * t.gap.x;
    const bottom = t.margin.top + t.rows * t.cell.h + (t.rows - 1) * t.gap.y;
    assert.ok(Math.abs(right + t.margin.left - t.page.w) < 0.02 && Math.abs(bottom + t.margin.top - t.page.h) < 0.02, t.id);
  }
});

test('A4 65 ô: lề 4,67 và 10,7 mm, 13 hàng 5 cột', () => {
  const t = get('a4-65');
  assert.equal(perPage(t), 65);
  assert.deepEqual([t.margin.left, t.margin.top], [4.67, 10.7]);
  assert.deepEqual(cellOrigin(t, 1, 1, { x: 0, y: 0 }), { left: 4.67 + 38.1 + 2.54, top: 10.7 + 21.2 });
  assert.deepEqual(cellOrigin(t, 0, 0, { x: 0.5, y: -0.5 }), { left: 5.17, top: 10.2 });
});

test('vị trí bắt đầu bỏ các ô đã dùng và tràn sang tờ sau', () => {
  const t = get('a4-24');
  const pages = paginate(t, Array.from({ length: 30 }, (_, i) => i), 20);
  assert.equal(pages.length, 3); // bỏ 19 ô, còn 5 ô tờ đầu, 25 nhãn còn lại cần thêm 2 tờ (24 + 1)
  assert.equal(pages[0].filter(({ item }) => item !== null).length, 5);
  assert.equal(pages[0][19].item, 0);
  assert.equal(pages[0][18].item, null);
  assert.equal(pages[1][0].item, 5);
  assert.equal(pages[1].filter(({ item }) => item !== null).length, 24);
  assert.equal(pages[2][0].item, 29);
  assert.equal(pages.flat().filter(({ item }) => item !== null).length, 30);
});

test('cuộn bỏ qua vị trí bắt đầu, mỗi nhãn một trang; danh sách rỗng vẫn một trang', () => {
  const t = get('spine-30x40');
  assert.equal(paginate(t, ['a', 'b', 'c'], 9).length, 3);
  assert.equal(paginate(t, [], 1).length, 1);
  assert.equal(paginate(get('a4-65'), ['a'], 9999)[0].findIndex(({ item }) => item), 64); // ô cuối
});

test('mẫu theo loại; số gọi tách dòng', () => {
  assert.equal(templateOf('card-cr80', 'card').id, 'card-cr80');
  assert.equal(templateOf('card-cr80', 'item').kind, 'item');
  assert.equal(templateOf(null, 'card').id, 'card-cr80');
  assert.deepEqual(callLines('005.1 NGU'), ['005.1', 'NGU']);
  assert.deepEqual(callLines(null), []);
});
