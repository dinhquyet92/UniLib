import { generateKeyPairSync, randomBytes, randomUUID, sign as cryptoSign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { decryptCacheBlock, KeyRing, ObjectStorage, provisionTenant } from '@unilib/storage';
import { TestIdp } from '@unilib/test-idp';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type {} from '../../api/test/global-setup.js'; // kiểu của inject()
import { createApp } from '../../api/src/app.js';
import { ReadSessions } from '../../api/src/modules/access/public.js';
import { UsageSink } from '../../api/src/modules/analytics/public/usage.js';
import { Ingestion, Uploads } from '../../api/src/modules/repository/public.js';
import { TenantContext } from '../../api/src/tenancy/tenant-context.js';
import { makePdf } from '../../api/test/pdf.mjs';
import { createSchool, type School } from '../../api/test/schools.js';
import { createGateway } from '../src/app.js';
import { parseRange } from '../src/range.js';
import { type SeededPages, seedPages } from './pages-fixture.js';

// API, cổng phát tệp, PostgreSQL, SeaweedFS và ClamAV đều là bản thật.
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const KEY = 'k'.repeat(40);
const PAGES = 10;
const BURST = 12;
const pdf = makePdf({ pages: PAGES, padding: 30_000 });
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-kho-'));

let admin: pg.Pool;
let app: NestFastifyApplication;
let gateway: FastifyInstance;
let gatewayPort: number;
let idp: TestIdp;
let a: School;
let b: School;

interface Person { id: string; token: string }
async function person(school: School, kinds: string[] = ['undergraduate']): Promise<Person> {
  const sub = randomUUID();
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, idp_subject, full_name) VALUES ($1, $2, 'Nguyễn Văn Bí Mật') RETURNING id`, [school.id, sub]);
  for (const kind of kinds)
    await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, $3, '[2020-01-01,)')`, [school.id, rows[0].id, kind]);
  return { id: rows[0].id, token: await idp.accessToken(sub, `web-${school.slug}`) };
}

interface Policy { noPages?: boolean; level: string; offline?: boolean; limit?: number; download?: boolean; valid?: string; embargo?: string; affiliations?: string[]; onsite?: boolean; courses?: string[] }
/** Tài liệu số mới, dùng chung một tệp đã nạp thật để bài thử chạy nhanh. */
async function document(school: School, policy: Policy, shared = files.get(school.id)!): Promise<string> {
  const { rows } = await admin.query(
    `WITH i AS (INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, 'book', 'Đại số "nâng cao"', 'public', now()) RETURNING id),
          o AS (INSERT INTO repository.digital_object (tenant_id, instance_id, label) SELECT $1, id, 'Toàn văn' FROM i RETURNING id),
          l AS (INSERT INTO access.licence (tenant_id, name, basis, valid, concurrent_limit, allow_download)
                VALUES ($1, 'x', 'author_grant', $2, $3, $4) RETURNING id)
     SELECT o.id AS object, l.id AS licence FROM o, l`,
    [school.id, policy.valid ?? '[2020-01-01,)', policy.limit ?? null, policy.download ?? false]);
  const { object, licence } = rows[0];
  await admin.query(
    `INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, embargo_until, affiliations, onsite_only, course_ids, offline_allowed)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid[], $9)`,
    [school.id, object, licence, policy.level, policy.embargo ?? null, policy.affiliations ?? null, policy.onsite ?? false, policy.courses ?? null, policy.offline ?? false]);
  const key = `${object}/1/reading`;
  await worker.put(school.slug, 'serving', key, shared, shared.length, 'application/pdf');
  await admin.query(
    `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, page_count, scan_status)
     VALUES ($1, $2, 1, 'reading', $3, 'application/pdf', $4, sha256('x'), $5, 'clean')`, [school.id, object, key, shared.length, PAGES]);
  // Tài liệu được bảo vệ chỉ phát ảnh trang, nên dựng sẵn như worker sẽ làm.
  const guarded = ['read_online', 'controlled_loan'].includes(policy.level) || (policy.level === 'authenticated' && !policy.download);
  if (guarded && !policy.noPages) seeded.set(object, await seedPages(admin, worker, ring, school, object));
  return object;
}
const files = new Map<string, Buffer>();
const seeded = new Map<string, SeededPages>();
let worker: ObjectStorage;
let ring: KeyRing;

const api = async (school: School, path: string, body?: object, who?: Person, headers: Record<string, string> = {}) => {
  const reply = await app.inject({
    method: body ? 'POST' : 'GET', url: path, ...(body && { payload: body }),
    headers: { host: school.host, ...(who && { authorization: `Bearer ${who.token}` }), ...headers },
  });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
};
const start = async (school: School, objectId: string, who?: Person, headers = {}) => (await api(school, '/v1/read-sessions', { objectId }, who, headers)).body;

interface Reply { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; reason?: string }
/** Gọi cổng phát tệp như trình duyệt đang mở cổng của trường. */
function media(school: School, path: string, options: { ticket?: string; cookie?: string; range?: string; form?: string; json?: object; origin?: string | null; method?: string } = {}): Promise<Reply> {
  const { ticket, cookie, range, form, origin = `http://${school.host}` } = options;
  const json = options.json && JSON.stringify(options.json);
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      port: gatewayPort, host: '127.0.0.1', path, method: options.method ?? (path === '/v1/content' || path.startsWith('/v1/page/') ? 'GET' : 'POST'),
      headers: {
        host: `media.${school.host}:${gatewayPort}`, ...(origin && { origin }), ...(ticket && { authorization: `Bearer ${ticket}` }),
        ...(cookie && { cookie }), ...(range && { range }), ...(form && { 'content-type': 'application/x-www-form-urlencoded', 'content-length': form.length }),
        ...(json && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) }),
      },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (c: Buffer) => chunks.push(c)).on('error', reject).on('end', () => {
        const body = Buffer.concat(chunks);
        let reason: string | undefined;
        try { reason = JSON.parse(body.toString()).reason; } catch { /* nội dung tệp */ }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body, ...(reason && { reason }) });
      });
    });
    request.on('error', reject).end(form ?? json);
  });
}
/** Mở đủ các bước: xin vé, gắn trình duyệt. */
async function read(school: School, objectId: string, who?: Person) {
  const opened = await start(school, objectId, who);
  expect(opened.allow, JSON.stringify(opened)).toBe(true);
  const ticket = opened.session.ticket as string;
  const reply = await media(school, '/v1/open', { ticket });
  expect(reply.status, reply.body.toString()).toBe(200);
  const cookie = String(reply.headers['set-cookie']).split(';')[0] as string;
  return {
    ticket, cookie, get: (range: string) => media(school, '/v1/content', { ticket, cookie, range }),
    page: (n: number | string) => media(school, `/v1/page/${n}`, { ticket, cookie }),
  };
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'ma'), await createSchool(admin, 'mb')];
  for (const school of [a, b]) {
    for (const name of ['media', 'repo'])
      await admin.query('INSERT INTO tenancy.domain VALUES ($1, $2, $3, true, now())', [`${name}.${school.host}`, school.id, name]);
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`,
      [school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, code_claim: 'student_code' }]);
    await provisionTenant(school.slug, { endpoint: S3, admin: S3_ADMIN, secretsDir, retentionDays: 1 });
    files.set(school.id, pdf);
  }
  await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'offline_reading', true)`, [a.id]);
  writeFileSync(join(secretsDir, 'content-kek-1.key'), randomBytes(32));
  writeFileSync(join(secretsDir, 'content-cache-1.key'), randomBytes(32));
  ring = await KeyRing.load(secretsDir);
  Object.assign(process.env, {
    DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: KEY, READ_PAGES_PER_HOUR: '20', READ_BURST_PAGES: String(BURST), TRUSTED_PROXIES: '127.0.0.1',
    S3_ENDPOINT: S3, SECRETS_DIR: secretsDir,
  });
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  gateway = createGateway({ apiUrl: `http://127.0.0.1:${port}`, apiKey: KEY, s3Endpoint: S3, secretsDir, allowHttp: true });
  await gateway.listen({ port: 0, host: '127.0.0.1' });
  gatewayPort = (gateway.server.address() as AddressInfo).port;
  worker = new ObjectStorage(S3, secretsDir, 'worker');
});
afterAll(async () => {
  await gateway?.close();
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  rmSync(secretsDir, { recursive: true });
});
beforeEach(() => admin.query('DELETE FROM access.read_usage'));

const inSchool = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);

describe('Dải byte', () => {
  it('Đọc header Range', () => {
    expect(parseRange('bytes=0-9', 100)).toEqual([0, 9]);
    expect(parseRange('bytes=90-', 100)).toEqual([90, 99]);
    expect(parseRange('bytes=-5', 100)).toEqual([95, 99]);
    expect(parseRange('bytes=95-500', 100)).toEqual([95, 99]);
    for (const bad of ['bytes=100-', 'bytes=9-5', 'bytes=-', 'bytes=0-1,5-6', 'bytes=-0']) expect(parseRange(bad, 100), bad).toBe('invalid');
    expect(parseRange(undefined, 100)).toBeNull();
  });
});

