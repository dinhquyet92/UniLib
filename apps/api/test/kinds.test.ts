import pg from 'pg';
import { expect, inject, it } from 'vitest';
import { KINDS } from '../src/modules/catalog/record-form.js';
import { KINDS as GROUPS } from '../src/modules/discovery/query.js';

// Thêm một loại tài liệu phải sửa ở nhiều nơi. Quên nơi nào thì bài này chỉ ra nơi đó.
const load = (path: string) => import(new URL(path, import.meta.url).href);

it('Loại tài liệu trong CSDL, biểu mẫu biên mục và bộ lọc tìm kiếm khớp nhau', async () => {
  const admin = new pg.Client({ connectionString: inject('adminUrl') });
  await admin.connect();
  const { rows } = await admin.query(
    `SELECT pg_get_constraintdef(oid) AS text FROM pg_constraint WHERE conname = 'instance_kind_check'`);
  await admin.end();
  const allowed = [...rows[0].text.matchAll(/'(\w+)'/g)].map(([, kind]) => kind).sort();
  expect(allowed).toContain('learning_object');
  expect([...KINDS].sort()).toEqual(allowed);
  expect(Object.values(GROUPS).flat().sort()).toEqual(allowed);
});

it('Mọi loại và mọi nhóm lọc đều có nhãn tiếng Việt riêng ở cổng bạn đọc và ứng dụng thủ thư', async () => {
  const web = await load('../../web/src/lib/labels.ts');
  const admin = await load('../../admin/src/lib/cataloging.ts');
  expect(Object.keys(admin.KINDS).sort()).toEqual([...KINDS].sort());
  for (const kind of KINDS) {
    expect(web.kindLabel(kind), kind).toBe(admin.KINDS[kind]);
    expect(web.kindLabel(kind), kind).not.toBe(web.kindLabel('khong-co'));
  }
  expect(new Set(Object.values(admin.KINDS)).size).toBe(KINDS.length);
  expect(Object.keys(web.KIND_GROUPS).sort()).toEqual(Object.keys(GROUPS).sort());
});
