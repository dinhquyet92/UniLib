// Ghi và gom lượt dùng theo COUNTER (docs/dac-ta/bao-quan-thong-ke.md, mục 3.3), và GET /v1/analytics/usage.
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/database.js';
import { createPool } from '../src/database/pool.js';
import { UsageSink } from '../src/modules/analytics/public/usage.js';
import { ROBOT_PATTERNS } from '../src/modules/analytics/robots/list.js';
import { isRobot } from '../src/modules/analytics/robots/match.js';
import { UsageRollup } from '../src/modules/analytics/usage-rollup.js';
import { PublicFiles } from '../src/modules/access/public.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const HASH = (n: number) => Buffer.alloc(16, n);

let admin: pg.Pool;
let worker: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let sink: UsageSink;
let context: TenantContext;

const rows = async (text: string, values: unknown[] = []) => (await admin.query(text, values)).rows;
const events = (school: School) => rows('SELECT * FROM analytics.usage_event WHERE tenant_id = $1 ORDER BY at, id', [school.id]);
const clear = async () => {
  await sink.flush();
  for (const table of ['usage_event', 'item_usage_daily', 'usage_excluded_daily', 'setting_counter']) await admin.query(`DELETE FROM analytics.${table}`);
};
/** Đúng như lúc chạy: việc gom dùng tài khoản worker, API không đọc được lượt dùng thô. */
const collect = (school = a) => context.run(school, () => new UsageRollup(new Database(worker, context)).collect());
/** Giờ Việt Nam của hôm qua, để không vướng ranh giới ngày dù chạy lúc nào. */
const event = (instance: string, kind: string, time: string, who = 1, { bot = false, daysAgo = 1, school = a } = {}) => admin.query(
  `INSERT INTO analytics.usage_event (tenant_id, at, instance_id, kind, subject_hash, bot)
   VALUES ($1, (((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - $6::int) + $4::time) AT TIME ZONE 'Asia/Ho_Chi_Minh', $2, $3, $5, $7)`,
  [school.id, instance, kind, time, HASH(who), daysAgo, bot]);
const daily = (instance: string) => rows(
  `SELECT total_investigations ti, unique_investigations ui, total_requests tr, unique_requests ur FROM analytics.item_usage_daily WHERE instance_id = $1 ORDER BY day`, [instance]);

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  worker = createPool({ url: inject('workerUrl'), max: 2 } as Parameters<typeof createPool>[0]);
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'ld'), await createSchool(admin, 'ldb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1', TRUSTED_PROXIES: '127.0.0.1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  sink = app.get(UsageSink, { strict: false });
  context = app.get(TenantContext);
});
afterAll(async () => {
  delete process.env.TRUSTED_PROXIES;
  await app?.close();
  await Promise.all([idp.stop(), worker.end(), admin.end()]);
});

describe('Robot theo danh sách COUNTER', () => {
  it('Nhận ra robot và công cụ tải, không nhận nhầm trình duyệt và LMS', () => {
    expect(ROBOT_PATTERNS.length).toBeGreaterThan(300);
    for (const agent of ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'curl/8.5.0', 'python-requests/2.32', '', null]) {
      expect(isRobot(agent), String(agent)).toBe(true);
    }
    for (const agent of [
      CHROME, 'LMS-DSpace/1.0',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
    ]) expect(isRobot(agent), agent).toBe(false);
  });
});