// Tệp xấu, máy quét hỏng, đứt giữa chừng: xem apps/api/test/upload.test.ts.
describe('Nạp tệp', () => {
  const ingest = (target: { instanceId: string } | { objectId: string }, content: Buffer) => inSchool(a, async () => {
    const uploads = app.get(Uploads, { strict: false });
    const policy = { level: 'open', basis: 'open_licence', licenceName: 'x' };
    const { id, objectId } = await uploads.begin(target, { fileName: 'x.pdf', size: content.length, label: 'Toàn văn', policy }, null);
    await uploads.receive(id, 1, content, null);
    await uploads.finish(id, null);
    await app.get(Ingestion, { strict: false }).next(new AbortController().signal, id);
    expect((await uploads.get(id, null)).state).toBe('done');
    return { objectId };
  });

  it('Tệp sạch: đọc lại đúng từng byte qua cổng phát tệp; thêm phiên bản thì người đang đọc giữ tệp cũ', async () => {
    const file = await ingest({ instanceId: a.instanceId }, pdf);
    const reader = await read(a, file.objectId);
    const parts: Buffer[] = [];
    for (let at = 0; at < pdf.length; at += 65_536) {
      const reply = await reader.get(`bytes=${at}-${at + 65_535}`);
      expect(reply.status).toBe(206);
      parts.push(reply.body);
    }
    expect(Buffer.concat(parts).equals(pdf)).toBe(true);

    const newer = makePdf({ pages: 2 });
    await ingest(file, newer);
    expect((await reader.get('bytes=0-9')).headers['content-range']).toBe(`bytes 0-9/${pdf.length}`);
    expect((await (await read(a, file.objectId)).get('bytes=0-9')).headers['content-range']).toBe(`bytes 0-9/${newer.length}`);
  });

  it('Khoá của cổng phát tệp chỉ đọc được bản đọc của đúng trường mình', async () => {
    const as = new ObjectStorage(S3, secretsDir, 'media');
    await worker.put(a.slug, 'serving', 'thu', Buffer.from('x'), 1, 'text/plain');
    await worker.put(a.slug, 'originals', 'thu', Buffer.from('x'), 1, 'text/plain');
    expect((await as.get(a.slug, 'serving', 'thu')).length).toBe(1);
    await expect(as.get(a.slug, 'originals', 'thu')).rejects.toThrow(/denied/i);
    await expect(as.put(a.slug, 'serving', 'moi', Buffer.from('x'), 1, 'text/plain')).rejects.toThrow(/denied/i);
    const { readFileSync, mkdirSync, writeFileSync } = await import('node:fs');
    const mixed = mkdtempSync(join(tmpdir(), 'unilib-kho-'));
    mkdirSync(join(mixed, a.slug)); // khoá của trường B, bucket của trường A
    writeFileSync(join(mixed, a.slug, 's3-media'), readFileSync(join(secretsDir, b.slug, 's3-media')));
    await expect(new ObjectStorage(S3, mixed, 'media').get(a.slug, 'serving', 'thu')).rejects.toThrow(/denied/i);
    rmSync(mixed, { recursive: true });
  });
});

describe('Vé đọc', () => {
  it('Đọc theo dải, có header chặn chạy và lưu; không lộ kho, họ tên', async () => {
    const who = await person(a);
    const object = await document(a, { level: 'authenticated', download: true });
    const opened = await start(a, object, who);
    expect(opened).toMatchObject({ allow: true, download: true, watermark: true, session: { expiresInSeconds: 300, mode: 'pdf' } });
    for (const key of ['pages', 'sizes', 'outline']) expect(opened.session).not.toHaveProperty(key);
    expect(opened.session.watermarkCode).toBe(`BD-${who.id.slice(-8).toUpperCase()}`);
    expect(JSON.stringify(opened)).not.toMatch(/Bí Mật|8333|reading\b.*\/1\/|serving/);
    const reader = await read(a, object, who);
    const reply = await reader.get('bytes=100-199');
    expect(reply.status).toBe(206);
    expect(reply.body.equals(pdf.subarray(100, 200))).toBe(true);
    expect(reply.headers).toMatchObject({
      'content-range': `bytes 100-199/${pdf.length}`, 'content-length': '100', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
      'access-control-allow-origin': `http://${a.host}`, 'content-disposition': 'inline',
    });
    expect(reply.headers['content-security-policy']).toContain('sandbox');
    expect(JSON.stringify(reply.headers)).not.toMatch(/seaweed|amz|8333/i);
    expect((await reader.get(`bytes=${pdf.length}-`)).status).toBe(416);
    expect((await media(a, '/v1/content', reader)).reason).toBe('range_required');
    expect((await reader.get('bytes=0-9999999')).reason).toBe('range_too_large');
  });

  it('Vé chép sang trình duyệt khác thì vô dụng', async () => {
    const reader = await read(a, await document(a, { level: 'authenticated', download: true }), await person(a));
    const range = 'bytes=0-9';
    expect((await media(a, '/v1/content', { ticket: reader.ticket, range })).reason).toBe('ticket_other_device');
    const thief = await read(a, await document(a, { level: 'authenticated', download: true }), await person(a));
    expect((await media(a, '/v1/content', { ticket: reader.ticket, cookie: thief.cookie, range })).reason).toBe('ticket_other_device');
    expect((await media(a, '/v1/open', { ticket: reader.ticket, cookie: thief.cookie })).reason).toBe('ticket_other_device');
    expect((await reader.get(range)).status).toBe(206);
  });

  it('Người khác, hay khách, không gia hạn được vé của mình', async () => {
    const object = await document(a, { level: 'authenticated' });
    const reader = await read(a, object, await person(a));
    const renew = (who?: Person) => api(a, '/v1/read-sessions/renew', { ticket: reader.ticket }, who);
    expect((await renew(await person(a))).status).toBe(404);
    expect((await renew()).status).toBe(404);
  });

  it('Vé dùng ở trường khác: không tồn tại', async () => {
    const reader = await read(a, await document(a, { level: 'open' }));
    const other = await media(b, '/v1/content', { ticket: reader.ticket, cookie: reader.cookie, range: 'bytes=0-9' });
    expect([other.status, other.reason]).toEqual([401, 'ticket_unknown']);
    expect((await api(b, '/v1/read-sessions/renew', { ticket: reader.ticket })).status).toBe(404);
    // Đứng ở cổng trường B mà gọi sang nơi phát tệp của trường A cũng bị chặn.
    expect((await media(a, '/v1/content', { ...reader, range: 'bytes=0-9', origin: `http://${b.host}` })).reason).toBe('origin');
    expect((await media(a, '/v1/content', { ...reader, range: 'bytes=0-9', origin: null })).reason).toBe('origin');
  });

  it('Vé hết hạn thì dừng, gia hạn được thì đọc tiếp và vé cũ mất hiệu lực', async () => {
    const who = await person(a);
    const object = await document(a, { level: 'authenticated', download: true });
    const reader = await read(a, object, who);
    await admin.query(`UPDATE access.read_session SET ticket_expires_at = now() - interval '1 second' WHERE digital_object_id = $1`, [object]);
    expect((await reader.get('bytes=0-9')).reason).toBe('ticket_expired');
    const { body } = await api(a, '/v1/read-sessions/renew', { ticket: reader.ticket }, who);
    const next = { ticket: body.session.ticket, cookie: reader.cookie, range: 'bytes=0-9' };
    expect((await media(a, '/v1/content', next)).status).toBe(206);
    expect((await reader.get('bytes=0-9')).reason).toBe('ticket_unknown');
    // Vé mới vẫn chỉ dùng được ở trình duyệt cũ.
    expect((await media(a, '/v1/content', { ...next, cookie: '' })).reason).toBe('ticket_other_device');
  });

  it('CSDL chỉ giữ băm của vé', async () => {
    const reader = await read(a, await document(a, { level: 'open' }));
    const { rows } = await admin.query('SELECT s::text AS row FROM access.read_session s');
    expect(rows.some(({ row }) => row.includes(reader.ticket))).toBe(false);
  });

  it('Chỉ cổng phát tệp hỏi được quyền phát', async () => {
    const who = await person(a);
    const body = { ticket: 'x'.repeat(43), device: 'y'.repeat(43), purpose: 'open', bytes: 0 };
    expect((await api(a, '/v1/media/grant', body)).status).toBe(403);
    expect((await api(a, '/v1/media/grant', body, who)).status).toBe(403);
    expect((await api(a, '/v1/media/grant', body, undefined, { authorization: `Bearer ${KEY}x` })).status).toBe(403);
    expect((await api(a, '/v1/media/grant', body, undefined, { authorization: `Bearer ${KEY}` })).status).toBe(200);
  });
});

