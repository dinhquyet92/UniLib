import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { files, verifyScript } from '../../../scripts/db.mjs';
import { render } from '../../../scripts/gen-registry.mjs';
import { SHARED, sharedAmong } from '../../../scripts/kiem-tep-dung-chung.mjs';
import { ACCESS_RULE } from '../src/auth/access.js';
import { RoleRegistry } from '../src/auth/public.js';
import { findJobs } from '../src/jobs/background-job.js';

let app: NestFastifyApplication;
beforeAll(async () => {
  process.env.DATABASE_URL = inject('appUrl');
  process.env.OPENSEARCH_URL ??= 'http://127.0.0.1:9200'; // chỉ để có đủ việc nền, không gọi tới
  app = await (await import('../src/app.js')).createApp();
  await app.init();
});
afterAll(() => app.close());

it('Thư mục nào trong modules/ cũng được nạp vào ứng dụng', async () => {
  const { MANIFESTS } = await import('../src/modules.generated.js');
  const folders = (await readdir(new URL('../src/modules/', import.meta.url), { withFileTypes: true })).filter((f) => f.isDirectory()).map((f) => f.name);
  expect(Object.keys(MANIFESTS).sort()).toEqual(folders.sort());
  for (const manifest of Object.values(MANIFESTS)) expect(app.get(manifest.default, { strict: false })).toBeInstanceOf(manifest.default);
});

it('Thêm module chỉ cần thêm thư mục; thiếu manifest.ts hay đặt tên sai thì báo ngay', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unilib-registry-'));
  const add = async (name: string, file?: string) => {
    await mkdir(join(root, 'apps/api/src/modules', name), { recursive: true });
    if (file) await writeFile(join(root, 'apps/api/src/modules', name, file), '');
  };
  try {
    await add('catalog', 'manifest.ts');
    const before = render('api', root);
    await add('thu-nghiem', 'manifest.ts');
    const after = render('api', root);
    expect(before).not.toContain('thu-nghiem');
    expect(after).toContain(`from './modules/thu-nghiem/manifest.js'`);
    expect(after).toContain(`'thu-nghiem':`);
    await add('quen-khai');
    expect(() => render('api', root)).toThrow('Thiếu manifest.ts trong apps/api/src/modules/quen-khai');
    await rm(join(root, 'apps/api/src/modules/quen-khai'), { recursive: true });
    await add('Sai_Ten', 'manifest.ts');
    expect(() => render('api', root)).toThrow('Sai_Ten');
  } finally {
    await rm(root, { recursive: true });
  }
});

it('Vai trò nào dùng ở @Access cũng có module khai, nên quản trị trường cấp được', () => {
  const registry = app.get(RoleRegistry);
  const scanner = new MetadataScanner();
  const used = app.get(DiscoveryService, { strict: false }).getControllers().flatMap(({ instance, metatype }) => {
    const prototype = Object.getPrototypeOf(instance);
    return [metatype!, ...scanner.getAllMethodNames(prototype).map((name) => prototype[name])]
      .map((target) => Reflect.getMetadata(ACCESS_RULE, target))
      .flatMap((rule) => (typeof rule === 'object' && 'roles' in rule ? rule.roles : []) as string[]);
  });
  expect(used.length).toBeGreaterThan(5);
  expect([...new Set(used)].filter((role) => !registry.get(role))).toEqual([]);
  expect(registry.list().at(-1)?.role).toBe('tenant_admin');
});

it('Hai module cùng khai một vai trò thì không khởi động', () => {
  const role = { order: 1, label: 'x', perLibrary: false, about: 'x' };
  expect(() => new RoleRegistry([{ a: role }, { b: role, a: role }])).toThrow('"a"');
});

it('Worker tự thấy việc nền của các module', () => {
  const instances = app.get(DiscoveryService, { strict: false }).getProviders().map(({ instance }) => instance);
  const names = findJobs(instances).map(({ name }) => name);
  expect(names).toEqual(expect.arrayContaining([
    'Phân vùng nhật ký kiểm toán', 'Đóng phiên đọc và lượt mượn số hết hạn', 'Xoá tài khoản chưa khớp đã xử lý lâu', 'Cấp bù handle',
    'Chuyển đặt trước quá hạn lấy', 'Ẩn danh lượt mượn cũ', 'Chỉ mục tìm kiếm', 'Chỉ mục trang', 'Dọn tệp tải lên', 'Quét và cất tệp tải lên',
  ]));
});

it('Lược đồ: nạp theo số, trùng số hay thiếu tệp kiểm tra thì báo ngay', async () => {
  const root = await mkdtemp(join(tmpdir(), 'unilib-schema-'));
  const add = (path: string) => writeFile(join(root, path), '');
  try {
    await Promise.all(['schema', 'verify'].map((name) => mkdir(join(root, name))));
    for (const path of ['schema/99-bao-ve.sql', 'schema/00-tenancy.sql', 'verify/99-ranh-gioi.sql', 'verify/00-nen.sql']) await add(path);
    expect(files('schema', root).map((file) => basename(file))).toEqual(['00-tenancy.sql', '99-bao-ve.sql']);
    await add('schema/55-thong-bao.sql');
    expect(() => verifyScript([], root)).toThrow('55-thong-bao.sql');
    await add('verify/55-thong-bao.sql');
    expect(verifyScript(['55'], root)).toContain('55-thong-bao.sql');
    await add('schema/55-khac.sql');
    expect(() => files('schema', root)).toThrow('Số đã có tệp khác');
  } finally {
    await rm(root, { recursive: true });
  }
});

it('Danh sách tệp dùng chung: mẫu nào cũng còn trỏ tới tệp có thật, tệp của tính năng mới không bị nhắc', () => {
  const all = execFileSync('git', ['ls-files'], { cwd: new URL('../../..', import.meta.url), encoding: 'utf8' }).split('\n');
  expect(SHARED.filter(([pattern]) => !all.some((path) => pattern.test(path)))).toEqual([]);
  expect(sharedAmong([
    'apps/api/src/modules/thong-bao/manifest.ts', 'apps/api/src/modules/circulation/public/loans.ts', 'apps/admin/src/features/thong-bao/feature.ts',
    'apps/admin/test/tinh-nang/thong-bao.mjs', 'docs/database/schema/55-thong-bao.sql', 'docs/database/verify/55-thong-bao.sql', 'docs/dac-ta/thong-bao.md',
  ])).toEqual([]);
  expect(sharedAmong(['apps/api/src/app.ts']).map(({ path }) => path)).toEqual(['apps/api/src/app.ts']);
});
