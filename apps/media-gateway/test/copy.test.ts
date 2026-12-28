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
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import type {} from '../../api/test/global-setup.js'; // kiểu của inject()
import { createApp } from '../../api/src/app.js';
import { makePdf } from '../../api/test/pdf.mjs';
import { createSchool, type School } from '../../api/test/schools.js';
import { createGateway } from '../src/app.js';

// Tải bản sao đã duyệt (docs/dac-ta/repo-chuan-yeu-cau-ban-sao.md): API, cổng phát tệp, PostgreSQL và SeaweedFS đều là bản thật.
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const KEY = 'k'.repeat(40);
const pdf = makePdf({ pages: 2 });
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-ban-sao-'));
let admin: pg.Pool;
let app: NestFastifyApplication;
let gateway: FastifyInstance;
let port: number;
let idp: TestIdp;
let school: School;
let object: string;
let reader: string;
let manager: string;

async function person(role: string | null): Promise<string> {
  const sub = randomUUID();
  const { rows } = await admin.query(`INSERT INTO iam.person (tenant_id, idp_subject, full_name) VALUES ($1, $2, 'Người thử') RETURNING id`, [school.id, sub]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, rows[0].id, role]);
  return idp.accessToken(sub, `${role ? 'admin' : 'web'}-${school.slug}`);
}
const api = async (path: string, token: string, body: object) =>
  (await app.inject({ method: 'POST', url: path, payload: body, headers: { host: school.host, authorization: `Bearer ${token}` } })).json();

