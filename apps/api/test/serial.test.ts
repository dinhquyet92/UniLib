import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Serials } from '../src/modules/serial/flow.js';
import { nextIssue, type Pattern, preview } from '../src/modules/serial/forecast.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

const monthly: Pattern = {
  freqUnit: 'month', issuesPerUnit: 1, unitsPerIssue: 1, enum1Caption: 'v.', enum2Caption: 'no.', enum2PerEnum1: 12, chronCaption: null,
  skipMonths: [], firstExpected: '2026-01-15', firstEnum1: 12, firstEnum2: 1, leadDays: 0,
};
const rows = (pattern: Pattern, count: number) => preview(pattern, count).map((p) => `${p.expectedOn} ${p.label}`);

describe('Dự báo số báo (hàm thuần nextIssue)', () => {
  it('hàng tháng, hết tập thì tăng enum1', () => {
    expect(rows({ ...monthly, firstEnum2: 11 }, 4)).toEqual([
      '2026-01-15 v.12 no.11 (2026-01)', '2026-02-15 v.12 no.12 (2026-02)', '2026-03-15 v.13 no.1 (2026-03)', '2026-04-15 v.13 no.2 (2026-04)',
    ]);
  });
  it('hàng quý giữ ngày neo cuối tháng, hai tuần một số', () => {
    expect(rows({ ...monthly, freqUnit: 'quarter', firstExpected: '2026-01-31', enum1Caption: null, enum2PerEnum1: null }, 4))
      .toEqual(['2026-01-31 no.1 (2026-01)', '2026-04-30 no.2 (2026-04)', '2026-07-31 no.3 (2026-07)', '2026-10-31 no.4 (2026-10)']);
    expect(rows({ ...monthly, freqUnit: 'week', unitsPerIssue: 2, firstExpected: '2026-02-20', enum2PerEnum1: null, enum1Caption: null }, 3))
      .toEqual(['2026-02-20 no.1 (2026-02)', '2026-03-06 no.2 (2026-03)', '2026-03-20 no.3 (2026-03)']);
  });
  it('bỏ tháng 7, số kế tiếp vẫn liền số', () => {
    expect(rows({ ...monthly, skipMonths: [7], firstExpected: '2026-05-10', firstEnum2: 5 }, 4))
      .toEqual(['2026-05-10 v.12 no.5 (2026-05)', '2026-06-10 v.12 no.6 (2026-06)', '2026-08-10 v.12 no.7 (2026-08)', '2026-09-10 v.12 no.8 (2026-09)']);
  });
  it('hai số mỗi tháng, chu kỳ năm chỉ ghi năm, độ trễ phát hành', () => {
    expect(rows({ ...monthly, issuesPerUnit: 2, enum1Caption: null, enum2PerEnum1: null }, 3).map((r) => r.slice(0, 10))).toEqual(['2026-01-15', '2026-01-30', '2026-02-14']);
    expect(rows({ ...monthly, freqUnit: 'year', firstExpected: '2026-06-01', enum2PerEnum1: null }, 2)).toEqual(['2026-06-01 v.12 no.1 (2026)', '2027-06-01 v.12 no.2 (2027)']);
    // Nhận chậm hơn phát hành 10 ngày: niên đại theo ngày phát hành (26-1), số sau phát hành 26-2 nên nhận 8-3.
    const lead = preview({ ...monthly, firstExpected: '2026-02-05', leadDays: 10 }, 2);
    expect(lead.map((p) => [p.expectedOn, p.chronMonth])).toEqual([['2026-02-05', 1], ['2026-03-08', 2]]);
  });
  it('nối tiếp từ số trước thì không dựa vào số đầu', () => {
    expect(nextIssue(monthly, { seq: 5, enum1: 12, enum2: 12, expectedOn: '2026-12-15' })).toMatchObject({ seq: 6, enum1: 13, enum2: 1, expectedOn: '2027-01-15' });
  });
});

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let clerk: string;
let reader: string;
let limited: string;
let clerkB: string;
let library: string;
let otherLibrary: string;
let journal: string;
let vendor1: string;
let vendor2: string;
let sub: string;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function person(school: School, role: string | null, libraryId: string | null = null) {
  const code = `tc${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Cán bộ') RETURNING id`, [school.id, code]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, id, role, libraryId]);
  return idp.accessToken(code, 'admin');
}
async function call(token: string | null, method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, school = a, headers: Record<string, string> = {}) {
  const reply = await app.inject({
    method, url: `/v1/serials${path}`,
    headers: { host: school.host, ...(token && { authorization: `Bearer ${token}` }), ...headers }, ...(payload && { payload }),
  });
  const type = String(reply.headers['content-type'] ?? '');
  return { status: reply.statusCode, body: type.includes('json') && reply.body ? reply.json() : null, text: reply.body, type };
}
const issueId = async (seq: number, subscription = sub) =>
  (await admin.query('SELECT id FROM serial.issue WHERE subscription_id = $1 AND seq = $2', [subscription, seq])).rows[0].id as string;
