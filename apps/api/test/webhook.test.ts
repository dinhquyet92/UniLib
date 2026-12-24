import { createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { Relay } from '../src/modules/events/relay.js';
import { signature } from '../src/modules/events/webhook-keys.js';
import { WebhookSender } from '../src/modules/events/webhook-sender.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

const LOAN = 'vn.edu.unilib.loan.created.v1';
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-thu-'));
interface Hit { readonly path: string; readonly headers: IncomingHttpHeaders; readonly text: string }
const hits: Hit[] = [];
/** Mã trả về theo đường dẫn; null là không trả lời gì, đóng kết nối. */
let answer: (path: string) => number | null = () => 204;
let receiver: Server;
let origin: string;
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let keeper: string;
const never = new AbortController().signal;
vi.spyOn(console, 'error').mockImplementation(() => {});

const as = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);
const send = (school = a) => as(school, () => app.get(WebhookSender, { strict: false }).run(never));
const emit = async (type = LOAN, data: object = { personCode: 'SV1', personId: randomUUID(), dueAt: '2026-10-05T16:59:59Z' }, school = a) => {
  const { rows: [{ id }] } = await admin.query(
    'INSERT INTO platform.outbox (tenant_id, type, subject, data) VALUES ($1, $2, $3, $4) RETURNING id', [school.id, type, `loans/${randomUUID()}`, data]);
  await as(school, () => app.get(Relay, { strict: false }).run(never));
  return id as string;
};
const dueNow = () => admin.query(`UPDATE platform.webhook_delivery SET next_attempt_at = now() WHERE status = 'queued'`);
const row = async (event: string) => (await admin.query('SELECT * FROM platform.webhook_delivery WHERE event_id = $1', [event])).rows[0];

async function member(school: School, ...roles: string[]): Promise<string> {
  const code = `wh${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người thử') RETURNING id`, [school.id, code]);
  for (const role of roles) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return idp.accessToken(code, 'admin');
}
async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path = '', payload?: object, { token = keeper, school = a } = {}) {
  const reply = await app.inject({ method, url: `/v1/webhooks${path}`, headers: { host: school.host, authorization: `Bearer ${token}` }, ...(payload && { payload }) });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}
const create = async (path = '/nhan', types = [LOAN]) => {
  const made = await call('POST', '', { name: 'LMS', url: `${origin}${path}`, types });
  expect(made.status).toBe(201);
  return made.body as { id: string; secret: string };
};
/** Kiểm chữ ký như bên nhận. */
const signedBy = (secret: string, { headers, text }: Hit) => {
  const [t, ...sums] = String(headers['x-unilib-signature']).split(',');
  expect(Math.abs(Number(t!.slice(2)) - Date.now() / 1000)).toBeLessThan(300);
  return sums.includes(`v1=${createHmac('sha256', secret).update(`${t!.slice(2)}.${text}`).digest('hex')}`);
};

