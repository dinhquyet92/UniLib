import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { Database } from '../src/database/database.js';
import { PlatformDirectory } from '../src/tenancy/platform-directory.js';
import { TenancyModule } from '../src/tenancy/tenancy.module.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { renderCaddyfile } from '../src/van-hanh/proxy-config.js';
import { initSecrets } from '../src/van-hanh/secrets.js';
import { activateTenant, addAdmin, checkTenant, closeTenant, createTenant, type CreateOptions, type Deps, setSuspended } from '../src/van-hanh/tenant-commands.js';
import { checkHost, checkSlug, UsageError } from '../src/van-hanh/tenant-names.js';
import { randomBytes } from 'node:crypto';

let admin: pg.Pool;
let platform: pg.Pool;
let app: INestApplicationContext;
let deps: Deps;
let dir: string;
const lines: string[] = [];
const provisioned: string[] = [];
const suffix = randomBytes(3).toString('hex');
const LOGIN = { issuer: 'https://idp.example', web_client_id: 'web', code_claim: 'ma_sv' } as const;
const options = (slug: string, extra: Partial<CreateOptions> = {}): CreateOptions =>
  ({ slug, name: `Trường ${slug}`, host: `lib.${slug}.example`, handlePrefix: null, ...extra });

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  const role = `plat_${suffix}`;
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'p' IN ROLE unilib_platform`);
  const url = new URL(inject('adminUrl'));
  url.username = role;
  url.password = 'p';
  platform = new pg.Pool({ connectionString: url.href, max: 2 });
  process.env.DATABASE_URL = inject('workerUrl');
  app = await NestFactory.createApplicationContext(TenancyModule, { logger: ['error'], abortOnError: false });
  dir = await mkdtemp(join(tmpdir(), 'unilib-admin-'));
  deps = {
    directory: new PlatformDirectory(platform), db: app.get(Database), context: app.get(TenantContext), secretsDir: dir,
    provisionStorage: async (slug) => { provisioned.push(slug); }, log: (line) => lines.push(line),
  };
});
afterAll(async () => {
  await app?.close();
  await platform?.end();
  await admin?.end();
  await rm(dir, { recursive: true, force: true });
});

const status = async (slug: string) => (await admin.query('SELECT status FROM tenancy.tenant WHERE slug = $1', [slug])).rows[0]?.status;
const count = async (text: string, ...values: unknown[]) => Number((await admin.query(text, values)).rows[0].n);

it('Tạo trường đủ: danh bạ, bốn tên miền, nhận diện, đăng nhập, quản trị, nhật ký; rồi chạy lại không đổi gì', async () => {
  const slug = `ta${suffix}`;
  const opts = options(slug, { login: LOGIN, admin: { code: 'QT001', name: 'Quản trị' } });
  await createTenant(deps, opts);
  expect(await status(slug)).toBe('active');
  expect(await count(`SELECT count(*) AS n FROM tenancy.domain d JOIN tenancy.tenant t ON t.id = d.tenant_id WHERE t.slug = $1 AND d.verified_at IS NOT NULL`, slug)).toBe(4);
  expect(await count(`SELECT count(*) AS n FROM platform.brand b JOIN tenancy.tenant t ON t.id = b.tenant_id WHERE t.slug = $1`, slug)).toBe(1);
  expect(await count(`SELECT count(*) AS n FROM tenancy.integration i JOIN tenancy.tenant t ON t.id = i.tenant_id WHERE t.slug = $1 AND kind = 'oidc'`, slug)).toBe(1);
  expect(await count(`SELECT count(*) AS n FROM iam.role_grant r JOIN tenancy.tenant t ON t.id = r.tenant_id WHERE t.slug = $1 AND role = 'tenant_admin' AND library_id IS NULL`, slug)).toBe(1);
  expect(await count(`SELECT count(*) AS n FROM platform.audit_log a JOIN tenancy.tenant t ON t.id = a.tenant_id WHERE t.slug = $1 AND action = 'tenancy.tenant.created'`, slug)).toBe(1);
  expect((await stat(join(dir, slug, 'webhook-key'))).mode & 0o777).toBe(0o600);
  const before = await readFile(join(dir, slug, 'webhook-key'), 'utf8');

  await createTenant(deps, opts); // lần hai
  expect(await count(`SELECT count(*) AS n FROM tenancy.tenant WHERE slug = $1`, slug)).toBe(1);
  expect(await count(`SELECT count(*) AS n FROM iam.person p JOIN tenancy.tenant t ON t.id = p.tenant_id WHERE t.slug = $1`, slug)).toBe(1);
  expect(await count(`SELECT count(*) AS n FROM platform.brand b JOIN tenancy.tenant t ON t.id = b.tenant_id WHERE t.slug = $1`, slug)).toBe(1);
  expect(await readFile(join(dir, slug, 'webhook-key'), 'utf8')).toBe(before); // không ghi đè khoá
  expect(provisioned.filter((s) => s === slug)).toHaveLength(2); // provisionTenant tự chạy lại được
  const rows = await checkTenant(deps, slug);
  expect(rows.find((r) => r.item === 'cấu hình đăng nhập')?.ok).toBe(true);
  expect(rows.find((r) => r.item === 'có tenant_admin')?.ok).toBe(true);
});

it('Thiếu đăng nhập hoặc quản trị thì chưa kích hoạt; bổ sung rồi activate', async () => {
  const slug = `tb${suffix}`;
  await createTenant(deps, options(slug));
  expect(await status(slug)).toBe('provisioning');
  expect(lines.some((l) => l.includes('CHƯA kích hoạt') && l.includes('cấu hình đăng nhập và quản trị trường'))).toBe(true);
  await expect(activateTenant(deps, slug, false)).rejects.toThrow('thiếu cấu hình đăng nhập');
  await createTenant(deps, options(slug, { login: LOGIN })); // chạy lại có đăng nhập, vẫn thiếu quản trị
  expect(await status(slug)).toBe('provisioning');
  await addAdmin(deps, slug, 'QT002', 'Quản trị 2');
  await activateTenant(deps, slug, false);
  expect(await status(slug)).toBe('active');
});

it('Tên miền đã thuộc trường khác: báo rõ trường nào, không tạo dở', async () => {
  const slug = `tc${suffix}`;
  await expect(createTenant(deps, { ...options(slug), host: `lib.ta${suffix}.example` })).rejects.toThrow(`đã thuộc trường "ta${suffix}"`);
  expect(await status(slug)).toBe('provisioning'); // đã có dòng trường nhưng chưa bao giờ phục vụ
  expect(await count(`SELECT count(*) AS n FROM tenancy.domain d JOIN tenancy.tenant t ON t.id = d.tenant_id WHERE t.slug = $1`, slug)).toBe(0);
});

it('Mã đã có với tên khác: từ chối, không ghi đè', async () => {
  await expect(createTenant(deps, { ...options(`ta${suffix}`), name: 'Tên khác' })).rejects.toThrow('Không ghi đè');
});

it('Tạm dừng và tiếp tục: chỉ đúng chiều; trường tạm dừng không còn được tra ra', async () => {
  const slug = `ta${suffix}`;
  await setSuspended(deps, slug, true);
  expect(await status(slug)).toBe('suspended');
  expect(await count(`SELECT count(*) AS n FROM tenancy.resolve($1)`, `lib.${slug}.example`)).toBe(0);
  await expect(setSuspended(deps, slug, true)).rejects.toThrow('chỉ tạm dừng được trường đang active');
  await setSuspended(deps, slug, false);
  expect(await status(slug)).toBe('active');
  await expect(setSuspended(deps, `tc${suffix}`, true)).rejects.toThrow(); // provisioning không tạm dừng được
});

it('Đóng trường: sang closing có closing_at; không đóng được trường provisioning', async () => {
  const slug = `td${suffix}`;
  await createTenant(deps, options(slug, { login: LOGIN, admin: { code: 'QT', name: 'QT' } }));
  await closeTenant(deps, slug);
  expect((await admin.query('SELECT status, closing_at IS NOT NULL AS c FROM tenancy.tenant WHERE slug = $1', [slug])).rows[0]).toEqual({ status: 'closing', c: true });
  await expect(closeTenant(deps, `tc${suffix}`)).rejects.toThrow('chỉ đóng được trường active hoặc suspended');
});

it('Tài khoản nền tảng không đọc được dữ liệu nghiệp vụ của trường', async () => {
  await expect(platform.query('SELECT 1 FROM iam.person LIMIT 1')).rejects.toMatchObject({ code: '42501' });
  await expect(platform.query('SELECT 1 FROM tenancy.integration LIMIT 1')).rejects.toMatchObject({ code: '42501' });
});

it('Chạy thử (--thu) không ghi gì', async () => {
  const slug = `te${suffix}`;
  await createTenant(deps, { ...options(slug), dryRun: true });
  expect(await status(slug)).toBeUndefined();
});

it('init-secrets không ghi đè khoá đã có, tệp mode 0600', async () => {
  const folder = join(dir, 'chu');
  expect((await initSecrets(folder)).map((r) => r.result)).toEqual(['đã tạo', 'đã tạo', 'đã tạo', 'đã tạo', 'đã tạo']);
  const kek = await readFile(join(folder, 'content-kek-1.key'));
  expect(kek).toHaveLength(32);
  expect((await stat(join(folder, 'content-kek-1.key'))).mode & 0o777).toBe(0o600);
  expect((await initSecrets(folder)).map((r) => r.result)).toEqual(['đã có', 'đã có', 'đã có', 'đã có', 'đã có']);
  expect((await readFile(join(folder, 'content-kek-1.key'))).equals(kek)).toBe(true);
});

it('Caddyfile chỉ có tên miền đã xác minh của trường hoạt động; kho chia đường và chặn phần còn lại', async () => {
  const sites = (await deps.directory.list()).filter((t) => t.slug === `ta${suffix}`);
  const text = renderCaddyfile(sites);
  expect(text).toContain(`kho.lib.ta${suffix}.example {`);
  expect(text).toContain('reverse_proxy media-gateway:3000');
  expect(text).toContain('respond 404');
  expect(text).toContain('/v1/sushi/r51/*'); // bên thu thập SUSHI gọi từ ngoài, cùng tên miền kho
  expect(renderCaddyfile([{ slug: 'x', domains: [{ domain: 'a.example', app: 'web', verified: false }] }])).not.toContain('a.example {');
});

it('Kiểm tên đầu vào', () => {
  expect(() => checkSlug('Truong 1')).toThrow(UsageError);
  expect(() => checkHost('http://x')).toThrow(UsageError);
  expect(checkSlug('hust')).toBe('hust');
});