describe('Quyền đọc', () => {
  const why = async (policy: Policy, who?: Person) => (await start(a, await document(a, policy), who)).reason;

  it('Từ chối kèm lý do, không có vé', async () => {
    const who = await person(a);
    expect(await why({ level: 'authenticated' })).toBe('sign_in');
    expect(await why({ level: 'closed' }, who)).toBe('closed');
    expect(await why({ level: 'open', valid: '[2020-01-01,2021-01-01)' })).toBe('licence_expired');
    expect(await why({ level: 'authenticated', affiliations: ['lecturer'] }, who)).toBe('affiliation');
    expect(await why({ level: 'authenticated', courses: [randomUUID()] }, who)).toBe('course');
    const refused = await start(a, await document(a, { level: 'open', embargo: '2199-01-01' }));
    expect(refused).toMatchObject({ allow: false, reason: 'embargo', availableFrom: '2199-01-01' });
    expect(refused.session).toBeUndefined();
  });

  it('Đúng học phần đang học thì đọc được, lớp đã kết thúc thì không', async () => {
    const who = await person(a);
    const course = randomUUID();
    await admin.query(`INSERT INTO course.course (tenant_id, id, code, title) VALUES ($1, $2, $3, '{"vi":"x"}')`, [a.id, course, course]);
    const { rows } = await admin.query(
      `INSERT INTO course.section (tenant_id, course_id, external_id, term, valid) VALUES ($1, $2, $3, 'x', '[2020-01-01,2199-01-01)') RETURNING id`, [a.id, course, course]);
    await admin.query(`INSERT INTO course.enrolment (tenant_id, section_id, person_id, role) VALUES ($1, $2, $3, 'student')`, [a.id, rows[0].id, who.id]);
    expect(await why({ level: 'authenticated', courses: [course] }, who)).toBe('ok');
    await admin.query(`UPDATE course.section SET valid = '[2020-01-01,2021-01-01)' WHERE id = $1`, [rows[0].id]);
    expect(await why({ level: 'authenticated', courses: [course] }, who)).toBe('course');
  });

  it('Chỉ đọc tại chỗ: theo địa chỉ mạng của thư viện, không giả bằng header được', async () => {
    await admin.query(`UPDATE iam.library SET networks = '{203.0.113.0/24}' WHERE tenant_id = $1`, [a.id]);
    const object = await document(a, { level: 'open', onsite: true });
    const from = (ip?: string) => start(a, object, undefined, ip ? { 'x-forwarded-for': ip } : {});
    expect((await from('198.51.100.7')).reason).toBe('offsite');
    expect((await from('203.0.113.9')).allow).toBe(true);
    expect((await from('203.0.113.9, 198.51.100.7')).reason).toBe('offsite');
    expect((await from()).reason).toBe('offsite');
  });

  it('Tài liệu của trường khác, chưa công bố, hay không có: 404 như nhau', async () => {
    const object = await document(a, { level: 'open' });
    expect((await api(b, '/v1/read-sessions', { objectId: object })).status).toBe(404);
    expect((await api(b, `/v1/digital-objects/${object}`)).status).toBe(404);
    expect((await api(a, '/v1/read-sessions', { objectId: randomUUID() })).status).toBe(404);
    await admin.query(`UPDATE catalog.instance SET visibility = 'staff' WHERE id = (SELECT instance_id FROM repository.digital_object WHERE id = $1)`, [object]);
    expect((await api(a, `/v1/digital-objects/${object}`)).status).toBe(404);
    expect((await api(a, '/v1/read-sessions', { objectId: object })).status).toBe(404);
  });

  it.each<[string, string, string]>([
    ['tài liệu bị gỡ', `UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = (SELECT instance_id FROM repository.digital_object WHERE id = $1)`, 'withdrawn'],
    ['chuyển sang đóng', `UPDATE access.policy SET level = 'closed' WHERE digital_object_id = $1`, 'closed'],
    ['giấy phép hết hạn', `UPDATE access.licence SET valid = '[2020-01-01,2021-01-01)' WHERE id = (SELECT licence_id FROM access.policy WHERE digital_object_id = $1)`, 'licence_expired'],
    ['đặt embargo', `UPDATE access.policy SET embargo_until = '2199-01-01' WHERE digital_object_id = $1`, 'embargo'],
    ['tệp bị phát hiện nhiễm', `UPDATE repository.file SET scan_status = 'infected' WHERE digital_object_id = $1`, 'ticket_unknown'],
    ['tài khoản bị khoá', `UPDATE iam.person SET status = 'suspended' WHERE id = (SELECT person_id FROM access.read_session WHERE digital_object_id = $1)`, 'not_member'],
  ])('Đang đọc mà %s: dải kế tiếp bị chặn ngay', async (_, change, reason) => {
    const who = await person(a);
    const object = await document(a, { level: 'authenticated', download: true });
    const reader = await read(a, object, who);
    expect((await reader.get('bytes=0-9')).status).toBe(206);
    await admin.query(change, [object]);
    expect((await reader.get('bytes=0-9')).reason).toBe(reason);
    const renewed = await api(a, '/v1/read-sessions/renew', { ticket: reader.ticket }, who);
    expect(renewed.body?.session ?? null).toBeNull();
  });

  it('Tải về: chỉ khi mức truy cập cho phép, và chỉ bằng vé của trình duyệt này', async () => {
    const who = await person(a);
    const download = async (policy: Policy) => {
      const reader = await read(a, await document(a, policy), who);
      return media(a, '/v1/download', { cookie: reader.cookie, form: `ticket=${reader.ticket}` });
    };
    const reply = await download({ level: 'authenticated', download: true });
    expect(reply.status).toBe(200);
    expect(reply.body.equals(pdf)).toBe(true);
    expect(reply.headers['content-disposition']).toMatch(/^attachment; filename="Dai so _nang cao_ - Toan van\.pdf"; filename\*=UTF-8''%C4%90/);
    expect((await download({ level: 'open' })).status).toBe(200);
    for (const level of ['authenticated', 'read_online']) expect((await download({ level })).reason).toBe('protected');
    const reader = await read(a, await document(a, { level: 'open' }));
    expect((await media(a, '/v1/download', { form: `ticket=${reader.ticket}` })).reason).toBe('ticket_other_device');
  });

  it('Trang tài liệu nêu đúng trạng thái cho từng người, giấu bản đang đóng', async () => {
    const object = await document(a, { level: 'authenticated' });
    const { rows } = await admin.query('SELECT instance_id AS id FROM repository.digital_object WHERE id = $1', [object]);
    const list = async (who?: Person) => (await api(a, `/v1/instances/${rows[0].id}/readings`, undefined, who)).body;
    expect(await list()).toMatchObject([{ id: object, label: 'Toàn văn', allow: false, reason: 'sign_in' }]);
    expect(await list(await person(a))).toMatchObject([{ allow: true, reason: 'ok' }]);
    expect((await api(b, `/v1/instances/${rows[0].id}/readings`)).body).toEqual([]);
    await admin.query(`UPDATE access.policy SET level = 'closed' WHERE digital_object_id = $1`, [object]);
    expect(await list()).toEqual([]);
  });
});

describe('Tệp mở ở tên miền kho, cho LMS', () => {
  const content = (school: School, id: string, headers: Record<string, string> = {}, method = 'GET') => new Promise<Reply>((resolve, reject) => {
    httpRequest({ port: gatewayPort, host: '127.0.0.1', path: `/server/api/core/bitstreams/${id}/content`, method, headers: { host: `repo.${school.host}`, ...headers } }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (c: Buffer) => chunks.push(c)).on('error', reject)
        .on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject).end();
  });

  it('Không cần vé hay Origin: cả tệp, hoặc đúng dải đã xin', async () => {
    const id = await document(a, { level: 'open' });
    const whole = await content(a, id);
    expect(whole.status).toBe(200);
    expect(whole.body.equals(pdf)).toBe(true);
    expect(whole.headers).toMatchObject({ 'content-type': 'application/pdf', 'accept-ranges': 'bytes', 'content-length': String(pdf.length), 'x-content-type-options': 'nosniff' });
    expect(whole.headers['content-disposition']).toMatch(/^attachment; filename="Dai so nang cao - Toan van\.pdf"/);
    expect(JSON.stringify(whole.headers)).not.toMatch(/8333|serving/);
    const etag = String(whole.headers.etag);

    const range = async (value: string, more = {}) => {
      const { status, headers, body } = await content(a, id, { range: value, ...more });
      return [status, headers['content-range'], body.length];
    };
    const size = pdf.length;
    expect(await range('bytes=0-0')).toEqual([206, `bytes 0-0/${size}`, 1]); // cách dự phòng của LMS
    expect(await range('bytes=100-')).toEqual([206, `bytes 100-${size - 1}/${size}`, size - 100]);
    expect(await range('bytes=-7')).toEqual([206, `bytes ${size - 7}-${size - 1}/${size}`, 7]);
    expect((await range(`bytes=${size}-`)).slice(0, 2)).toEqual([416, `bytes */${size}`]);
    expect(await range('bytes=0-1,5-6')).toEqual([200, undefined, size]);
    expect(await range('bytes=0-0', { 'if-range': etag })).toEqual([206, `bytes 0-0/${size}`, 1]);
    expect(await range('bytes=0-0', { 'if-range': '"cu"' })).toEqual([200, undefined, size]);

    const head = await content(a, id, {}, 'HEAD');
    expect([head.status, head.headers['content-length'], head.body.length]).toEqual([200, String(size), 0]);
    expect((await content(a, id, { range: 'bytes=0-0' }, 'HEAD')).status).toBe(206);
    expect((await content(a, id, {}, 'POST')).status).toBe(403); // chỉ GET và HEAD được miễn Origin
  });

  it('Đếm lượt tải: cả tệp là một request theo IP và trình duyệt của bạn đọc; HEAD, dải tiếp theo và bytes=0-0 của LMS thì không', async () => {
    const sink = app.get(UsageSink, { strict: false });
    const id = await document(a, { level: 'open' });
    const agent = { 'user-agent': 'LMS-DSpace/1.0' };
    await content(a, id, agent, 'HEAD');
    await content(a, id, { ...agent, range: 'bytes=0-0' });
    await content(a, id, { ...agent, range: 'bytes=500-' });
    await content(a, id, agent);
    await content(a, id, { ...agent, range: 'bytes=0-' });
    await content(a, id, { ...agent, 'x-forwarded-for': '203.0.113.77' });
    await content(a, id, { 'user-agent': 'Googlebot/2.1' });
    await sink.flush();
    const { rows } = await admin.query('SELECT kind, bot, subject_hash FROM analytics.usage_event WHERE digital_object_id = $1 ORDER BY at, id', [id]);
    expect(rows.map((r) => [r.kind, r.bot])).toEqual([['request', false], ['request', false], ['request', false], ['request', true]]);
    expect([rows[0].subject_hash.equals(rows[1].subject_hash), rows[0].subject_hash.equals(rows[2].subject_hash)]).toEqual([true, false]);
  });

  it('Đếm mở đọc và tải về bằng vé: mỗi việc một request của cùng người; xin dải để đọc thì không', async () => {
    const who = await person(a);
    const object = await document(a, { level: 'authenticated', download: true });
    const reader = await read(a, object, who);
    await reader.get('bytes=0-9');
    await reader.get('bytes=10-19');
    await app.get(UsageSink, { strict: false }).flush();
    const count = () => admin.query('SELECT kind, subject_hash FROM analytics.usage_event WHERE digital_object_id = $1 ORDER BY at, id', [object]);
    expect((await count()).rows).toHaveLength(1);
    const download = await inSchool(a, () => app.get(ReadSessions).grant({ ticket: reader.ticket, device: reader.cookie.split('=')[1]!, purpose: 'download', bytes: 1 }));
    expect(download.ok).toBe(true);
    await app.get(UsageSink, { strict: false }).flush();
    const { rows } = await count();
    expect(rows.map((r) => r.kind)).toEqual(['request', 'request']);
    expect(rows[0].subject_hash.equals(rows[1].subject_hash)).toBe(true);
  });

  it('x-robots-tag: noindex mọi nơi, trừ tệp mở phát thành công (Google Scholar cần lập chỉ mục PDF)', async () => {
    const id = await document(a, { level: 'open' });
    for (const method of ['GET', 'HEAD']) {
      expect((await content(a, id, {}, method)).headers['x-robots-tag'], method).toBeUndefined();
      expect((await content(a, id, { range: 'bytes=0-0' }, method)).headers['x-robots-tag'], `${method} dải`).toBeUndefined();
    }
    // Từ chối, không có, và các đường khác vẫn noindex.
    for (const reply of [await content(a, await document(a, { level: 'authenticated' })), await content(a, randomUUID()), await content(b, id)]) {
      expect(reply.headers['x-robots-tag']).toBe('noindex');
    }
    const other = await gateway.inject({ url: '/v1/download', headers: { host: `repo.${a.host}` } });
    expect(other.headers['x-robots-tag']).toBe('noindex');
  });

  it('Tệp hạn chế: 401. Không có, đã đóng, đã gỡ, của trường khác: 404. Không phát byte nào', async () => {
    for (const policy of [{ level: 'authenticated' }, { level: 'read_online' }, { level: 'open', embargo: '2099-01-01' }, { level: 'open', valid: '[2020-01-01,2021-01-01)' }, { level: 'open', onsite: true }]) {
      for (const headers of [{}, { range: 'bytes=0-0' }] as Record<string, string>[]) {
        const reply = await content(a, await document(a, policy), headers);
        expect([reply.status, reply.body.toString()], JSON.stringify(policy)).toEqual([401, '{"reason":"restricted"}']);
      }
    }
    const open = await document(a, { level: 'open' });
    for (const [school, id] of [[b, open], [a, randomUUID()], [a, 'x'], [a, await document(a, { level: 'closed' })]] as const) {
      const reply = await content(school, id);
      expect([reply.status, reply.body.toString()], id).toEqual([404, '{"reason":"not_found"}']);
    }
    expect((await content(a, open)).status).toBe(200);
    await admin.query(`UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = (SELECT instance_id FROM repository.digital_object WHERE id = $1)`, [open]);
    expect((await content(a, open)).status).toBe(404);
  });

  it('Địa chỉ tải thẳng chỉ có khi ai cũng tải được', async () => {
    const urlOf = async (policy: Policy) => {
      const id = await document(a, policy);
      return [(await inSchool(a, () => app.get(ReadSessions).object(id, { principal: null, ip: null })))?.openUrl, `http://repo.${a.host}/server/api/core/bitstreams/${id}/content`];
    };
    const [given, expected] = await urlOf({ level: 'open' });
    expect(given).toBe(expected);
    for (const policy of [{ level: 'authenticated' }, { level: 'open', embargo: '2099-01-01' }, { level: 'closed' }]) expect((await urlOf(policy))[0]).toBeNull();
  });
});