beforeAll(async () => {
  receiver = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      hits.push({ path: request.url!, headers: request.headers, text: Buffer.concat(chunks).toString() });
      const status = answer(request.url!);
      if (status === null) return request.socket.destroy();
      response.writeHead(status, status === 302 ? { location: `${origin}/noi-khac` } : {}).end('nội dung bí mật bên trong');
    });
  });
  await new Promise<void>((resolve) => void receiver.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;

  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'wha'), await createSchool(admin, 'whb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  }
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'lms', '{"webhook_hosts":["127.0.0.1"]}')`, [a.id]);
  mkdirSync(join(secretsDir, a.slug));
  writeFileSync(join(secretsDir, a.slug, 'webhook-key'), `${'k'.repeat(40)}\n`);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1', SECRETS_DIR: secretsDir });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  keeper = await member(a, 'webhook_admin');
});
beforeEach(async () => {
  hits.length = 0;
  answer = () => 204;
  await admin.query('DELETE FROM platform.webhook_endpoint');
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end(), new Promise((resolve) => receiver.close(resolve))]);
  rmSync(secretsDir, { recursive: true });
});

describe('Khai nơi nhận', () => {
  it('Chỉ vai trò webhook_admin; quản trị trường không tự có quyền này', async () => {
    expect((await call('GET', '', undefined, { token: await member(a, 'tenant_admin') })).status).toBe(403);
    expect((await call('GET', '', undefined, { token: await member(a) })).status).toBe(403);
    expect((await call('GET')).status).toBe(200);
  });

  it('Từ chối địa chỉ nội bộ chưa khai, có mật khẩu, sai giao thức, và loại sự kiện không có trong danh sách', async () => {
    const bad = async (url: string) => (await call('POST', '', { name: 'X', url, types: [LOAN] })).body.fields?.url;
    for (const url of ['http://10.0.0.5/x', 'http://169.254.169.254/latest', 'http://[::1]/x', 'http://localhost:3000/', 'http://2130706434/']) expect(await bad(url), url).toContain('mạng nội bộ');
    expect(await bad('https://ai:matkhau@lms.example/x')).toContain('không được kèm');
    expect(await bad('ftp://lms.example/x')).toContain('https://');
    expect(await bad('lms.example')).toContain('https://');
    const { body } = await call('POST', '', { name: ' ', url: 'https://lms.example/x', types: ['vn.edu.unilib.submission.state_changed.v1'] });
    expect(Object.keys(body.fields)).toEqual(['name', 'types']);
  });

  it('Khoá chỉ trả về lúc tạo và lúc xoay, không nằm trong CSDL; mọi thay đổi có nhật ký', async () => {
    const { id, secret } = await create();
    expect(secret).toMatch(/^whsec_[\w-]{43}$/);
    const { rows } = await admin.query('SELECT row_to_json(e)::text AS text FROM platform.webhook_endpoint e');
    expect(rows[0].text).not.toContain(secret);
    expect(JSON.stringify((await call('GET')).body)).not.toContain('whsec_');
    await call('PUT', `/${id}`, { name: 'LMS mới', url: `${origin}/khac`, types: [LOAN], enabled: false });
    await call('POST', `/${id}/key`);
    await call('DELETE', `/${id}`);
    const log = await admin.query('SELECT action, detail::text FROM platform.audit_log WHERE resource = $1 ORDER BY id', [id]);
    expect(log.rows.map(({ action }) => action.replace('platform.webhook.', ''))).toEqual(['created', 'updated', 'key_rotated', 'deleted']);
    expect(JSON.stringify(log.rows)).not.toContain('whsec_');
  });

  it('Trường chưa có khoá gốc thì chưa khai được; trường khác không thấy và không sửa được', async () => {
    const { id } = await create();
    const other = { token: await member(b, 'webhook_admin'), school: b };
    expect((await call('GET', '', undefined, other)).body).toMatchObject({ ready: false, endpoints: [] });
    expect((await call('POST', '', { name: 'X', url: 'https://lms.example/x', types: [LOAN] }, other)).body.code).toBe('no_key');
    for (const [method, path] of [['DELETE', ''], ['POST', '/ping'], ['POST', '/replay']] as const) expect((await call(method, `/${id}${path}`, undefined, other)).status).toBe(404);
    expect((await call('GET')).body.endpoints).toHaveLength(1);
  });
});

describe('Gửi đi', () => {
  it('Đúng dạng CloudEvents, có chữ ký kiểm được, không có mã nội bộ của người', async () => {
    const { secret } = await create();
    const id = await emit();
    await emit('vn.edu.unilib.loan.returned.v1'); // không đăng ký loại này
    expect(await send()).toBe(1);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.headers['content-type']).toBe('application/cloudevents+json; charset=utf-8');
    expect(signedBy(secret, hits[0]!)).toBe(true);
    expect(signedBy(`${secret}x`, hits[0]!)).toBe(false);
    expect(JSON.parse(hits[0]!.text)).toEqual({
      specversion: '1.0', id, type: LOAN, source: `/unilib/${a.slug}`, tenant: a.slug, datacontenttype: 'application/json',
      subject: expect.stringMatching(/^loans\//), time: expect.stringMatching(/Z$/), data: { personCode: 'SV1', dueAt: '2026-10-05T16:59:59Z' },
    });
    expect(await send()).toBe(0);
    expect((await call('GET')).body.endpoints[0]).toMatchObject({ sent: 1, waiting: 0, failed: 0, errors: [] });
  });

  it('Xoay khoá: 7 ngày ký bằng cả hai khoá, sau đó chỉ khoá mới', async () => {
    const { id, secret: old } = await create();
    const { body: { secret } } = await call('POST', `/${id}/key`);
    expect(secret).not.toBe(old);
    await emit();
    await send();
    expect([old, secret].map((key) => signedBy(key, hits[0]!))).toEqual([true, true]);
    await admin.query(`UPDATE platform.webhook_endpoint SET old_key_until = now() - interval '1 second'`);
    await emit();
    await send();
    expect([old, secret].map((key) => signedBy(key, hits[1]!))).toEqual([false, true]);
  });

  it('Nơi nhận hỏng: dừng sau một lần gọi, hoãn cả hàng, không ảnh hưởng nơi nhận khác; hồi lại thì gửi đủ', async () => {
    await create('/hong');
    await create('/tot');
    answer = (path) => (path === '/hong' ? null : 200);
    for (let i = 0; i < 3; i++) await emit();
    await send();
    expect(hits.filter(({ path }) => path === '/hong')).toHaveLength(1);
    expect((await call('GET')).body.endpoints[0].errors).toEqual([{ label: 'Cho mượn sách', message: 'Máy chủ ngắt kết nối giữa chừng', count: 1 }]);
    expect(hits.filter(({ path }) => path === '/tot')).toHaveLength(3);
    expect(await send()).toBe(0);
    answer = () => 200;
    await dueNow();
    await send();
    expect(new Set(hits.filter(({ path }) => path === '/hong').map(({ text }) => JSON.parse(text).id)).size).toBe(3);
    expect((await call('GET')).body.endpoints.map(({ sent }: { sent: number }) => sent)).toEqual([3, 3]);
  });

  it('Bên nhận từ chối một sự kiện (4xx) thì sự kiện khác vẫn đi; không theo chuyển hướng, không chép nội dung trả lời', async () => {
    await create();
    answer = () => (hits.length === 1 ? 302 : 200);
    const [first, second] = [await emit(), await emit()];
    await send();
    expect([(await row(first)).status, (await row(second)).status]).toEqual(['queued', 'sent']);
    expect((await row(first)).last_error).toBe('Máy chủ trả về mã 302');
    expect(hits.map(({ path }) => path)).toEqual(['/nhan', '/nhan']);
    expect((await call('GET')).body.endpoints[0].errors).toEqual([{ label: 'Cho mượn sách', message: 'Máy chủ trả về mã 302', count: 1 }]);
  });

  it('Quá 24 giờ thì ngừng và giữ lý do; bấm gửi lại thì gửi tiếp', async () => {
    const { id } = await create();
    answer = () => 503;
    const event = await emit();
    await send();
    await admin.query(`UPDATE platform.webhook_delivery SET next_attempt_at = now(), expires_at = now() - interval '1 second'`);
    expect(await send()).toBe(0);
    expect(await row(event)).toMatchObject({ status: 'failed', last_error: 'Máy chủ trả về mã 503' });
    answer = () => 200;
    expect((await call('POST', `/${id}/replay`)).body).toEqual({ count: 1 });
    await send();
    expect(await row(event)).toMatchObject({ status: 'sent', last_error: null });
  });

  it('Người vận hành rút phép thì địa chỉ nội bộ bị chặn ngay lúc gửi', async () => {
    await create();
    const event = await emit();
    await admin.query(`UPDATE tenancy.integration SET config = '{}' WHERE tenant_id = $1 AND kind = 'lms'`, [a.id]);
    await send();
    await admin.query(`UPDATE tenancy.integration SET config = '{"webhook_hosts":["127.0.0.1"]}' WHERE tenant_id = $1 AND kind = 'lms'`, [a.id]);
    expect(hits).toHaveLength(0);
    expect((await row(event)).last_error).toBe('Địa chỉ nội bộ bị chặn');
  });

  it('Gửi thử tới đúng nơi đó dù không đăng ký loại nào khác; tắt thì không xếp hàng nữa', async () => {
    const { id } = await create();
    await create('/khac');
    expect((await call('POST', `/${id}/ping`)).status).toBe(200);
    await send();
    expect(hits.map(({ path, text }) => [path, JSON.parse(text).type])).toEqual([['/nhan', 'vn.edu.unilib.webhook.ping.v1']]);
    await call('PUT', `/${id}`, { name: 'LMS', url: `${origin}/nhan`, types: [LOAN], enabled: false });
    await emit();
    await send();
    expect(hits.map(({ path }) => path)).toEqual(['/nhan', '/khac']);
    expect((await call('POST', `/${id}/ping`)).status).toBe(404);
  });

  it('Hai worker cùng chạy thì mỗi sự kiện gửi một lần', async () => {
    await create();
    const events = await Promise.all(Array.from({ length: 5 }, () => emit()));
    await Promise.all([send(), send(), send()]);
    expect(hits.map(({ text }) => JSON.parse(text).id).sort()).toEqual(events.sort());
  });
});

it('Chữ ký theo đúng ví dụ trong tài liệu', () => {
  expect(signature(['whsec_vi_du'], '{"id":"1"}', 1_790_000_000)).toBe(
    `t=1790000000,v1=${createHmac('sha256', 'whsec_vi_du').update('1790000000.{"id":"1"}').digest('hex')}`);
});
