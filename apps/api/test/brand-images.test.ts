import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { BrandImages } from '../src/modules/settings/brand-images.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

// Ảnh nhận diện (docs/09, mục 9.4). PostgreSQL, ClamAV và bộ xử lý cách ly đều là bản thật.
const IMAGE = process.env.TEST_FILE_PROCESSOR_IMAGE ?? 'unilib/file-processor:dev';
const RUNTIME = process.env.FILE_PROCESSOR_RUNTIME ?? 'docker';
const SVG = Buffer.from(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="900" height="300">
  <script>alert(1)</script><image href="file:///etc/passwd" width="10" height="10"/><rect width="900" height="300" fill="#6b1426"/></svg>`);

interface User { readonly school: School; readonly token: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let boss: User;
let bossB: User;
let cataloger: User;

async function makeUser(school: School, role: string): Promise<User> {
  const sub = randomUUID();
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người thử') RETURNING id`, [school.id, sub]);
  await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, rows[0].id, role]);
  return { school, token: await idp.accessToken(sub, `admin-${school.slug}`) };
}
async function call(who: User | School, method: 'GET' | 'POST' | 'PUT', path: string, body?: object) {
  const [school, token] = 'token' in who ? [who.school, who.token] : [who, null];
  const reply = await app.inject({
    method, url: `/v1/${path}`,
    headers: { host: school.host, ...(token && { authorization: `Bearer ${token}` }), ...(Buffer.isBuffer(body) && { 'content-type': 'application/octet-stream' }) },
    ...(body && { payload: body }),
  });
  return { status: reply.statusCode, type: String(reply.headers['content-type']), raw: reply.rawPayload, body: /json/.test(String(reply.headers['content-type'])) ? reply.json() : null };
}
const work = (school: School) => app.get(TenantContext).run(school, () => app.get(BrandImages, { strict: false }).next(new AbortController().signal));
async function drawn(kind: string, data: Buffer) {
  const sent = await call(boss, 'POST', `settings/brand/images/${kind}`, data);
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  await work(a);
  return (await call(boss, 'GET', `settings/brand/images/${sent.body.id}`)).body as { id: string; state: string; problem: string | null };
}

beforeAll(async () => {
  execFileSync(RUNTIME, ['image', 'inspect', IMAGE], { stdio: 'ignore' });
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'img'), await createSchool(admin, 'imh')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' }]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: 'k'.repeat(40), FILE_PROCESSOR_IMAGE: IMAGE, FILE_PROCESSOR_RUNTIME: RUNTIME });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  [boss, bossB, cataloger] = [await makeUser(a, 'tenant_admin'), await makeUser(b, 'tenant_admin'), await makeUser(a, 'cataloger')];
}, 120_000);
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  for (const name of ['FILE_PROCESSOR_IMAGE', 'FILE_PROCESSOR_RUNTIME']) delete process.env[name];
});

describe('Ảnh nhận diện', () => {
  it('SVG được vẽ lại thành PNG đúng cỡ; công bố xong khách xem được; sửa tên sau đó không mất ảnh', async () => {
    const logo = await drawn('logo', SVG);
    expect(logo).toMatchObject({ state: 'done', problem: null });
    const content = await call(boss, 'GET', `settings/brand/images/${logo.id}/content`);
    expect(content.type).toBe('image/png');
    expect([content.raw.readUInt32BE(16), content.raw.readUInt32BE(20)]).toEqual([600, 200]);
    expect((await admin.query('SELECT source FROM platform.brand_image WHERE id = $1', [logo.id])).rows[0].source).toBeNull();
    expect((await call(a, 'GET', `brand/images/${logo.id}`)).status).toBe(404); // chưa công bố

    const set = await call(boss, 'PUT', 'settings/brand/draft/images', { kind: 'logo', imageId: logo.id });
    expect(set.body.draft.images).toEqual({ logo: logo.id, favicon: null, hero: null });
    expect((await call(boss, 'POST', 'settings/brand/publish', { version: set.body.draft.version })).status).toBe(200);
    expect((await call(a, 'GET', 'brand')).body.logo).toBe(logo.id);
    expect((await call(a, 'GET', `brand/images/${logo.id}`)).type).toBe('image/png');
    expect((await call(b, 'GET', `brand/images/${logo.id}`)).status).toBe(404);

    const published = (await call(boss, 'GET', 'settings/brand')).body.published;
    const renamed = await call(boss, 'PUT', 'settings/brand/draft', { ...published, basedOn: null, libraryName: { vi: 'Thư viện mới' } });
    expect(renamed.body.draft.images.logo).toBe(logo.id);
  });

  it('Ảnh trang chủ thành WebP; tệp giả, tệp hỏng, sai vai trò, trường khác đều bị chặn', async () => {
    const hero = await drawn('hero', SVG);
    expect((await call(boss, 'GET', `settings/brand/images/${hero.id}/content`)).type).toBe('image/webp');
    expect((await call(boss, 'POST', 'settings/brand/images/logo', Buffer.from('MZ không phải ảnh'))).status).toBe(422);
    const broken = await drawn('logo', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('hỏng')]));
    expect(broken).toMatchObject({ state: 'rejected', problem: expect.any(String) });
    expect((await call(boss, 'PUT', 'settings/brand/draft/images', { kind: 'logo', imageId: broken.id })).status).toBe(422);
    expect((await call(boss, 'PUT', 'settings/brand/draft/images', { kind: 'logo', imageId: hero.id })).status).toBe(422);
    expect((await call(cataloger, 'POST', 'settings/brand/images/logo', SVG)).status).toBe(403);
    expect((await call(bossB, 'GET', `settings/brand/images/${hero.id}`)).status).toBe(404);
    expect((await call(bossB, 'PUT', 'settings/brand/draft/images', { kind: 'hero', imageId: hero.id })).status).toBe(422);
  });
});