describe('Số người đọc cùng lúc', () => {
  it('Mười người giành hai chỗ: đúng hai người vào, người sau thấy 2/2; đóng thì nhả chỗ', async () => {
    const object = await document(a, { level: 'controlled_loan', limit: 2 });
    const people = await Promise.all(Array.from({ length: 10 }, () => person(a)));
    const results = await Promise.all(people.map(async (who) => ({ who, opened: await start(a, object, who) })));
    const inside = results.filter(({ opened }) => opened.allow);
    expect(inside).toHaveLength(2);
    for (const { opened } of results.filter((r) => !r.opened.allow))
      expect(opened).toMatchObject({ reason: 'no_copies', copies: { limit: 2, inUse: 2 } });

    const outsider = results.find(({ opened }) => !opened.allow)!.who;
    await api(a, '/v1/read-sessions/close', { ticket: inside[0]!.opened.session.ticket });
    expect((await start(a, object, outsider)).allow).toBe(true);
  });

  it('Mở hai thẻ chỉ tính một chỗ; đóng một thẻ, thẻ kia vẫn đọc', async () => {
    const object = await document(a, { level: 'controlled_loan', limit: 1 });
    const who = await person(a);
    const [one, two] = [await read(a, object, who), await read(a, object, who)];
    await api(a, '/v1/read-sessions/close', { ticket: one.ticket });
    expect((await one.page(1)).reason).toBe('ticket_unknown');
    expect((await two.page(1)).status).toBe(200);
    expect((await start(a, object, await person(a))).reason).toBe('no_copies');
  });

  it('Bỏ đi không đóng: lượt quá hạn tự nhả, quay lại thì phải xin chỗ lại', async () => {
    const object = await document(a, { level: 'controlled_loan', limit: 1 });
    const [gone, next] = [await person(a), await person(a)];
    const reader = await read(a, object, gone);
    await admin.query(`UPDATE access.digital_loan SET starts_at = now() - interval '1 hour', due_at = now() - interval '1 minute' WHERE digital_object_id = $1`, [object]);
    expect((await reader.page(1)).reason).toBe('loan_expired');
    const taken = await read(a, object, next);
    expect((await api(a, '/v1/read-sessions/renew', { ticket: reader.ticket }, gone)).body).toMatchObject({ allow: false, reason: 'no_copies' });
    expect((await taken.page(1)).status).toBe(200);
  });
});

describe('Nhịp đọc', () => {
  // Ngưỡng của bài thử: 20 trang/giờ thì chậm, 40 trang/giờ thì ngừng; mỗi tài liệu 10 trang.
  const whole = `bytes=0-${pdf.length - 1}`;

  it('Đọc lại một tài liệu nhiều lần không bị tính dồn', async () => {
    const reader = await read(a, await document(a, { level: 'authenticated', download: true }), await person(a));
    for (let i = 0; i < 8; i++) expect((await reader.get(whole)).status).toBe(206);
  });

  it('Lấy hàng loạt tài liệu: chậm lại rồi bị ngừng; người khác không bị ảnh hưởng', async () => {
    const who = await person(a);
    const took: number[] = [];
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const reader = await read(a, await document(a, { level: 'authenticated', download: true }), who);
      const at = performance.now();
      const reply = await reader.get(whole);
      took.push(performance.now() - at);
      statuses.push(reply.status);
      if (i === 4) expect(reply).toMatchObject({ reason: 'too_fast', headers: { 'retry-after': '600' } });
    }
    expect(statuses).toEqual([206, 206, 206, 206, 429]);
    expect(Math.max(took[0]!, took[1]!)).toBeLessThan(1_000);
    expect(took[2]).toBeGreaterThan(1_400);
    const other = await read(a, await document(a, { level: 'authenticated', download: true }), await person(a));
    expect((await other.get(whole)).status).toBe(206);
  });

  it('Tài liệu mở không giới hạn', async () => {
    for (let i = 0; i < 6; i++) expect((await (await read(a, await document(a, { level: 'open' }))).get(whole)).status).toBe(206);
  });
});

describe('Giữa các trường và dọn dẹp', () => {
  it('200 lượt đọc xen kẽ hai trường: mỗi bên đúng tệp của mình', async () => {
    const [inA, inB] = [makePdf({ pages: 1, padding: 500 }), makePdf({ pages: 2, padding: 700 })];
    const readers = [
      { own: inA, reader: await read(a, await document(a, { level: 'open' }, inA)) },
      { own: inB, reader: await read(b, await document(b, { level: 'open' }, inB)) },
    ];
    const ok = await Promise.all(Array.from({ length: 200 }, async (_, i) => {
      const { own, reader } = readers[i % 2]!;
      return (await reader.get(`bytes=0-${own.length - 1}`)).body.equals(own);
    }));
    expect(ok.every(Boolean)).toBe(true);
  });

  it('Trang đang đọc dở: nhớ theo người, không ai khác thấy', async () => {
    const object = await document(a, { level: 'authenticated' });
    const [who, other] = [await person(a), await person(a)];
    const path = `/v1/reading-positions/${object}`;
    expect((await api(a, path, undefined, who)).body).toEqual({ page: null });
    await api(a, path, { page: 4 }, who);
    await api(a, path, { page: 7 }, who);
    expect((await api(a, path, undefined, who)).body).toEqual({ page: 7 });
    expect((await api(a, path, undefined, other)).body).toEqual({ page: null });
    expect((await api(a, path)).status).toBe(401);
    expect((await api(a, path, { page: 0 }, who)).status).toBe(400);
    expect((await api(b, path, { page: 1 }, await person(b))).status).toBe(404);
  });

  it('Dọn dẹp: xoá lịch sử đọc quá 30 ngày, đóng lượt mượn quá hạn, chỉ trong trường đang chạy', async () => {
    const ids: string[] = [];
    for (const school of [a, b]) {
      const object = await document(school, { level: 'controlled_loan', limit: 1 });
      await read(school, object, await person(school));
      await admin.query(`UPDATE access.read_session SET started_at = now() - interval '31 days' WHERE digital_object_id = $1`, [object]);
      await admin.query(`UPDATE access.digital_loan SET starts_at = now() - interval '2 hours', due_at = now() - interval '1 hour' WHERE digital_object_id = $1`, [object]);
      ids.push(object);
    }
    await inSchool(a, () => app.get(ReadSessions, { strict: false }).cleanUp());
    const left = async (table: string, extra = '') =>
      (await admin.query(`SELECT digital_object_id AS id FROM access.${table} WHERE digital_object_id = ANY ($1) ${extra}`, [ids])).rows.map(({ id }) => id);
    expect(await left('read_session')).toEqual([ids[1]]);
    expect(await left('digital_loan', 'AND ended_at IS NULL')).toEqual([ids[1]]);
  });
});