interface Reply { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }
const seen: Reply[] = [];
/** Gọi như trình duyệt đang mở cổng của trường. */
function media(path: string, { cookie, form = '', origin = `http://${school.host}`, method = 'POST' }: { cookie?: string; form?: string; origin?: string | null; method?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      port, host: '127.0.0.1', path, method,
      headers: {
        host: `media.${school.host}:${port}`, ...(origin && { origin }), ...(cookie && { cookie }),
        ...(method === 'POST' && { 'content-type': 'application/x-www-form-urlencoded', 'content-length': form.length }),
      },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk)).on('error', reject).on('end', () => {
        const reply = { status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) };
        seen.push(reply);
        resolve(reply);
      });
    });
    request.on('error', reject).end(form || undefined);
  });
}
const reason = ({ status, body }: Reply) => [status, JSON.parse(body.toString()).reason];
const browser = async () => {
  const reply = await media('/v1/copy/prepare');
  expect(reply.status).toBe(200);
  return { cookie: String(reply.headers['set-cookie']).split(';')[0] as string, device: JSON.parse(reply.body.toString()).device as string, raw: String(reply.headers['set-cookie']) };
};
const download = (ticket: string, cookie?: string, origin?: string | null) => media('/v1/copy/download', { form: `ticket=${ticket}`, ...(cookie && { cookie }), ...(origin !== undefined && { origin }) });

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  idp = await TestIdp.start({});
  school = await createSchool(admin, 'cop');
  await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'media', true, now())`, [`media.${school.host}`, school.id]);
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`,
    [school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' }]);
  await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'request_copy', true)`, [school.id]);
  [reader, manager] = [await person(null), await person('repository_manager')];
  await provisionTenant(school.slug, { endpoint: S3, admin: S3_ADMIN, secretsDir, retentionDays: 1 });
  object = randomUUID();
  const key = `${object}/1/reading`;
  await new ObjectStorage(S3, secretsDir, 'worker').put(school.slug, 'serving', key, pdf, pdf.length, 'application/pdf');
  await admin.query(`INSERT INTO repository.digital_object (tenant_id, id, instance_id, label) VALUES ($1, $2, $3, 'Toàn văn')`, [school.id, object, school.instanceId]);
  await admin.query(
    `WITH l AS (INSERT INTO access.licence (tenant_id, name, basis, valid, allow_download) VALUES ($1, 'x', 'author_grant', '[2020-01-01,)', true) RETURNING id)
     INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, embargo_until) SELECT $1, $2, id, 'open', '2999-01-01' FROM l`, [school.id, object]);
  await admin.query(
    `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, page_count, scan_status)
     VALUES ($1, $2, 1, 'reading', $3, 'application/pdf', $4, sha256('x'), 2, 'clean')`, [school.id, object, key, pdf.length]);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: KEY, S3_ENDPOINT: S3, SECRETS_DIR: secretsDir });
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  gateway = createGateway({ apiUrl: `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`, apiKey: KEY, s3Endpoint: S3, secretsDir, allowHttp: true });
  await gateway.listen({ port: 0, host: '127.0.0.1' });
  port = (gateway.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await gateway?.close();
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  rmSync(secretsDir, { recursive: true });
});

it('Từ gửi, duyệt tới tải: chỉ lần tải có vé đúng mới phát PDF, mọi đường khác không có byte nào của tệp', async () => {
  const mine = await browser();
  expect(mine.raw).toMatch(/HttpOnly; SameSite=Strict/);
  expect(mine.raw).not.toContain(mine.device); // trình duyệt chỉ đưa băm cho cổng bạn đọc

  // Chưa duyệt.
  const { id } = await api('/v1/copy-requests', reader, { objectId: object, reason: 'Làm luận văn' });
  expect((await api(`/v1/copy-requests/${id}/start`, reader, { device: mine.device })).ticket).toBeUndefined();
  expect(reason(await download('A'.repeat(43), mine.cookie))).toEqual([401, 'ticket_unknown']);
  expect(reason(await download('', mine.cookie))).toEqual([401, 'ticket_unknown']);
  expect(reason(await media(`/server/api/core/bitstreams/${object}/content`, { method: 'GET' }))).toEqual([401, 'restricted']);

  await api(`/v1/admin/copy-requests/${id}/approve`, manager, { downloads: 2 });
  const { ticket } = await api(`/v1/copy-requests/${id}/start`, reader, { device: mine.device });
  expect(ticket).toMatch(/^[\w-]{43}$/);
  // Vé bản sao không dùng được ở các đường của trình đọc, và ngược lại không có vé đọc nào.
  expect(reason(await media('/v1/download', { form: `ticket=${ticket}`, cookie: mine.cookie }))).toEqual([401, 'ticket_unknown']);
  // Người khác chép vé: không cookie, hoặc cookie của trình duyệt khác; hay trang web lạ gửi biểu mẫu tới.
  expect(reason(await download(ticket))).toEqual([403, 'ticket_other_device']);
  expect(reason(await download(ticket, (await browser()).cookie))).toEqual([403, 'ticket_other_device']);
  expect(reason(await download(ticket, mine.cookie, 'http://la.example'))).toEqual([403, 'origin']);
  expect(reason(await download(ticket, mine.cookie, null))).toEqual([403, 'origin']);
  expect(seen.filter(({ body }) => body.includes('%PDF'))).toEqual([]);

  const file = await download(ticket, mine.cookie);
  expect(file.status).toBe(200);
  expect(file.body.equals(pdf)).toBe(true);
  expect(file.headers).toMatchObject({
    'content-type': 'application/pdf', 'content-length': String(pdf.length), 'x-robots-tag': 'noindex', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
  });
  expect(file.headers['content-disposition']).toMatch(/^attachment; filename="/);
  expect(JSON.stringify(file.headers)).not.toContain(object); // không lộ khoá trong kho

  expect(reason(await download(ticket, mine.cookie))).toEqual([401, 'ticket_used']);
  expect(seen.filter(({ body }) => body.includes('%PDF'))).toHaveLength(1);
});

it('Cookie đã có thì giữ nguyên, để không cắt phiên đọc đang mở ở cùng trình duyệt', async () => {
  const first = await browser();
  const again = await media('/v1/copy/prepare', { cookie: first.cookie });
  expect(String(again.headers['set-cookie']).split(';')[0]).toBe(first.cookie);
  expect(JSON.parse(again.body.toString()).device).toBe(first.device);
  expect(reason(await media('/v1/copy/prepare', { origin: 'http://la.example' }))).toEqual([403, 'origin']);
});