describe('Ghi lượt dùng', () => {
  const view = (ip: string, agent = CHROME, school = a, id = school.instanceId) => app.inject({
    url: `/v1/instances/${id}`, headers: { host: school.host, 'user-agent': agent, 'x-forwarded-for': ip },
  });

  it('Xem trang biểu ghi: một investigation, phân biệt người bằng băm, không lưu IP, user-agent hay mã người', async () => {
    await clear();
    expect((await view('203.0.113.9')).statusCode).toBe(200);
    expect((await view('203.0.113.9')).statusCode).toBe(200);
    await view('203.0.113.10');
    await view('203.0.113.9', 'Googlebot/2.1');
    expect((await view('203.0.113.9', CHROME, a, randomUUID())).statusCode).toBe(404);
    expect(await events(a)).toEqual([]); // chưa tới lần ghi
    await sink.flush();
    const found = await events(a);
    expect(found.map((e) => [e.instance_id, e.kind, e.bot])).toEqual([
      [a.instanceId, 'investigation', false], [a.instanceId, 'investigation', false], [a.instanceId, 'investigation', false], [a.instanceId, 'investigation', true],
    ]);
    const hashes = found.map((e) => e.subject_hash.toString('hex'));
    expect([hashes[0] === hashes[1], hashes[0] === hashes[2]]).toEqual([true, false]);
    expect(Object.keys(found[0]).sort()).toEqual(['at', 'bot', 'digital_object_id', 'id', 'instance_id', 'kind', 'subject_hash', 'tenant_id']);
    expect(JSON.stringify(found)).not.toMatch(/203\.0\.113|Mozilla|Googlebot/);
  });

  it('Cùng một người ở hai trường ra hai băm khác nhau', async () => {
    await clear();
    await view('203.0.113.9');
    await view('203.0.113.9', CHROME, b);
    await sink.flush();
    const [[one], [two]] = [await events(a), await events(b)];
    expect(one.subject_hash.equals(two.subject_hash)).toBe(false);
  });

  it('record() đồng bộ, đứng ngoài giao dịch của đường đọc: đường đọc hoàn tác hay chưa xong thì lượt dùng vẫn ghi được', async () => {
    await clear();
    const db = app.get(Database);
    await context.run(a, () => db.transaction(async () => {
      expect(sink.record({ kind: 'request', instanceId: a.instanceId })).toBeUndefined();
      await sink.flush();
      expect(await events(a)).toHaveLength(1); // kết nối khác đã thấy, dù giao dịch này còn mở
      throw new Error('hoàn tác');
    })).catch(() => undefined);
    expect(await events(a)).toHaveLength(1);
  });

  it('Lỗi khi đếm không làm hỏng việc đọc; ngoài ngữ cảnh trường thì chỉ báo nhật ký', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => sink.record({ kind: 'request', instanceId: a.instanceId })).not.toThrow();
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('Bộ đệm đầy: bỏ lượt mới và đếm số đã bỏ', async () => {
    await clear();
    context.run(a, () => {
      for (let i = 0; i < 5_007; i++) sink.record({ kind: 'investigation', instanceId: a.instanceId });
    });
    await sink.flush();
    expect(await events(a)).toHaveLength(5_000);
    expect(await rows('SELECT dropped FROM analytics.usage_excluded_daily WHERE tenant_id = $1', [a.id])).toEqual([{ dropped: 7 }]);
  });

  it('CSDL từ chối thì giữ lại cho lần ghi sau', async () => {
    await clear();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = vi.spyOn(app.get(Database), 'transaction').mockRejectedValueOnce(new Error('CSDL nghẽn'));
    context.run(a, () => sink.record({ kind: 'request', instanceId: a.instanceId }));
    await sink.flush();
    expect(await events(a)).toEqual([]);
    broken.mockRestore();
    log.mockRestore();
    await sink.flush();
    expect(await events(a)).toHaveLength(1);
  });

  it('Tệp mở: tính một request; hỏi thăm hoặc xin tiếp một dải thì không', async () => {
    await clear();
    const { id: object } = (await rows(`INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, 'Toàn văn') RETURNING id`, [a.id, a.instanceId]))[0];
    await admin.query(`INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, page_count, scan_status)
                       VALUES ($1, $2, 1, 'reading', 'x', 'application/pdf', 1000, decode(repeat('00', 32), 'hex'), 4, 'clean')`, [a.id, object]);
    const files = app.get(PublicFiles, { strict: false });
    expect((await context.run(a, () => files.grant(object))).ok).toBe(false); // chưa mở cho ai: từ chối, không đếm
    const { id: licence } = (await rows(`INSERT INTO access.licence (tenant_id, name, basis, valid, allow_download) VALUES ($1, 'x', 'open_licence', '[2020-01-01,)', true) RETURNING id`, [a.id]))[0];
    await admin.query(`INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level) VALUES ($1, $2, $3, 'open')`, [a.id, object, licence]);
    expect((await context.run(a, () => files.grant(object, false))).ok).toBe(true);
    expect((await context.run(a, () => files.grant(object))).ok).toBe(true);
    await sink.flush();
    expect((await events(a)).map((e) => [e.instance_id, e.digital_object_id, e.kind])).toEqual([[a.instanceId, object, 'request']]);
  });
});

