import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ObjectStorage, provisionTenant } from '@unilib/storage';
import { TestIdp } from '@unilib/test-idp';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type {} from '../../api/test/global-setup.js'; // kiểu của inject()
import { createApp } from '../../api/src/app.js';
import { ReadSessions } from '../../api/src/modules/access/public.js';
import { Ingestion, Uploads } from '../../api/src/modules/repository/public.js';
import { TenantContext } from '../../api/src/tenancy/tenant-context.js';
import { makePdf } from '../../api/test/pdf.mjs';
import { createSchool, type School } from '../../api/test/schools.js';
import { createGateway } from '../src/app.js';
import { parseRange } from '../src/range.js';

// API, cổng phát tệp, PostgreSQL, SeaweedFS và ClamAV đều là bản thật.
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const KEY = 'k'.repeat(40);
const PAGES = 10;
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

interface Policy { level: string; limit?: number; download?: boolean; valid?: string; embargo?: string; affiliations?: string[]; onsite?: boolean; courses?: string[] }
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
    `INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, embargo_until, affiliations, onsite_only, course_ids)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid[])`,
    [school.id, object, licence, policy.level, policy.embargo ?? null, policy.affiliations ?? null, policy.onsite ?? false, policy.courses ?? null]);
  const key = `${object}/1/reading`;
  await worker.put(school.slug, 'serving', key, shared, shared.length, 'application/pdf');
  await admin.query(
    `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, page_count, scan_status)
     VALUES ($1, $2, 1, 'reading', $3, 'application/pdf', $4, sha256('x'), $5, 'clean')`, [school.id, object, key, shared.length, PAGES]);
  return object;
}
const files = new Map<string, Buffer>();
let worker: ObjectStorage;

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
function media(school: School, path: string, options: { ticket?: string; cookie?: string; range?: string; form?: string; origin?: string | null; method?: string } = {}): Promise<Reply> {
  const { ticket, cookie, range, form, origin = `http://${school.host}` } = options;
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      port: gatewayPort, host: '127.0.0.1', path, method: options.method ?? (path === '/v1/content' ? 'GET' : 'POST'),
      headers: {
        host: `media.${school.host}:${gatewayPort}`, ...(origin && { origin }), ...(ticket && { authorization: `Bearer ${ticket}` }),
        ...(cookie && { cookie }), ...(range && { range }), ...(form && { 'content-type': 'application/x-www-form-urlencoded', 'content-length': form.length }),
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
    request.on('error', reject).end(form);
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
  return { ticket, cookie, get: (range: string) => media(school, '/v1/content', { ticket, cookie, range }) };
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
  Object.assign(process.env, {
    DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: KEY, READ_PAGES_PER_HOUR: '20', TRUSTED_PROXIES: '127.0.0.1',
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
    const object = await document(a, { level: 'read_online' });
    const opened = await start(a, object, who);
    expect(opened).toMatchObject({ allow: true, download: false, watermark: true, session: { expiresInSeconds: 300 } });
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
    const reader = await read(a, await document(a, { level: 'authenticated' }), await person(a));
    const range = 'bytes=0-9';
    expect((await media(a, '/v1/content', { ticket: reader.ticket, range })).reason).toBe('ticket_other_device');
    const thief = await read(a, await document(a, { level: 'authenticated' }), await person(a));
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
    const object = await document(a, { level: 'read_online' });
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
    const object = await document(a, { level: 'authenticated' });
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
    for (const level of ['authenticated', 'read_online']) expect((await download({ level })).reason).toBe('no_download');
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
    expect((await one.get('bytes=0-9')).reason).toBe('ticket_unknown');
    expect((await two.get('bytes=0-9')).status).toBe(206);
    expect((await start(a, object, await person(a))).reason).toBe('no_copies');
  });

  it('Bỏ đi không đóng: lượt quá hạn tự nhả, quay lại thì phải xin chỗ lại', async () => {
    const object = await document(a, { level: 'controlled_loan', limit: 1 });
    const [gone, next] = [await person(a), await person(a)];
    const reader = await read(a, object, gone);
    await admin.query(`UPDATE access.digital_loan SET starts_at = now() - interval '1 hour', due_at = now() - interval '1 minute' WHERE digital_object_id = $1`, [object]);
    expect((await reader.get('bytes=0-9')).reason).toBe('loan_expired');
    const taken = await read(a, object, next);
    expect((await api(a, '/v1/read-sessions/renew', { ticket: reader.ticket }, gone)).body).toMatchObject({ allow: false, reason: 'no_copies' });
    expect((await taken.get('bytes=0-9')).status).toBe(206);
  });
});

describe('Nhịp đọc', () => {
  // Ngưỡng của bài thử: 20 trang/giờ thì chậm, 40 trang/giờ thì ngừng; mỗi tài liệu 10 trang.
  const whole = `bytes=0-${pdf.length - 1}`;

  it('Đọc lại một tài liệu nhiều lần không bị tính dồn', async () => {
    const reader = await read(a, await document(a, { level: 'read_online' }), await person(a));
    for (let i = 0; i < 8; i++) expect((await reader.get(whole)).status).toBe(206);
  });

  it('Lấy hàng loạt tài liệu: chậm lại rồi bị ngừng; người khác không bị ảnh hưởng', async () => {
    const who = await person(a);
    const took: number[] = [];
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const reader = await read(a, await document(a, { level: 'read_online' }), who);
      const at = performance.now();
      const reply = await reader.get(whole);
      took.push(performance.now() - at);
      statuses.push(reply.status);
      if (i === 4) expect(reply).toMatchObject({ reason: 'too_fast', headers: { 'retry-after': '600' } });
    }
    expect(statuses).toEqual([206, 206, 206, 206, 429]);
    expect(Math.max(took[0]!, took[1]!)).toBeLessThan(1_000);
    expect(took[2]).toBeGreaterThan(1_400);
    const other = await read(a, await document(a, { level: 'read_online' }), await person(a));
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