/** Số byte điểm ảnh khác nhau giữa hai ảnh cùng kích thước (đã giải mã ra thô). */
async function pixelDiff(one: Buffer, two: Buffer): Promise<number> {
  const [x, y] = await Promise.all([one, two].map((image) => sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  expect(x!.info).toMatchObject({ width: y!.info.width, height: y!.info.height });
  let diff = 0;
  for (let i = 0; i < x!.data.length; i++) if (x!.data[i] !== y!.data[i]) diff++;
  return diff;
}

describe('Ảnh trang của tài liệu được bảo vệ', () => {
  const guarded = (policy: Partial<Policy> = {}) => document(a, { level: 'read_online', ...policy });
  const slot = (minutesAgo: number) => `date_bin('10 minutes', now(), 'epoch') - interval '${minutesAgo} minutes'`;
  const used = async (object: string) =>
    Number((await admin.query('SELECT coalesce(sum(pages), 0) AS n FROM access.read_usage WHERE digital_object_id = $1', [object])).rows[0].n);

  it('Mở phiên: chế độ trang, kèm kích thước từng trang và mục lục; không lộ kho hay khoá', async () => {
    const object = await guarded();
    const opened = await start(a, object, await person(a));
    expect(opened).toMatchObject({
      allow: true, download: false, watermark: true,
      session: {
        mode: 'pages', pages: 3, sizes: [[620, 801], [620, 802], [620, 803]],
        outline: [{ title: 'Mở đầu', page: 1, children: [{ title: 'Chương 1', page: 2, children: [] }] }],
      },
    });
    expect(JSON.stringify(opened)).not.toMatch(/serving|8333|wrapped|nonce|\/pages|kek|storage/i);
  });

  it('Chưa dựng xong hoặc khoá bị thu hồi: 503 preparing, không có vé, không giữ chỗ mượn, không lùi về PDF', async () => {
    const who = await person(a);
    const waiting = await guarded({ noPages: true });
    expect(await api(a, '/v1/read-sessions', { objectId: waiting }, who)).toMatchObject({ status: 503, body: { reason: 'preparing' } }); // thân còn có các khoá RFC 9457
    const loan = await guarded({ level: 'controlled_loan', limit: 1, noPages: true });
    expect((await api(a, '/v1/read-sessions', { objectId: loan }, who)).status).toBe(503);
    const revoked = await guarded();
    await admin.query('UPDATE repository.file_key SET revoked_at = now() WHERE file_id = $1', [seeded.get(revoked)!.fileId]);
    expect((await api(a, '/v1/read-sessions', { objectId: revoked }, who)).body).toMatchObject({ reason: 'preparing' });
    const { rows } = await admin.query('SELECT (SELECT count(*) FROM access.read_session WHERE digital_object_id = ANY ($1)) AS sessions, (SELECT count(*) FROM access.digital_loan WHERE digital_object_id = ANY ($1)) AS loans',
      [[waiting, loan, revoked]]);
    expect(rows[0]).toEqual({ sessions: '0', loans: '0' });
  });

  it('Đúng quyền: nhận WebP giải được, đã đóng dấu, không tải về được; /v1/content và /v1/download bị chặn', async () => {
    const object = await guarded();
    const reader = await read(a, object, await person(a));
    const reply = await reader.page(2);
    expect(reply.status).toBe(200);
    expect(reply.headers).toMatchObject({
      'content-type': 'image/webp', 'cache-control': 'private, no-store', 'x-page-width': '620', 'x-page-height': '802',
      'access-control-allow-origin': `http://${a.host}`,
    });
    expect(reply.headers).not.toHaveProperty('content-disposition');
    expect(reply.body.subarray(0, 4).toString()).toBe('RIFF');
    expect(reply.body.subarray(8, 12).toString()).toBe('WEBP');
    expect(await sharp(reply.body).metadata()).toMatchObject({ format: 'webp', width: 620, height: 802 });
    const original = seeded.get(object)!.originals[1]!;
    expect(reply.body.equals(original)).toBe(false);
    expect(await pixelDiff(reply.body, original)).toBeGreaterThan(1_000); // dấu đã đóng vào điểm ảnh
    expect(JSON.stringify(reply.headers)).not.toMatch(/seaweed|amz|8333/i);

    expect(await reader.get('bytes=0-9')).toMatchObject({ status: 403, reason: 'protected' });
    expect(await reader.get(`bytes=0-${pdf.length - 1}`)).toMatchObject({ status: 403, reason: 'protected' });
    expect(await media(a, '/v1/download', { cookie: reader.cookie, form: `ticket=${reader.ticket}` })).toMatchObject({ status: 403, reason: 'protected' });
  });

  it('Hai bạn đọc nhận hai ảnh khác byte và khác điểm ảnh; cùng người ở hai thời điểm vẫn truy được', async () => {
    const object = await guarded();
    const [one, two] = [await read(a, object, await person(a)), await read(a, object, await person(a))];
    const [x, y] = [await one.page(1), await two.page(1)];
    expect([x.status, y.status]).toEqual([200, 200]);
    expect(x.body.equals(y.body)).toBe(false);
    expect(await pixelDiff(x.body, y.body)).toBeGreaterThan(500);
  });

  it('Tài liệu không được bảo vệ: PDF như cũ, xin trang thì 403 not_protected', async () => {
    const reader = await read(a, await document(a, { level: 'open' }));
    expect(await reader.page(1)).toMatchObject({ status: 403, reason: 'not_protected' });
    expect((await reader.get('bytes=0-9')).status).toBe(206);
    const downloadable = await read(a, await document(a, { level: 'authenticated', download: true }), await person(a));
    expect(await downloadable.page(1)).toMatchObject({ status: 403, reason: 'not_protected' });
  });

  it('Trang ngoài khoảng, hay không phải số nguyên: bị từ chối', async () => {
    const reader = await read(a, await guarded(), await person(a));
    expect(await reader.page(4)).toMatchObject({ status: 404, reason: 'no_page' });
    expect(await reader.page(4999)).toMatchObject({ status: 404, reason: 'no_page' });
    for (const bad of [0, 5001, 'abc', '1.5', '-1', '01234567']) expect(await reader.page(bad), String(bad)).toMatchObject({ status: 400, reason: 'bad_page' });
    expect(await used(seeded.keys().next().value as string)).toBeGreaterThanOrEqual(0);
  });

  it('Vé ở thiết bị khác: 403; không có vé: 401', async () => {
    const object = await guarded();
    const reader = await read(a, object, await person(a));
    const thief = await read(a, await guarded(), await person(a));
    expect(await media(a, '/v1/page/1', { ticket: reader.ticket })).toMatchObject({ status: 403, reason: 'ticket_other_device' });
    expect(await media(a, '/v1/page/1', { ticket: reader.ticket, cookie: thief.cookie })).toMatchObject({ status: 403, reason: 'ticket_other_device' });
    expect(await media(a, '/v1/page/1', {})).toMatchObject({ status: 401, reason: 'ticket_unknown' });
    expect(await media(a, '/v1/page/1', { ticket: reader.ticket, cookie: reader.cookie, origin: `http://${b.host}` })).toMatchObject({ status: 403, reason: 'origin' });
    expect((await reader.page(1)).status).toBe(200);
  });

  it('Hết hạn mượn: trang kế bị chặn ngay', async () => {
    const object = await guarded({ level: 'controlled_loan', limit: 1 });
    const reader = await read(a, object, await person(a));
    expect((await reader.page(1)).status).toBe(200);
    await admin.query(`UPDATE access.digital_loan SET starts_at = now() - interval '1 hour', due_at = now() - interval '1 minute' WHERE digital_object_id = $1`, [object]);
    expect(await reader.page(2)).toMatchObject({ status: 401, reason: 'loan_expired' });
  });

  it.each<[string, (object: string) => string, number, string]>([
    ['gỡ tài liệu', () => `UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = (SELECT instance_id FROM repository.digital_object WHERE id = $1)`, 403, 'withdrawn'],
    ['đóng truy cập', () => `UPDATE access.policy SET level = 'closed' WHERE digital_object_id = $1`, 403, 'closed'],
    ['thu hồi khoá', () => `UPDATE repository.file_key SET revoked_at = now() WHERE file_id = (SELECT id FROM repository.file WHERE digital_object_id = $1 AND role = 'page_images')`, 403, 'revoked'],
    ['xoá dòng khoá', () => `DELETE FROM repository.file_key WHERE file_id = (SELECT id FROM repository.file WHERE digital_object_id = $1 AND role = 'page_images')`, 503, 'preparing'],
    ['tài khoản bị khoá', () => `UPDATE iam.person SET status = 'suspended' WHERE id = (SELECT person_id FROM access.read_session WHERE digital_object_id = $1)`, 403, 'not_member'],
  ])('Đang đọc mà %s: trang kế bị chặn ngay', async (_, change, status, reason) => {
    const object = await guarded();
    const reader = await read(a, object, await person(a));
    expect((await reader.page(1)).status).toBe(200);
    await admin.query(change(object), [object]);
    expect(await reader.page(2)).toMatchObject({ status, reason });
  });

  it('Ngưỡng bùng nổ: quá READ_BURST_PAGES trong 20 phút thì 429, không cộng, có cảnh báo không lộ tên; tài liệu khác không ảnh hưởng', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const who = await person(a);
      const object = await guarded();
      const reader = await read(a, object, who);
      for (let i = 0; i < BURST; i++) expect((await reader.page(1 + (i % 3))).status, `trang thứ ${i + 1}`).toBe(200);
      const refused = await reader.page(1);
      expect(refused).toMatchObject({ status: 429, reason: 'too_fast', headers: { 'retry-after': '600' } });
      expect(await used(object)).toBe(BURST);
      expect(await reader.page(2)).toMatchObject({ status: 429 });
      expect(await used(object)).toBe(BURST);
      expect(warn).toHaveBeenCalled();
      const line = String(warn.mock.calls[0]![0]);
      expect(JSON.parse(line)).toMatchObject({ event: 'read_burst', object, reader: `BD-${who.id.slice(-8).toUpperCase()}` });
      expect(line).not.toMatch(/Bí Mật/);
      const other = await read(a, await guarded(), who);
      expect((await other.page(1)).status).toBe(200);
    } finally {
      warn.mockRestore();
    }
  });

  it('Ngưỡng bùng nổ tính hai khe 10 phút gần nhất, không tính khe cũ hơn', async () => {
    const who = await person(a);
    const [fresh, old] = [await guarded(), await guarded()];
    const prefill = (object: string, ago: number, pages: number) => admin.query(
      `INSERT INTO access.read_usage (tenant_id, person_id, digital_object_id, slot, pages) VALUES ($1, $2, $3, ${slot(ago)}, $4)`, [a.id, who.id, object, pages]);
    await prefill(fresh, 10, BURST);
    await prefill(old, 30, 500);
    expect((await (await read(a, old, who)).page(1)).status).toBe(200);
    expect(await (await read(a, fresh, who)).page(1)).toMatchObject({ status: 429, reason: 'too_fast' });
  });

  it('Khối trong kho bị sửa 1 byte, hoặc đổi chỗ trang: 502, không lộ gì', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const object = await guarded();
      const { storageKey } = seeded.get(object)!;
      const stored = async (page: number) => {
        const { body } = await worker.get(a.slug, 'serving', `${storageKey}/${page}`);
        const chunks: Buffer[] = [];
        for await (const chunk of body) chunks.push(chunk as Buffer);
        return Buffer.concat(chunks);
      };
      const reader = await read(a, object, await person(a));
      expect((await reader.page(1)).status).toBe(200);
      const [one, two] = [await stored(1), await stored(2)];

      const bad = Buffer.from(one);
      bad[bad.length >> 1] = bad[bad.length >> 1]! ^ 1;
      await worker.put(a.slug, 'serving', `${storageKey}/1`, bad, bad.length, 'application/octet-stream');
      const reply = await reader.page(1);
      expect(reply.status).toBe(502);
      expect(reply.body.toString()).toBe('{"reason":"unavailable"}');
      expect(JSON.stringify(reply.headers)).not.toMatch(/image\/webp/);

      await worker.put(a.slug, 'serving', `${storageKey}/1`, two, two.length, 'application/octet-stream'); // khối trang 2 ở chỗ trang 1
      expect((await reader.page(1)).status).toBe(502);
      await worker.put(a.slug, 'serving', `${storageKey}/1`, one, one.length, 'application/octet-stream');
      expect((await reader.page(1)).status).toBe(200);

      await worker.delete(a.slug, 'serving', `${storageKey}/3`);
      expect((await reader.page(3))).toMatchObject({ status: 502 });
      expect(error.mock.calls.flat().join(' ')).not.toMatch(/RIFF|WEBP/);
    } finally {
      error.mockRestore();
    }
  });

  it('API trả cho cổng khoá đã bọc và chữ đóng dấu, không trả khoá trần', async () => {
    const who = await person(a);
    const reader = await read(a, await guarded(), who);
    const device = reader.cookie.split('=')[1]!;
    const asGateway = { authorization: `Bearer ${KEY}` };
    const grant = await api(a, '/v1/media/grant', { ticket: reader.ticket, device, purpose: 'page', bytes: 0, page: 2 }, undefined, asGateway);
    expect(grant.status).toBe(200);
    expect(grant.body).toMatchObject({
      ok: true, protected: true, slug: a.slug, tenantId: a.id, width: 620, height: 802, kekVersion: 1, delayMs: 0,
    });
    expect(grant.body.key).toMatch(/^[0-9a-f-]{36}\/1\/pages\/2$/);
    expect(Buffer.from(grant.body.nonce, 'base64')).toHaveLength(12);
    expect(Buffer.from(grant.body.wrapped, 'base64')).toHaveLength(48);
    expect(grant.body.watermark).toMatch(new RegExp(`^BD-${who.id.slice(-8).toUpperCase()} · \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d · [0-9a-f]{6}$`));
    const bad = (extra: object) => api(a, '/v1/media/grant', { ticket: reader.ticket, device, purpose: 'page', bytes: 0, ...extra }, undefined, asGateway);
    expect((await bad({})).status).toBe(400);
    expect((await bad({ page: 0 })).status).toBe(400);
    expect((await bad({ page: 1.5 })).status).toBe(400);
  });

  describe('Chữ của trang cho trợ năng', () => {
    const text = (who: Person | undefined, body: object) => api(a, '/v1/read-sessions/text', body, who);
    const withText = async (object: string) => {
      const [{ id }] = (await admin.query(`SELECT id FROM repository.file WHERE digital_object_id = $1 AND role = 'reading'`, [object])).rows;
      for (let page = 1; page <= 3; page++)
        await admin.query(`INSERT INTO repository.page_text (tenant_id, file_id, page, body) VALUES ($1, $2, $3, $4)`, [a.id, id, page, `Nội dung trang ${page}`]);
    };

    it('Đúng người, đúng vé: trả chữ và tính một trang vào hạn mức', async () => {
      const who = await person(a);
      const object = await guarded();
      await withText(object);
      const reader = await read(a, object, who);
      expect(await text(who, { ticket: reader.ticket, page: 2 })).toEqual({ status: 200, body: { text: 'Nội dung trang 2' } });
      expect(await used(object)).toBe(1);
      await reader.page(1);
      await text(who, { ticket: reader.ticket, page: 3 });
      expect(await used(object)).toBe(3);
    });

    it('Người khác, khách, trang ngoài khoảng, tài liệu không được bảo vệ, tham số xấu', async () => {
      const who = await person(a);
      const object = await guarded();
      await withText(object);
      const reader = await read(a, object, who);
      expect((await text(await person(a), { ticket: reader.ticket, page: 1 })).status).toBe(404);
      expect((await text(undefined, { ticket: reader.ticket, page: 1 })).status).toBe(404);
      expect((await text(who, { ticket: reader.ticket, page: 4 })).status).toBe(404);
      expect((await api(b, '/v1/read-sessions/text', { ticket: reader.ticket, page: 1 })).status).toBe(404);
      for (const body of [{ ticket: reader.ticket }, { ticket: reader.ticket, page: 0 }, { ticket: reader.ticket, page: '1' }, { ticket: reader.ticket, page: 1.5 }, { ticket: 'x', page: 1 }, {}])
        expect((await text(who, body)).status, JSON.stringify(body)).toBe(400);
      expect(await used(object)).toBe(0);
      const open = await read(a, await document(a, { level: 'open' }));
      expect((await text(undefined, { ticket: open.ticket, page: 1 })).status).toBe(404);
      const downloadable = await read(a, await document(a, { level: 'authenticated', download: true }), who);
      expect((await text(who, { ticket: downloadable.ticket, page: 1 })).status).toBe(404);
    });

    it('Dùng chung ngưỡng bùng nổ với ảnh trang; mất quyền thì 404 ngay', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const who = await person(a);
        const object = await guarded();
        await withText(object);
        const reader = await read(a, object, who);
        for (let i = 0; i < BURST / 2; i++) expect((await text(who, { ticket: reader.ticket, page: 1 })).status).toBe(200);
        for (let i = 0; i < BURST / 2; i++) expect((await reader.page(1)).status).toBe(200);
        expect(await text(who, { ticket: reader.ticket, page: 1 })).toEqual({ status: 429, body: expect.objectContaining({ reason: 'too_fast' }) });
        expect((await reader.page(1)).status).toBe(429);
        expect(await used(object)).toBe(BURST);
        await admin.query(`UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = (SELECT instance_id FROM repository.digital_object WHERE id = $1)`, [object]);
        expect((await text(who, { ticket: reader.ticket, page: 1 })).status).toBe(404);
      } finally {
        warn.mockRestore();
      }
    });
  });
});