describe('Gom lượt dùng', () => {
  it('Bấm đúp trong 30 giây tính một, 31 giây tính hai; mỗi người mỗi giờ một lượt duy nhất; chạy lại ra cùng số', async () => {
    await clear();
    const [near, far, mixed, chain] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as [string, string, string, string];
    await event(near, 'request', '09:00:00');
    await event(near, 'request', '09:00:29');
    await event(far, 'request', '09:00:00');
    await event(far, 'request', '09:00:31');
    await event(far, 'request', '10:00:00');
    await event(far, 'request', '09:00:10', 2);
    await event(far, 'request', '09:00:10', 3, { bot: true });
    // Xem rồi mở đọc trong 30 giây là hai việc khác nhau, không phải bấm đúp.
    await event(mixed, 'investigation', '09:00:00');
    await event(mixed, 'request', '09:00:10');
    // Bấm đúp vắt qua đầu giờ: giữ lần sau, nên duy nhất không vượt tổng.
    await event(chain, 'request', '09:59:50');
    await event(chain, 'request', '10:00:10');
    await collect();
    const expected = [[{ ti: 1, ui: 1, tr: 1, ur: 1 }], [{ ti: 4, ui: 3, tr: 4, ur: 3 }], [{ ti: 2, ui: 1, tr: 1, ur: 1 }], [{ ti: 1, ui: 1, tr: 1, ur: 1 }]];
    const all = () => Promise.all([near, far, mixed, chain].map(daily));
    expect(await all()).toEqual(expected);
    await Promise.all([collect(), collect()]);
    expect(await all()).toEqual(expected);
    expect(await rows('SELECT robots FROM analytics.usage_excluded_daily WHERE tenant_id = $1', [a.id])).toEqual([{ robots: 1 }]);
  });

  it('Lượt đến sau được cộng thêm; worker nghỉ nhiều ngày thì tính bù; xoá lượt dùng thô quá 35 ngày và khoá cũ', async () => {
    await clear();
    const item = randomUUID();
    await event(item, 'request', '09:00:00', 1, { daysAgo: 20 });
    await event(item, 'request', '09:00:00', 1, { daysAgo: 40 });
    await admin.query(`INSERT INTO analytics.usage_key (tenant_id, day, key) VALUES ($1, current_date - 5, sha256('x')) ON CONFLICT DO NOTHING`, [a.id]);
    await collect();
    expect(await daily(item)).toHaveLength(1);
    expect(await events(a)).toHaveLength(1);
    expect(await rows('SELECT day FROM analytics.usage_key WHERE tenant_id = $1 AND day < current_date - 2', [a.id])).toEqual([]);
    const [state] = await rows(`SELECT counter_since = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 40 AS first FROM analytics.setting_counter WHERE tenant_id = $1`, [a.id]);
    expect(state.first).toBe(true);

    await admin.query(`UPDATE analytics.setting_counter SET rolled_at = now() - interval '9 days' WHERE tenant_id = $1`, [a.id]);
    await event(item, 'request', '09:00:00', 1, { daysAgo: 8 });
    await event(item, 'request', '09:00:00', 1, { daysAgo: 1 });
    await collect();
    expect(await daily(item)).toHaveLength(3);
  });
});