const statusOf = async (id: string) => (await admin.query('SELECT status FROM serial.issue WHERE id = $1', [id])).rows[0].status as string;
const receive = (id: string, body: object = {}, token = clerk) => call(token, 'POST', `/issues/${id}/receive`, body);
const inContext = <T>(school: School, fn: () => Promise<T>) => app.get(TenantContext).run(school, fn);
const serials = () => app.get(Serials, { strict: false });
const events = async (type: string) => (await admin.query(`SELECT data FROM platform.outbox WHERE tenant_id = $1 AND type = $2`, [a.id, type])).rows.map((r) => r.data);

const PATTERN = {
  freqUnit: 'month', firstExpected: '2030-03-15', enum1Caption: 'v.', enum2Caption: 'no.', enum2PerEnum1: 12, firstEnum1: 12, firstEnum2: 1,
};

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  a = await createSchool(admin, 'tc');
  b = await createSchool(admin, 'tcb');
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
    await admin.query(`INSERT INTO tenancy.domain VALUES ($2, $1, 'admin', true, now())`, [school.id, `admin.${school.slug}.example`]);
  }
  library = (await admin.query(`SELECT id FROM iam.library WHERE tenant_id = $1 AND code = 'MAIN'`, [a.id])).rows[0].id;
  otherLibrary = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'ANN', '{"vi":"Phân hiệu"}') RETURNING id`, [a.id])).rows[0].id;
  journal = randomUUID();
  await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES ($1, $2, 'journal', 'Tạp chí thử', 'public', now())`, [a.id, journal]);
  await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'issn', '03178471')`, [a.id, journal]);
  vendor1 = (await admin.query(`INSERT INTO acquisition.vendor (tenant_id, code, name) VALUES ($1, 'NCC1', 'Nhà cung cấp một') RETURNING id`, [a.id])).rows[0].id;
  vendor2 = (await admin.query(`INSERT INTO acquisition.vendor (tenant_id, code, name) VALUES ($1, 'NCC2', 'Nhà cung cấp hai') RETURNING id`, [a.id])).rows[0].id;
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  clerk = await person(a, 'serials_clerk');
  limited = await person(a, 'serials_clerk', otherLibrary);
  reader = await person(a, null);
  clerkB = await person(b, 'serials_clerk');
});
afterAll(async () => {
  await app?.close();
  await idp.stop();
  await admin.end();
});

describe('Tạp chí định kỳ', () => {
  it('cần vai trò; cờ tắt thì đọc báo enabled:false, ghi trả 409 feature_off', async () => {
    expect((await call(null, 'GET', '/subscriptions')).status).toBe(401);
    expect((await call(reader, 'GET', '/subscriptions')).status).toBe(403);
    expect((await call(reader, 'POST', `/issues/${randomUUID()}/receive`, {})).status).toBe(403);
    expect((await call(clerk, 'GET', '/subscriptions')).body).toMatchObject({ enabled: false, subscriptions: [] });
    const off = await call(clerk, 'POST', '/subscriptions', {});
    expect([off.status, off.body.code]).toEqual([409, 'feature_off']);
    expect((await call(null, 'GET', `/subscriptions/${randomUUID()}/holdings?public=1`)).body).toEqual({ enabled: false });
    for (const school of [a, b]) await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'serials', true)`, [school.id]);
  });

  it('tạo đăng ký, xem thử 5 số không ghi, đặt chu kỳ, sinh số hai lần không trùng', async () => {
    const base = { instanceId: journal, vendorId: vendor1, libraryId: library, startsOn: '2030-01-01', barcodePrefix: 'TC1', maxClaims: 2 };
    const notJournal = await call(clerk, 'POST', '/subscriptions', { ...base, instanceId: a.instanceId });
    expect([notJournal.status, notJournal.body.fields.instanceId]).toEqual([422, 'Biểu ghi này không phải tạp chí']);
    expect((await call(clerk, 'POST', '/subscriptions', { ...base, loanType: 'la' })).status).toBe(422);
    const made = await call(clerk, 'POST', '/subscriptions', base);
    expect(made.status).toBe(201);
    sub = made.body.id;

    const dry = await call(clerk, 'PUT', `/subscriptions/${sub}/pattern`, { ...PATTERN, preview: true });
    expect(dry.body.saved).toBe(false);
    expect(dry.body.preview).toHaveLength(5);
    expect(dry.body.preview[0]).toMatchObject({ label: 'v.12 no.1 (2030-03)', expectedOn: '2030-03-15' });
    expect((await admin.query('SELECT count(*)::int AS n FROM serial.pattern WHERE subscription_id = $1', [sub])).rows[0].n).toBe(0);
    expect((await call(clerk, 'PUT', `/subscriptions/${sub}/pattern`, { ...PATTERN, skipMonths: [13] })).status).toBe(422);
    expect((await call(clerk, 'POST', `/subscriptions/${sub}/forecast`, { until: '2030-09-30' })).body.code).toBe('no_pattern');
    expect((await call(clerk, 'PUT', `/subscriptions/${sub}/pattern`, PATTERN)).body).toMatchObject({ saved: true, regenerated: 0 });

    const first = await call(clerk, 'POST', `/subscriptions/${sub}/forecast`, { until: '2030-09-30' });
    expect(first.body.created).toBe(7);
    expect((await call(clerk, 'POST', `/subscriptions/${sub}/forecast`, { until: '2030-09-30' })).body.created).toBe(0);
    expect((await call(clerk, 'POST', `/subscriptions/${sub}/forecast`, { until: '2030-10-31' })).body.created).toBe(1);
    const list = await call(clerk, 'GET', `/subscriptions/${sub}/issues?status=expected`);
    expect(list.body.issues.map((i: { label: string }) => i.label).slice(0, 2)).toEqual(['v.12 no.1 (2030-03)', 'v.12 no.2 (2030-04)']);
    expect(list.body.issues[0]).toMatchObject({ suggestedBarcode: 'TC1-1', status: 'expected' });
    const overview = await call(clerk, 'GET', '/subscriptions');
    expect(overview.body.subscriptions[0]).toMatchObject({ title: 'Tạp chí thử', issn: '03178471', vendorName: 'Nhà cung cấp một', nextLabel: 'v.12 no.1 (2030-03)', hasPattern: true });
    expect((await call(clerk, 'GET', '/journals?q=th%E1%BB%AD')).body.journals.map((j: { title: string }) => j.title)).toEqual(['Tạp chí thử']);
    expect((await call(clerk, 'GET', '/journals?q=0317-8471')).body.journals).toHaveLength(1);
    expect((await call(clerk, 'GET', '/journals?q=%25')).body.journals).toEqual([]); // ký tự đại diện không khớp tất cả
    expect((await call(clerk, 'GET', '/vendors-lite')).body.vendors.map((v: { code: string }) => v.code).sort()).toEqual(['NCC1', 'NCC2']);
  });

  it('nhận số: hai người cùng nhận chỉ một thành công; cùng requestKey ra một bản in; mã vạch trùng hoàn tác trọn vẹn', async () => {
    const one = await issueId(1);
    const race = await Promise.all([receive(one, { requestKey: 'k-a' }), receive(one, { requestKey: 'k-b' })]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(race.find((r) => r.status === 409)!.body.code).toBe('wrong_status');
    expect((await admin.query(`SELECT count(*)::int AS n FROM catalog.item WHERE tenant_id = $1 AND barcode = 'TC1-1'`, [a.id])).rows[0].n).toBe(1);

    const two = await issueId(2);
    const [x, y] = [await receive(two, { requestKey: 'k-two', receivedOn: day(0) }), await receive(two, { requestKey: 'k-two' })];
    expect([x.status, y.status]).toEqual([200, 200]);
    expect(x.body).toMatchObject({ status: 'arrived', barcode: 'TC1-2' });
    expect(y.body.itemId).toBe(x.body.itemId);
    expect((await admin.query(`SELECT count(*)::int AS n FROM catalog.item WHERE tenant_id = $1 AND barcode = 'TC1-2'`, [a.id])).rows[0].n).toBe(1);
    expect((await receive(await issueId(3), { requestKey: 'k-two' })).body.code).toBe('idempotency_mismatch');

    const three = await issueId(3);
    const taken = await receive(three, { barcode: 'TC1-1', requestKey: 'k-three' });
    expect([taken.status, taken.body.code]).toEqual([409, 'barcode_taken']);
    expect(await statusOf(three)).toBe('expected');
    expect((await admin.query('SELECT receive_key, item_id FROM serial.issue WHERE id = $1', [three])).rows[0]).toEqual({ receive_key: null, item_id: null });
    expect((await receive(three, { receivedOn: day(5) })).status).toBe(422);
    expect((await events('vn.edu.unilib.serial.issue_arrived.v1')).map((e) => e.issueId).sort()).toEqual([one, two].sort());
  });

  it('bản in mặc định chỉ đọc tại chỗ; đến hạn loan_after_days thì đổi sang mượn được', async () => {
    const loan = async (code: string) => (await admin.query(`SELECT loan_type FROM catalog.item WHERE tenant_id = $1 AND barcode = $2`, [a.id, code])).rows[0].loan_type;
    expect([await loan('TC1-1'), await loan('TC1-2')]).toEqual(['reference', 'reference']);
    expect(await inContext(a, () => serials().openOldIssues())).toBe(0); // chưa bật loan_after_days
    await admin.query('UPDATE serial.subscription SET loan_after_days = 30 WHERE id = $1', [sub]);
    await admin.query(`UPDATE serial.issue SET received_on = current_date - 40 WHERE id = $1`, [await issueId(1)]);
    expect(await inContext(a, () => serials().openOldIssues())).toBe(1);
    expect([await loan('TC1-1'), await loan('TC1-2')]).toEqual(['standard', 'reference']);
  });

  it('đổi chu kỳ chỉ đổi các số còn chờ nhận', async () => {
    const before = (await admin.query(`SELECT id, status FROM serial.issue WHERE subscription_id = $1 AND status <> 'expected' ORDER BY seq`, [sub])).rows;
    const oldExpected = new Set((await admin.query(`SELECT id FROM serial.issue WHERE subscription_id = $1 AND status = 'expected'`, [sub])).rows.map((r) => r.id));
    const changed = await call(clerk, 'PUT', `/subscriptions/${sub}/pattern`, { ...PATTERN, skipMonths: [7] });
    expect(changed.body).toMatchObject({ saved: true, regenerated: 5 }); // tới ngày xa nhất đã sinh (2030-10-15), bỏ tháng 7
    const after = (await admin.query(`SELECT id, status FROM serial.issue WHERE subscription_id = $1 AND status <> 'expected' ORDER BY seq`, [sub])).rows;
    expect(after).toEqual(before);
    const fresh = (await admin.query(`SELECT id, label FROM serial.issue WHERE subscription_id = $1 AND status = 'expected' ORDER BY seq`, [sub])).rows;
    expect(fresh.map((r) => r.label)).toEqual(['v.12 no.3 (2030-05)', 'v.12 no.4 (2030-06)', 'v.12 no.5 (2030-08)', 'v.12 no.6 (2030-09)', 'v.12 no.7 (2030-10)']);
    expect(fresh.some((r) => oldExpected.has(r.id))).toBe(false);
  });

  it('việc nền đặt chậm đúng một lần dù hai worker chạy cùng lúc; đòi số, CSV theo nhà cung cấp, quá số lần đòi thì thiếu', async () => {
    const [s3, s4, s5, s6] = [await issueId(3), await issueId(4), await issueId(5), await issueId(6)];
    // Đăng ký thứ hai của nhà cung cấp khác, để thử CSV chỉ chọn đúng nhà cung cấp.
    const other = randomUUID();
    await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility) VALUES ($1, $2, 'journal', 'Tạp chí hai', 'staff')`, [a.id, other]);
    const second = (await call(clerk, 'POST', '/subscriptions', { instanceId: other, vendorId: vendor2, libraryId: library, startsOn: '2030-01-01', barcodePrefix: 'TC2' })).body.id;
    await call(clerk, 'PUT', `/subscriptions/${second}/pattern`, { freqUnit: 'month', firstExpected: '2030-03-15', enum2Caption: 'Z.' });
    await call(clerk, 'POST', `/subscriptions/${second}/forecast`, { until: '2030-03-31' });
    const z1 = await issueId(1, second);

    await admin.query(`UPDATE serial.issue SET expected_on = current_date - 40 WHERE id = ANY ($1::uuid[])`, [[s3, s4, s5, z1]]);
    const runs = await Promise.all([inContext(a, () => serials().markLate()), inContext(a, () => serials().markLate())]);
    expect(runs[0]! + runs[1]!).toBe(4);
    expect(await inContext(a, () => serials().markLate())).toBe(0);
    const late = await events('vn.edu.unilib.serial.issue_late.v1');
    expect(late.map((e) => e.issueId).sort()).toEqual([s3, s4, s5, z1].sort());
    expect(late[0]).toMatchObject({ daysLate: 40 });
    expect(JSON.stringify(late)).not.toContain('Tạp chí');
    expect(await statusOf(s6)).toBe('expected');

    expect((await call(clerk, 'POST', `/issues/${s6}/claim`, {})).body.code).toBe('wrong_status');
    expect((await call(clerk, 'POST', `/issues/${s4}/claim`, {})).body).toMatchObject({ status: 'claimed', claimCount: 1 });
    const csv = await call(clerk, 'GET', `/claims?vendor=${vendor1}`, undefined, a, { accept: 'text/csv' });
    expect(csv.type).toContain('text/csv');
    expect(csv.text).toContain('v.12 no.3 (2030-05)');
    expect(csv.text).toContain('v.12 no.4 (2030-06)');
    expect(csv.text).not.toContain('Z.1');
    expect((await call(clerk, 'GET', `/claims?vendor=${vendor2}&format=csv`)).text).toContain('Z.1 (2030-03)');
    expect((await call(clerk, 'GET', `/claims?vendor=${vendor1}`)).body.claims).toHaveLength(3); // số 3 và 5 chậm, số 4 đã đòi
    expect((await call(clerk, 'GET', `/claims?vendor=${vendor1}&ids=${s3}`)).body.claims).toHaveLength(1);

    // Đòi lần một, nhà cung cấp im lặng 30 ngày: về chậm. Đòi lần hai (đủ max_claims = 2), im lặng tiếp: thiếu.
    const silent = () => admin.query(`UPDATE serial.claim SET sent_at = now() - interval '30 days' WHERE issue_id = $1`, [s5]);
    expect((await call(clerk, 'POST', `/issues/${s5}/claim`, { channel: 'phone' })).status).toBe(200);
    await silent();
    await inContext(a, () => serials().markLate());
    expect(await statusOf(s5)).toBe('late');
    expect((await call(clerk, 'POST', `/issues/${s5}/claim`, {})).body.claimCount).toBe(2);
    await silent();
    await inContext(a, () => serials().markLate());
    expect((await admin.query('SELECT status, missing_reason FROM serial.issue WHERE id = $1', [s5])).rows[0]).toEqual({ status: 'missing', missing_reason: 'never_received' });
    expect(await statusOf(s4)).toBe('claimed'); // mới đòi, chưa quá hạn
  });

  it('đánh dấu thiếu hay không phát hành đúng cạnh; nhận bù số thiếu', async () => {
    const [s1, s3, s4, s5] = [await issueId(1), await issueId(3), await issueId(4), await issueId(5)];
    expect((await call(clerk, 'POST', `/issues/${s4}/status`, { to: 'missing' })).status).toBe(422);
    expect((await call(clerk, 'POST', `/issues/${s1}/status`, { to: 'unavailable', note: 'x' })).body.code).toBe('wrong_status');
    expect((await call(clerk, 'POST', `/issues/${s3}/status`, { to: 'unavailable' })).status).toBe(422);
    expect((await call(clerk, 'POST', `/issues/${s3}/status`, { to: 'unavailable', note: 'Nhà xuất bản gộp số' })).body.status).toBe('unavailable');
    expect((await call(clerk, 'POST', `/issues/${s4}/status`, { to: 'missing', reason: 'sold_out' })).body.status).toBe('missing');
    expect((await admin.query('SELECT replied_at IS NOT NULL AS replied FROM serial.claim WHERE issue_id = $1', [s4])).rows[0].replied).toBe(true);
    const bu = await receive(s5, { requestKey: 'bu-5' });
    expect([bu.status, bu.body.status, bu.body.barcode]).toEqual([200, 'arrived', 'TC1-5']);
  });

  it('đóng tập: bản in đang mượn thì chưa đóng được; tập về tạo bản in, rút bản in từng số', async () => {
    const [s1, s2, s5] = [await issueId(1), await issueId(2), await issueId(5)];
    const binding = (await call(clerk, 'POST', `/subscriptions/${sub}/bindings`, { volumeLabel: 'v.12', vendorId: vendor1 })).body.id;
    const item2 = (await admin.query('SELECT item_id FROM serial.issue WHERE id = $1', [s2])).rows[0].item_id;
    const person = (await admin.query('SELECT id FROM iam.person WHERE tenant_id = $1 AND external_id = $2', [a.id, 'SV1'])).rows[0].id;
    const { rows: [loan] } = await admin.query(
      `INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, rule_snapshot) VALUES ($1, $2, $3, $4, now() + interval '7 days', '{}') RETURNING id`,
      [a.id, item2, person, library]);
    const ids = { issueIds: [s1, s2, s5] };
    const away = await call(clerk, 'POST', `/subscriptions/${sub}/bindings/${binding}/send`, ids);
    expect([away.status, away.body.code]).toEqual([409, 'item_away']);
    expect((await admin.query('SELECT status FROM serial.binding WHERE id = $1', [binding])).rows[0].status).toBe('collecting');
    await admin.query('UPDATE circulation.loan SET returned_at = now(), outcome = \'returned\' WHERE id = $1', [loan.id]);
    expect((await call(clerk, 'POST', `/subscriptions/${sub}/bindings/${binding}/send`, { ...ids, sentOn: day(-1) })).body.status).toBe('out');
    expect((await call(clerk, 'POST', `/subscriptions/${sub}/bindings/${binding}/send`, ids)).body.code).toBe('wrong_status');

    const back = await call(clerk, 'POST', `/subscriptions/${sub}/bindings/${binding}/return`, { ...ids, cost: 150_000 });
    expect(back.body).toMatchObject({ status: 'bound', withdrawn: 3 });
    expect((await call(clerk, 'POST', `/subscriptions/${sub}/bindings/${binding}/return`, ids)).body.code).toBe('wrong_status');
    expect(await statusOf(s1)).toBe('bound');
    const items = (await admin.query(`SELECT barcode, condition, loan_type FROM catalog.item WHERE tenant_id = $1 AND barcode LIKE 'TC1-%' ORDER BY barcode`, [a.id])).rows;
    expect(items).toEqual([
      { barcode: 'TC1-1', condition: 'withdrawn', loan_type: 'standard' },
      { barcode: 'TC1-2', condition: 'withdrawn', loan_type: 'reference' },
      { barcode: 'TC1-5', condition: 'withdrawn', loan_type: 'reference' },
      { barcode: 'TC1-v.12', condition: 'normal', loan_type: 'reference' },
    ]);
    expect((await call(clerk, 'GET', `/subscriptions/${sub}/bindings`)).body.bindings[0]).toMatchObject({ status: 'bound', issues: 3, cost: 150_000 });
    expect((await call(clerk, 'POST', `/issues/${s1}/status`, { to: 'missing', reason: 'lost' })).body.code).toBe('wrong_status');
  });

  it('holdings: khoảng liên tục, số thiếu, 853 và 863; bản công khai không lộ gì thêm', async () => {
    const full = await call(clerk, 'GET', `/subscriptions/${sub}/holdings`);
    expect(full.body.summary).toBe('v.12:no.1-2 (2030:03-04); v.12:no.5 (2030:08)');
    expect(full.body.missing).toEqual(['v.12 no.4 (2030-06)']);
    const [f853, ...f863] = full.body.marc as { tag: string; text: string }[];
    expect(f853).toMatchObject({ tag: '853', text: '853 00 $8 1 $a v. $b no. $i (year) $j (month) $w m' });
    expect(f863.map((f) => f.text)).toEqual([
      '863 00 $8 1.1 $a 12 $b 1-2 $i 2030 $j 03-04',
      '863 00 $8 1.2 $a 12 $b 5 $i 2030 $j 08 $z Thiếu: v.12 no.4 (2030-06)',
    ]);
    const open = await call(null, 'GET', `/subscriptions/${sub}/holdings?public=1`);
    expect(open.body).toEqual({ enabled: true, summary: full.body.summary, runs: ['v.12:no.1-2 (2030:03-04)', 'v.12:no.5 (2030:08)'] });
    // Không đủ vai trò mà xin bản đầy đủ thì chỉ nhận bản công khai, không lộ số thiếu hay MARC.
    for (const token of [null, reader]) expect((await call(token, 'GET', `/subscriptions/${sub}/holdings`)).body).toEqual(open.body);
    // Biểu ghi chưa công bố thì không có holdings công khai.
    await admin.query(`UPDATE catalog.instance SET visibility = 'staff' WHERE id = $1`, [journal]);
    expect((await call(null, 'GET', `/subscriptions/${sub}/holdings?public=1`)).status).toBe(404);
    expect((await call(clerk, 'GET', `/subscriptions/${sub}/holdings`)).status).toBe(200);
  });

  it('ranh giới trường và cơ sở: trường khác không thấy; vai trò theo cơ sở chỉ thấy cơ sở mình', async () => {
    const one = await issueId(6);
    expect((await call(clerkB, 'GET', '/subscriptions', undefined, b)).body.subscriptions).toEqual([]);
    expect((await call(clerkB, 'GET', '/vendors-lite', undefined, b)).body.vendors).toEqual([]);
    for (const [method, path] of [['GET', `/subscriptions/${sub}`], ['GET', `/subscriptions/${sub}/issues`], ['GET', `/subscriptions/${sub}/holdings`]] as const) {
      expect((await call(clerkB, method, path, undefined, b)).status).toBe(404);
    }
    expect((await call(clerkB, 'POST', `/issues/${one}/receive`, {}, b)).status).toBe(404);
    expect((await call(clerkB, 'GET', `/claims`, undefined, b)).body.claims).toEqual([]);
    // Tạo đăng ký với biểu ghi hay nhà cung cấp của trường A bị từ chối ở trường B.
    expect((await call(clerkB, 'POST', '/subscriptions', { instanceId: journal, libraryId: library, startsOn: '2030-01-01' }, b)).status).toBe(422);

    expect((await call(limited, 'GET', '/subscriptions')).body.subscriptions).toEqual([]);
    expect((await call(limited, 'GET', `/subscriptions/${sub}`)).status).toBe(403);
    expect((await call(limited, 'POST', `/issues/${one}/receive`, {})).status).toBe(403);
    expect((await call(limited, 'POST', '/subscriptions', { instanceId: journal, libraryId: library, startsOn: '2030-01-01' })).status).toBe(403);
    expect((await call(limited, 'GET', '/claims')).body.claims).toEqual([]);
    expect(await statusOf(one)).toBe('expected');
  });

  it('mọi thao tác ghi để lại nhật ký, huỷ đăng ký bỏ số dự kiến chưa tới', async () => {
    const cancelled = await call(clerk, 'POST', `/subscriptions/${sub}/cancel`);
    expect(cancelled.body.status).toBe('cancelled');
    expect((await call(clerk, 'POST', `/subscriptions/${sub}/cancel`)).body.code).toBe('wrong_status');
    expect((await admin.query(`SELECT count(*)::int AS n FROM serial.issue WHERE subscription_id = $1 AND status = 'expected'`, [sub])).rows[0].n).toBe(0);
    const actions = (await admin.query(`SELECT DISTINCT action FROM platform.audit_log WHERE tenant_id = $1 AND action LIKE 'serial.%'`, [a.id])).rows.map((r) => r.action);
    for (const action of ['serial.subscription.create', 'serial.pattern.set', 'serial.issue.forecast', 'serial.issue.receive', 'serial.issue.late', 'serial.issue.claim',
      'serial.issue.missing', 'serial.issue.unavailable', 'serial.binding.open', 'serial.binding.send', 'serial.binding.return', 'serial.subscription.cancel']) {
      expect(actions).toContain(action);
    }
  });
});