describe('Đọc offline: đệm mã hoá trên máy bạn đọc', () => {
  const offline = (policy: Partial<Policy> = {}) => document(a, { level: 'read_online', offline: true, ...policy });
  const call = async (method: 'GET' | 'POST' | 'DELETE', path: string, who: Person, body?: object, proof?: string, school = a) => {
    const reply = await app.inject({
      method, url: path, ...(body && { payload: body }),
      headers: { host: school.host, authorization: `Bearer ${who.token}`, ...(proof && { 'x-device-proof': proof }) },
    });
    return { status: reply.statusCode, body: reply.body ? reply.json() : null };
  };

  /** Một trình duyệt: khoá riêng nằm ở đây, không bao giờ gửi đi. */
  function browser(name = 'Laptop') {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const state = { id: '', seq: 1 };
    const signature = (message: string) => cryptoSign('sha256', Buffer.from(message), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
    return {
      name, jwk, state, signature,
      proof: (method: string, path: string, at = Date.now()) => `${state.id}.${at}.${signature(`${method} ${path}|${at}`)}`,
    };
  }
  type Browser = ReturnType<typeof browser>;
  /** Máy đầu tiên: thành máy chính ngay. */
  const first = async (who: Person, device = browser()) => {
    const reply = await call('POST', '/v1/devices', who, { name: device.name, publicKey: device.jwk });
    expect(reply, JSON.stringify(reply)).toMatchObject({ status: 200, body: { status: 'active', primary: true, seq: 1 } });
    device.state.id = reply.body.id;
    return device;
  };
  /** Máy thứ 2 trở đi: xin, máy chính duyệt bằng mã. */
  const another = async (who: Person, primary: Browser, name: string) => {
    const device = browser(name);
    const asked = await call('POST', '/v1/devices', who, { name, publicKey: device.jwk });
    expect(asked.body).toMatchObject({ status: 'pending' });
    const path = `/v1/devices/requests/${asked.body.requestId}/approve`;
    expect((await call('POST', path, who, { code: asked.body.code }, primary.proof('POST', path))).status).toBe(200);
    const done = await call('GET', `/v1/devices/requests/${asked.body.requestId}`, who);
    expect(done.body).toMatchObject({ status: 'active', seq: 1 });
    device.state.id = done.body.id;
    return device;
  };
  /** Mở khoá đệm qua cổng phát tệp, như trình duyệt. */
  async function unlock(reader: Awaited<ReturnType<typeof read>>, device: Browser, seq = device.state.seq) {
    const challenge = await media(a, '/v1/cache/challenge', { ticket: reader.ticket, cookie: reader.cookie });
    expect(challenge.status, challenge.body.toString()).toBe(200);
    const nonce = JSON.parse(challenge.body.toString()).nonce as string;
    const reply = await media(a, '/v1/cache/unlock', {
      ticket: reader.ticket, cookie: reader.cookie, json: { deviceId: device.state.id, nonce, seq, sig: device.signature(`unlock|${nonce}|${seq}`) },
    });
    if (reply.status === 200) device.state.seq = JSON.parse(reply.body.toString()).nextSeq;
    return reply;
  }
  const body = (reply: Reply) => JSON.parse(reply.body.toString());

  it('Mở phiên: chỉ báo offline khi cờ trường, cờ tài liệu và người đọc đều đủ', async () => {
    const who = await person(a);
    const both = (await start(a, await offline(), who)).session;
    expect(both).toMatchObject({ mode: 'pages', offline: true });
    expect(both.fileId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await start(a, await offline({ offline: false }), who)).session.offline).toBe(false);
    expect((await start(a, await offline(), undefined)).allow).toBe(false); // khách không đọc được tài liệu này
    await admin.query(`UPDATE platform.feature SET enabled = false WHERE tenant_id = $1 AND key = 'offline_reading'`, [a.id]);
    try {
      expect((await start(a, await offline(), who)).session.offline).toBe(false);
    } finally {
      await admin.query(`UPDATE platform.feature SET enabled = true WHERE tenant_id = $1 AND key = 'offline_reading'`, [a.id]);
    }
  });

  it('Mở khoá: khoá tính ra đúng, giải mã được ảnh đã đóng dấu; không có PDF và không có khoá trong CSDL', async () => {
    const who = await person(a);
    const device = await first(who);
    const object = await offline();
    const reader = await read(a, object, who);
    const opened = await unlock(reader, device);
    expect(opened.status, opened.body.toString()).toBe(200);
    const { key, keyVersion, fileId, nextSeq, maxMb } = body(opened);
    expect({ keyVersion, nextSeq, fileId }).toEqual({ keyVersion: 1, nextSeq: 2, fileId: seeded.get(object)!.fileId });
    expect(maxMb).toBeGreaterThan(0);
    const page = await media(a, `/v1/page/2?cache=1&device=${device.state.id}`, { ticket: reader.ticket, cookie: reader.cookie });
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('application/octet-stream');
    expect(page.body.subarray(0, 4).toString()).not.toBe('RIFF'); // bản mã, không phải ảnh trần
    const plain = decryptCacheBlock(Buffer.from(key, 'base64'), fileId, 2, device.state.id, page.body);
    expect(await sharp(plain).metadata()).toMatchObject({ format: 'webp', width: 620, height: 802 });
    // Khoá tính ra bằng HKDF từ khoá chính của cổng; thiết bị khác không giải mã được.
    expect(() => decryptCacheBlock(randomBytes(32), fileId, 2, device.state.id, page.body)).toThrow();
    expect(() => decryptCacheBlock(Buffer.from(key, 'base64'), fileId, 3, device.state.id, page.body)).toThrow();
    const stored = await admin.query(`SELECT count(*)::int AS n FROM access.reader_device WHERE public_key::text LIKE '%"d"%'`);
    expect(stored.rows[0].n).toBe(0); // chỉ có khoá công khai
    expect((await reader.get('bytes=0-9')).reason).toBe('protected');
  });

  it('Trang xin kèm cache=1 vẫn qua đủ kiểm tra, kể cả ngưỡng bùng nổ; không kèm mã máy thì 400', async () => {
    const who = await person(a);
    const device = await first(who);
    const reader = await read(a, await offline(), who);
    expect(await media(a, '/v1/page/1?cache=1', { ticket: reader.ticket, cookie: reader.cookie })).toMatchObject({ status: 400, reason: 'bad_device' });
    for (let i = 0; i < BURST; i++) expect((await media(a, `/v1/page/1?cache=1&device=${device.state.id}`, { ticket: reader.ticket, cookie: reader.cookie })).status).toBe(200);
    expect(await media(a, `/v1/page/1?cache=1&device=${device.state.id}`, { ticket: reader.ticket, cookie: reader.cookie })).toMatchObject({ status: 429, reason: 'too_fast' });
  });

  it('Từ chối: tài liệu không cho offline, máy lạ, máy khác người, chữ ký sai, thử thách cũ', async () => {
    const who = await person(a);
    const device = await first(who);
    const closed = await read(a, await offline({ offline: false }), who);
    expect(body(await unlock(closed, device))).toMatchObject({ reason: 'offline_off' });
    const reader = await read(a, await offline(), who);
    const stranger = browser();
    stranger.state.id = randomUUID();
    expect(await unlock(reader, stranger)).toMatchObject({ status: 403, reason: 'device_unknown' });
    const other = await person(a);
    const theirs = await first(other, browser('May cua nguoi khac'));
    expect(await unlock(reader, theirs)).toMatchObject({ status: 403, reason: 'device_unknown' });
    const challenge = body(await media(a, '/v1/cache/challenge', { ticket: reader.ticket, cookie: reader.cookie })).nonce as string;
    const bad = await media(a, '/v1/cache/unlock', {
      ticket: reader.ticket, cookie: reader.cookie, json: { deviceId: device.state.id, nonce: challenge, seq: 1, sig: stranger.signature(`unlock|${challenge}|1`) },
    });
    expect(bad).toMatchObject({ status: 403, reason: 'bad_signature' });
    const forged = await media(a, '/v1/cache/unlock', {
      ticket: reader.ticket, cookie: reader.cookie, json: { deviceId: device.state.id, nonce: 'x.y', seq: 1, sig: device.signature('unlock|x.y|1') },
    });
    expect(forged).toMatchObject({ status: 400, reason: 'bad_nonce' });
    expect(await media(a, '/v1/cache/challenge', {})).toMatchObject({ status: 401 });
    expect(await media(a, '/v1/cache/challenge', { ticket: reader.ticket, cookie: reader.cookie, origin: `http://${b.host}` })).toMatchObject({ status: 403, reason: 'origin' });
    expect((await unlock(reader, device)).status).toBe(200); // vẫn mở được sau các lần thử hỏng
  });

  it('Hết quyền đọc thì không cấp khoá: gỡ tài liệu, đóng truy cập, hết hạn mượn, thu hồi khoá tệp, khoá tài khoản', async () => {
    const who = await person(a);
    const device = await first(who);
    const cases: [string, (object: string) => string, string][] = [
      ['gỡ tài liệu', () => `UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = (SELECT instance_id FROM repository.digital_object WHERE id = $1)`, 'withdrawn'],
      ['đóng truy cập', () => `UPDATE access.policy SET level = 'closed' WHERE digital_object_id = $1`, 'closed'],
      ['thu hồi khoá tệp', () => `UPDATE repository.file_key SET revoked_at = now() WHERE file_id = (SELECT id FROM repository.file WHERE digital_object_id = $1 AND role = 'page_images')`, 'revoked'],
      ['tắt cho phép offline', () => `UPDATE access.policy SET offline_allowed = false WHERE digital_object_id = $1`, 'offline_off'],
    ];
    for (const [label, change, reason] of cases) {
      const object = await offline();
      const reader = await read(a, object, who);
      expect((await unlock(reader, device)).status, label).toBe(200);
      await admin.query(change(object), [object]);
      expect(body(await unlock(reader, device)), label).toMatchObject({ reason });
    }
    const loan = await offline({ level: 'controlled_loan', limit: 1 });
    const reader = await read(a, loan, who);
    expect((await unlock(reader, device)).status).toBe(200);
    await admin.query(`UPDATE access.digital_loan SET starts_at = now() - interval '1 hour', due_at = now() - interval '1 minute' WHERE digital_object_id = $1`, [loan]);
    expect(await unlock(reader, device)).toMatchObject({ status: 401, reason: 'loan_expired' });
  });

  it('Bộ đếm seq: bản chép của cùng một máy bị phát hiện, thiết bị bị thu hồi', async () => {
    const who = await person(a);
    const original = await first(who);
    const clone = { ...original, state: { ...original.state } } as Browser; // chép profile: cùng khoá, cùng seq
    const reader = await read(a, await offline(), who);
    expect((await unlock(reader, clone)).status).toBe(200); // bản chép mở trước, không ngăn được
    expect(await unlock(reader, original)).toMatchObject({ status: 409, reason: 'fork_detected' });
    expect(await unlock(reader, clone)).toMatchObject({ status: 403, reason: 'device_revoked' });
    const { rows } = await admin.query('SELECT revoked_by FROM access.reader_device WHERE id = $1', [original.state.id]);
    expect(rows[0].revoked_by).toBe('fork');
  });

  it('Sổ thiết bị: máy thứ 4 bị từ chối, sai mã, quá 5 lần thì khoá yêu cầu, chỉ máy chính duyệt', async () => {
    const who = await person(a);
    const primary = await first(who);
    const second = await another(who, primary, 'May ban');
    await another(who, primary, 'Dien thoai');
    const fourth = browser('May 4');
    expect(await call('POST', '/v1/devices', who, { name: 'May 4', publicKey: fourth.jwk })).toMatchObject({ status: 409, body: { reason: 'too_many' } });

    const solo = await person(a);
    const main = await first(solo);
    const second2 = await another(solo, main, 'May hai');
    const wanting = browser('Cho duyet'); // xin sau cùng: yêu cầu mới thay yêu cầu chờ cũ
    const asked = (await call('POST', '/v1/devices', solo, { name: 'Cho duyet', publicKey: wanting.jwk })).body;
    const path = `/v1/devices/requests/${asked.requestId}/approve`;
    expect(await call('POST', path, solo, { code: asked.code })).toMatchObject({ status: 428, body: { reason: 'proof_required' } });
    // máy thường không được duyệt
    expect(await call('POST', path, solo, { code: asked.code }, second2.proof('POST', path))).toMatchObject({ status: 403, body: { reason: 'not_primary' } });
    const wrong = asked.code === '123456' ? '654321' : '123456';
    for (let i = 0; i < 4; i++) expect(await call('POST', path, solo, { code: wrong }, main.proof('POST', path))).toMatchObject({ status: 400, body: { reason: 'bad_code' } });
    expect(await call('POST', path, solo, { code: wrong }, main.proof('POST', path))).toMatchObject({ status: 429, body: { reason: 'locked' } });
    expect(await call('POST', path, solo, { code: asked.code }, main.proof('POST', path))).toMatchObject({ status: 404 });
    expect(second.state.id).toBeTruthy();
  });

  it('Bằng chứng thiết bị: sai chữ ký, sai đường dẫn, quá hạn, của người khác đều bị từ chối', async () => {
    const who = await person(a);
    const primary = await first(who);
    const second = await another(who, primary, 'May hai');
    const path = `/v1/devices/${second.state.id}`;
    expect(await call('DELETE', path, who, undefined, primary.proof('DELETE', '/v1/devices/khac'))).toMatchObject({ status: 401, body: { reason: 'bad_signature' } });
    expect(await call('DELETE', path, who, undefined, primary.proof('DELETE', path, Date.now() - 10 * 60_000))).toMatchObject({ status: 401, body: { reason: 'proof_expired' } });
    expect(await call('DELETE', path, who, undefined, 'rác')).toMatchObject({ status: 428, body: { reason: 'proof_required' } });
    const stranger = await person(a);
    expect(await call('DELETE', path, stranger, undefined, primary.proof('DELETE', path))).toMatchObject({ status: 401, body: { reason: 'device_unknown' } });
    expect((await call('GET', '/v1/devices', who)).body.devices).toHaveLength(2);
  });

  it('Gỡ máy: máy chính gỡ máy khác, máy thường tự gỡ mình, máy chính phải chuyển vai trò trước; tối đa 3 lần mỗi 30 ngày', async () => {
    const who = await person(a);
    const primary = await first(who);
    const second = await another(who, primary, 'May hai');
    const third = await another(who, primary, 'May ba');
    const own = `/v1/devices/${second.state.id}`;
    expect(await call('DELETE', `/v1/devices/${third.state.id}`, who, undefined, second.proof('DELETE', `/v1/devices/${third.state.id}`)))
      .toMatchObject({ status: 403, body: { reason: 'not_primary' } });
    expect((await call('DELETE', own, who, undefined, second.proof('DELETE', own))).status).toBe(200); // tự gỡ
    const mine = `/v1/devices/${primary.state.id}`;
    expect(await call('DELETE', mine, who, undefined, primary.proof('DELETE', mine))).toMatchObject({ status: 409, body: { reason: 'primary' } });
    const promote = `/v1/devices/${third.state.id}/make-primary`;
    expect((await call('POST', promote, who, undefined, primary.proof('POST', promote))).status).toBe(200);
    const list = (await call('GET', '/v1/devices', who)).body;
    expect(list.devices.map((d: { id: string; primary: boolean }) => [d.id, d.primary]).sort()).toEqual([[primary.state.id, false], [third.state.id, true]].sort());
    // Đã gỡ 1 lần; thêm rồi gỡ nữa cho tới hạn mức.
    for (let i = 0; i < 2; i++) {
      const extra = await another(who, third, `May tam ${i}`);
      const path = `/v1/devices/${extra.state.id}`;
      expect((await call('DELETE', path, who, undefined, third.proof('DELETE', path))).status).toBe(200);
    }
    const last = await another(who, third, 'May cuoi');
    const path = `/v1/devices/${last.state.id}`;
    expect(await call('DELETE', path, who, undefined, third.proof('DELETE', path))).toMatchObject({ status: 429, body: { reason: 'too_many_changes' } });
  });

  it('Mất máy chính: đặt lại chờ 24 giờ, máy cũ huỷ được, hết chờ thì mọi máy cũ bị thu hồi và máy mới lên máy chính', async () => {
    const who = await person(a);
    const old = await first(who);
    const lost = browser('Thay the');
    const asked = await call('POST', '/v1/devices/reset', who, { name: 'Thay the', publicKey: lost.jwk });
    expect(asked.status, JSON.stringify(asked)).toBe(200);
    const hours = (new Date(asked.body.effectiveAt).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect((await call('GET', '/v1/devices', who)).body.reset).toMatchObject({ effectiveAt: asked.body.effectiveAt });
    const cancel = '/v1/devices/reset/cancel';
    expect(await call('POST', cancel, who, {}, old.proof('POST', cancel))).toMatchObject({ status: 200, body: { cancelled: true } });
    expect((await call('GET', '/v1/devices', who)).body.reset).toBeNull();

    const again = await call('POST', '/v1/devices/reset', who, { name: 'Thay the', publicKey: lost.jwk });
    expect((await call('GET', `/v1/devices/requests/${again.body.requestId}`, who)).body).toEqual({ status: 'pending' });
    await admin.query(`UPDATE access.device_request SET effective_at = now() - interval '1 minute' WHERE id = $1`, [again.body.requestId]);
    const done = await call('GET', `/v1/devices/requests/${again.body.requestId}`, who);
    expect(done.body).toMatchObject({ status: 'active', seq: 1 });
    lost.state.id = done.body.id;
    const list = (await call('GET', '/v1/devices', who)).body;
    expect(list.devices).toEqual([expect.objectContaining({ id: lost.state.id, primary: true })]);
    const reader = await read(a, await offline(), who);
    expect(await unlock(reader, old)).toMatchObject({ status: 403, reason: 'device_revoked' });
    expect((await unlock(reader, lost)).status).toBe(200);
  });

  it('Cờ trường tắt: không đăng ký được máy; trường khác không thấy máy của trường này', async () => {
    const outsider = await person(b);
    expect(await call('POST', '/v1/devices', outsider, { name: 'May', publicKey: browser().jwk }, undefined, b)).toMatchObject({ status: 403, body: { reason: 'disabled' } });
    expect((await call('GET', '/v1/devices', outsider, undefined, undefined, b)).body).toMatchObject({ enabled: false, devices: [] });
    const who = await person(a);
    expect(await call('POST', '/v1/devices', who, { name: '', publicKey: browser().jwk })).toMatchObject({ status: 400, body: { reason: 'bad_name' } });
    expect(await call('POST', '/v1/devices', who, { name: 'May', publicKey: { kty: 'EC', crv: 'P-256', x: 'a', y: 'b', d: 'khoa-rieng' } })).toMatchObject({ status: 400, body: { reason: 'bad_key' } });
  });

  it('Số trang đọc từ đệm được ghi vào thống kê ẩn danh, cần vé còn sống', async () => {
    const who = await person(a);
    const reader = await read(a, await offline(), who);
    const sent = await api(a, '/v1/read-sessions/cache-events', { ticket: reader.ticket, events: [{ page: 1, at: 1, key: 'a' }, { page: 2, at: 2, key: 'b' }, { nope: true }] }, who);
    expect(sent).toMatchObject({ status: 200, body: { accepted: 2 } });
    const { rows } = await admin.query(`SELECT coalesce(sum(count), 0)::int AS n FROM analytics.usage_daily WHERE tenant_id = $1 AND name = 'reading.cached_page'`, [a.id]);
    expect(rows[0].n).toBe(2);
    expect((await api(a, '/v1/read-sessions/cache-events', { ticket: 'x'.repeat(43), events: [] }, who)).status).toBe(404);
    expect((await api(a, '/v1/read-sessions/cache-events', { ticket: reader.ticket, events: 'x' }, who)).status).toBe(400);
  });
});