describe('GET /v1/analytics/usage', () => {
  const person = async (school: School, role: string) => {
    const code = `ld${randomUUID().slice(0, 8)}`;
    const [{ id }] = await rows(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Cán bộ') RETURNING id`, [school.id, code]);
    await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
    return idp.accessToken(code, 'admin');
  };
  const get = async (token: string, query = '', school = a) => {
    const reply = await app.inject({ url: `/v1/analytics/usage${query}`, headers: { host: school.host, authorization: `Bearer ${token}` } });
    return { status: reply.statusCode, body: reply.json() };
  };

  it('Đúng vai trò, theo cờ, chặn kỳ sai; ẩn nhóm dưới 5; không lẫn trường', async () => {
    await clear();
    const [analyst, analystB, desk] = [await person(a, 'analyst'), await person(b, 'analyst'), await person(a, 'circulation_manager')];
    expect((await get(desk)).status).toBe(403);
    expect((await get(analyst)).body).toEqual({ enabled: false });
    for (const school of [a, b]) await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'analytics', true)`, [school.id]);
    for (const query of ['?from=2026-13', '?to=2999-01', '?from=2020-01&to=2024-01', '?from=2025-05&to=2025-04', '?group=person']) {
      expect((await get(analyst, query)).status, query).toBe(422);
    }

    const add = async (title: string, kind: string, day: string, [ti, ui, tr, ur]: number[]) => {
      const [{ id }] = await rows(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, $2, $3, 'public', now()) RETURNING id`, [a.id, kind, title]);
      await admin.query('INSERT INTO analytics.item_usage_daily VALUES ($1, $2, $3, $4, $5, $6, $7)', [a.id, day, id, ti, ui, tr, ur]);
      return id as string;
    };
    const thesis = await add('Luận văn hay', 'thesis', '2025-03-10', [20, 12, 9, 4]);
    await add('Sách ít đọc', 'book', '2025-04-10', [3, 3, 2, 2]);
    await add('Bài báo', 'article', '2025-04-11', [40, 30, 20, 15]);
    const [{ id: collection }] = await rows(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, 'lv', '{"vi":"Luận văn thạc sĩ"}') RETURNING id`, [a.id]);
    await admin.query('INSERT INTO catalog.instance_collection (tenant_id, instance_id, collection_id) VALUES ($1, $2, $3)', [a.id, thesis, collection]);
    await admin.query(`INSERT INTO analytics.usage_excluded_daily (tenant_id, day, robots) VALUES ($1, '2025-04-01', 77)`, [a.id]);

    const { body } = await get(analyst, '?from=2025-03&to=2025-05');
    expect(body).toMatchObject({ enabled: true, robots: 77, dropped: 0, totals: { totalInvestigations: 63, uniqueInvestigations: 45, totalRequests: 31, uniqueRequests: 21 } });
    expect(body.rows.map((r: { key: string; totalRequests: number }) => [r.key, r.totalRequests])).toEqual([['2025-03', 9], ['2025-04', 22], ['2025-05', 0]]);
    expect(body.top.map((t: { title: string; totalRequests: number; uniqueRequests: number | null }) => [t.title, t.totalRequests, t.uniqueRequests])).toEqual([['Bài báo', 20, 15], ['Luận văn hay', 9, null]]);

    const byType = (await get(analyst, '?from=2025-03&to=2025-05&group=type')).body.rows;
    // Chỉ sách dưới 5 thì ẩn thêm nhóm nhỏ kế tiếp, để không trừ ra được từ tổng.
    expect(byType.map((r: { key: string; totalRequests: number | null }) => [r.key, r.totalRequests])).toEqual([['article', 20], ['thesis', null], ['book', null]]);
    const byCollection = (await get(analyst, '?from=2025-03&to=2025-05&group=collection')).body.rows;
    expect(byCollection.map((r: { label: string | null; totalRequests: number | null }) => [r.label, r.totalRequests])).toEqual([[null, 22], ['Luận văn thạc sĩ', 9]]);
    expect((await get(analystB, '?from=2025-03&to=2025-05', b)).body).toMatchObject({ since: null, totals: { totalRequests: 0 }, top: [] });
  });
});
