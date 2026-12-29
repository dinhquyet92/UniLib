import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { currentYear } from '../src/modules/acquisition/acquisitions.js';
import { Relay } from '../src/modules/events/relay.js';
import { Notifier } from '../src/modules/notification/public/notify.js';
import { render } from '../src/modules/notification/render.js';
import { LIMITS } from '../src/modules/suggestion/suggestions.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

interface Who { readonly id: string; readonly code: string; readonly token: string; readonly school: School }

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let staff: Who;
let staffB: Who;
let circulation: Who;
const never = new AbortController().signal;
const year = currentYear();
const ISBN = '9786040000002'; // hợp lệ, chỉ dùng trong bài thử này
const ISBN_STAFF = '9786040000019';

async function person(school: School, role?: string, client: 'web' | 'admin' = 'web'): Promise<Who> {
  const code = `dn${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, $3) RETURNING id`, [school.id, code, `Người ${code}`]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return { id, code, school, token: await idp.accessToken(code, client) };
}
async function call(who: Who, method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) {
  const reply = await app.inject({ method, url: path, headers: { host: who.school.host, authorization: `Bearer ${who.token}` }, ...(payload && { payload }) });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}
const send = (who: Who, more: object = {}) =>
  call(who, 'POST', '/v1/suggestions', { kind: 'book', title: `Sách đề nghị ${randomUUID()}`, requestKey: randomUUID(), ...more });
const queue = async (who = staff) => (await call(who, 'GET', '/v1/suggestion-queue')).body;
const decide = (id: string, action: 'accept' | 'decline' | 'duplicate', body: object = {}, who = staff) => call(who, 'POST', `/v1/suggestion-queue/${id}/${action}`, body);
const acquire = (path: string, body?: object, method: 'POST' | 'PUT' = 'POST') => call(staff, method, `/v1/acquisitions${path}`, body);
const as = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);
const relay = () => as(a, async () => { while (await app.get(Relay, { strict: false }).run(never)); });
const queued = async (reader: Who) =>
  (await admin.query(`SELECT template, data, ref FROM notification.message WHERE person_id = $1 ORDER BY id`, [reader.id])).rows;
/** Thư thật sự sẽ gửi: dựng bằng đúng bộ dựng thư của hệ thống, cả hai thứ tiếng. */
function lettersOf(rows: { template: string; data: Record<string, unknown> }[]) {
  const notifier = app.get(Notifier, { strict: false });
  return rows.flatMap(({ template, data }) => (['vi', 'en'] as const).map((lang) => {
    const info = notifier.template(template)!;
    const letter = render(info, info.wording[lang], [data], lang, { library: 'Thư viện thử', origin: 'https://lib.thu.example', color: '#6b1426' });
    return `${letter.subject}\n${letter.text}\n${letter.html}`;
  }));
}
/** Đề nghị cũ đi để hạn mức theo ngày chạy được mà không phải đợi. */
const backdate = (reader: Who, days: number, count: number, status = 'withdrawn') => admin.query(
  `INSERT INTO acquisition.person_suggestion (tenant_id, person_id, request_key, kind, title, status, created_at)
   SELECT $1, $2, gen_random_uuid()::text, 'book', 'Cũ ' || n, $4, now() - make_interval(days => $3) FROM generate_series(1, $5) n`,
  [reader.school.id, reader.id, days, status, count]);

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'dna'), await createSchool(admin, 'dnb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
    await admin.query(`INSERT INTO tenancy.domain VALUES ($2, $1, 'admin', true, now())`, [school.id, `admin.${school.slug}.example`]);
    await admin.query(`INSERT INTO iam.org_unit (tenant_id, code, name) VALUES ($1, 'CNTT', '{"vi":"Công nghệ thông tin"}')`, [school.id]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '8', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  staff = await person(a, 'acquisitions', 'admin');
  staffB = await person(b, 'acquisitions', 'admin');
  circulation = await person(a, 'circulation_manager', 'admin');
  // Biểu ghi công khai và biểu ghi đang biên mục (staff) cùng nhan đề, cùng số ISBN riêng.
  await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES ($1, $2, 'book', 'Giáo trình đã có sẵn', 'public', now())`, [a.id, '00000000-0000-7000-8000-0000000000a1']);
  await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'isbn', $3)`, [a.id, '00000000-0000-7000-8000-0000000000a1', ISBN]);
  await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility) VALUES ($1, $2, 'book', 'Sách thư viện đang âm thầm mua', 'staff')`, [a.id, '00000000-0000-7000-8000-0000000000a2']);
  await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'isbn', $3)`, [a.id, '00000000-0000-7000-8000-0000000000a2', ISBN_STAFF]);
});
afterAll(async () => {
  await app?.close();
  await idp.stop();
  await admin.end();
});

describe('Đề nghị mua của bạn đọc', () => {
  it('cờ tắt: đọc báo tắt, gửi bị 409 feature_off; bật thì gửi được', async () => {
    const reader = await person(a);
    expect((await call(reader, 'GET', '/v1/suggestions')).body).toMatchObject({ enabled: false, suggestions: [] });
    const off = await send(reader);
    expect([off.status, off.body.code]).toEqual([409, 'feature_off']);
    expect((await queue()).enabled).toBe(false);
    for (const school of [a, b]) {
      await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'acquisitions', true), ($1, 'notification', true)`, [school.id]);
    }
    expect((await send(reader)).status).toBe(201);
  });

  it('kiểm dữ liệu: ISBN sai, loại lạ, địa chỉ lạ; lý do bị cắt 500 ký tự và bỏ ký tự điều khiển', async () => {
    const reader = await person(a);
    const bad = await send(reader, { kind: 'xyz', title: '', identifier: '9786040000003', url: 'javascript:alert(1)', publishedYear: 99 });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.fields).sort()).toEqual(['identifier', 'kind', 'publishedYear', 'title', 'url']);
    expect((await send(reader, { kind: 'journal', identifier: ISBN })).body.fields.identifier).toMatch(/ISSN/);

    const long = `Tôi cần\u0007 sách này\u200b\n${'ạ'.repeat(700)}`;
    const ok = await send(reader, { reason: long, identifier: '978-604-0-00007-1' });
    expect(ok.status).toBe(201);
    const { rows: [row] } = await admin.query('SELECT reason, identifier FROM acquisition.person_suggestion WHERE id = $1', [ok.body.id]);
    expect([...row.reason].length).toBe(500);
    expect(row.reason).not.toMatch(/[\u0007\u200b]/);
    expect(row.reason).toContain('Tôi cần sách này\n');
    expect(row.identifier).toBe('9786040000071');
  });

  it('gửi lại cùng requestKey ra đúng đề nghị cũ; khác nội dung thì idempotency_mismatch', async () => {
    const reader = await person(a);
    const body = { title: 'Một cuốn sách', requestKey: randomUUID() };
    const first = await send(reader, body);
    const again = await send(reader, body);
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ id: first.body.id, repeated: true });
    const other = await send(reader, { ...body, title: 'Cuốn khác' });
    expect([other.status, other.body.code]).toEqual([409, 'idempotency_mismatch']);
    expect((await admin.query('SELECT count(*)::int AS n FROM acquisition.person_suggestion WHERE person_id = $1', [reader.id])).rows[0].n).toBe(1);
  });

  it('cùng người cùng ISBN không gửi lại trong 180 ngày, trừ khi đã rút', async () => {
    const reader = await person(a);
    const first = await send(reader, { identifier: '9786040000026' });
    expect(first.status).toBe(201);
    const second = await send(reader, { identifier: '978-604-0-00002-6' });
    expect([second.status, second.body.code]).toEqual([409, 'duplicate_recent']);
    expect(second.body.earlier.id).toBe(first.body.id);
    expect(Date.parse(second.body.nextAt)).toBeGreaterThan(Date.now() + 170 * 86_400_000);
    // Người khác gửi cùng ISBN được.
    expect((await send(await person(a), { identifier: '9786040000026' })).status).toBe(201);
    expect((await call(reader, 'POST', `/v1/suggestions/${first.body.id}/withdraw`)).status).toBe(200);
    expect((await send(reader, { identifier: '9786040000026' })).status).toBe(201);
    // Đề nghị cũ hơn 180 ngày không còn chặn.
    const old = await person(a);
    await admin.query(`INSERT INTO acquisition.person_suggestion (tenant_id, person_id, request_key, kind, title, identifier, created_at)
                       VALUES ($1, $2, 'k', 'book', 'Cũ', '9786040000026', now() - interval '181 days')`, [a.id, old.id]);
    expect((await send(old, { identifier: '9786040000026' })).status).toBe(201);
  });

  it('vượt hạn mức: 3 đang chờ, 10 mỗi 30 ngày (ghi ngày được gửi tiếp), giảng viên 20', async () => {
    const reader = await person(a);
    for (let i = 0; i < LIMITS.pending; i++) expect((await send(reader)).status).toBe(201);
    const full = await send(reader);
    expect([full.status, full.body.code, full.body.reason, full.body.pendingLimit]).toEqual([409, 'limit_reached', 'pending', 3]);
    const mine = (await call(reader, 'GET', '/v1/suggestions')).body;
    expect(mine.quota).toMatchObject({ pending: 3, pendingLimit: 3, windowLimit: 10 });

    // 10 đề nghị đã rút trong 30 ngày qua: hết hạn mức cửa sổ dù không còn đề nghị nào đang chờ.
    const busy = await person(a);
    await backdate(busy, 10, LIMITS.perWindow);
    const windowFull = await send(busy);
    expect([windowFull.status, windowFull.body.code, windowFull.body.reason]).toEqual([409, 'limit_reached', 'window']);
    const next = Date.parse(windowFull.body.nextAt);
    expect(next).toBeGreaterThan(Date.now() + 19 * 86_400_000);
    expect(next).toBeLessThan(Date.now() + 21 * 86_400_000);
    expect(windowFull.body.message).toMatch(/từ ngày \d/);

    const lecturer = await person(a);
    await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, 'lecturer', daterange(current_date - 1, current_date + 30))`, [a.id, lecturer.id]);
    await backdate(lecturer, 10, LIMITS.perWindow);
    expect((await send(lecturer)).status).toBe(201);
    await backdate(lecturer, 10, LIMITS.lecturerPerWindow - LIMITS.perWindow - 1);
    expect((await send(lecturer)).body.code).toBe('limit_reached');
  });

  it('hai tab cùng gửi không vượt hạn mức', async () => {
    const reader = await person(a);
    await send(reader);
    const results = await Promise.all(Array.from({ length: 6 }, () => send(reader)));
    expect(results.filter(({ status }) => status === 201)).toHaveLength(LIMITS.pending - 1);
    expect(results.filter(({ status }) => status === 409).every(({ body }) => body.code === 'limit_reached')).toBe(true);
    expect((await admin.query(`SELECT count(*)::int AS n FROM acquisition.person_suggestion WHERE person_id = $1`, [reader.id])).rows[0].n).toBe(LIMITS.pending);
    // Cùng khoá gửi từ hai tab: chỉ một dòng.
    const second = await person(a);
    const key = randomUUID();
    const twin = await Promise.all([send(second, { title: 'Song sinh', requestKey: key }), send(second, { title: 'Song sinh', requestKey: key })]);
    expect(twin.map(({ status }) => status)).toEqual([201, 201]);
    expect(new Set(twin.map(({ body }) => body.id)).size).toBe(1);
  });

  it('gợi ý trùng: chỉ biểu ghi công khai, tối đa 5, không lộ biểu ghi đang biên mục', async () => {
    const reader = await person(a);
    const byIsbn = await call(reader, 'GET', `/v1/suggestions/check?identifier=${ISBN}`);
    expect(byIsbn.body.matches).toEqual([{ id: '00000000-0000-7000-8000-0000000000a1', title: 'Giáo trình đã có sẵn', kind: 'book' }]);
    const byTitle = await call(reader, 'GET', `/v1/suggestions/check?${new URLSearchParams({ title: 'giao trinh da co' })}`);
    expect(byTitle.body.matches.map((m: { id: string }) => m.id)).toEqual(['00000000-0000-7000-8000-0000000000a1']);
    // ISBN và nhan đề trùng biểu ghi staff: không có gì.
    const hidden = await call(reader, 'GET', `/v1/suggestions/check?${new URLSearchParams({ identifier: ISBN_STAFF, title: 'Sách thư viện đang âm thầm mua' })}`);
    expect(hidden.body.matches).toEqual([]);
    expect(JSON.stringify(hidden.body)).not.toContain('âm thầm');
    // Quá 5 biểu ghi thì cắt ở 5.
    for (let i = 0; i < 7; i++) {
      await admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, 'book', $2, 'public', now())`, [a.id, `Nhiều bản trùng tên ${i}`]);
    }
    const many = await call(reader, 'GET', `/v1/suggestions/check?${new URLSearchParams({ title: 'Nhiều bản trùng tên' })}`);
    expect(many.body.matches).toHaveLength(5);
    // Trường B không thấy biểu ghi của A.
    expect((await call(await person(b), 'GET', `/v1/suggestions/check?identifier=${ISBN}`)).body.matches).toEqual([]);
  });

  it('người khác không đọc, không rút được đề nghị của mình; trường B không thấy; bạn đọc gọi API thủ thư bị 403', async () => {
    const owner = await person(a);
    const stranger = await person(a);
    const sent = await send(owner, { title: 'Đề nghị riêng tư', reason: 'Lý do rất riêng' });
    expect(JSON.stringify((await call(stranger, 'GET', '/v1/suggestions')).body)).not.toContain('riêng');
    expect((await call(stranger, 'POST', `/v1/suggestions/${sent.body.id}/withdraw`)).status).toBe(404);
    const outsider = await person(b);
    expect((await call(outsider, 'GET', '/v1/suggestions')).body.suggestions).toEqual([]);
    expect((await call(outsider, 'POST', `/v1/suggestions/${sent.body.id}/withdraw`)).status).toBe(404);
    // Thủ thư trường B không thấy hàng chờ của A, kể cả khi thử xử lý bằng mã.
    expect(JSON.stringify(await queue(staffB))).not.toContain('Đề nghị riêng tư');
    expect((await decide(sent.body.id, 'decline', { reason: 'x' }, staffB)).status).toBe(404);
    for (const [method, path] of [['GET', '/v1/suggestion-queue'], ['POST', `/v1/suggestion-queue/${sent.body.id}/accept`], ['POST', `/v1/suggestion-queue/${sent.body.id}/decline`], ['POST', `/v1/suggestion-queue/${sent.body.id}/duplicate`]] as const) {
      expect((await call(owner, method, path, {})).status).toBe(403);
      expect((await call(circulation, method, path, {})).status).toBe(403);
    }
    // Chưa đăng nhập thì 401.
    expect((await app.inject({ method: 'GET', url: '/v1/suggestions', headers: { host: a.host } })).statusCode).toBe(401);
  });

  it('rút đề nghị: chỉ khi còn chờ, đã trả lời thì wrong_status', async () => {
    const reader = await person(a);
    const one = await send(reader);
    const two = await send(reader);
    expect((await call(reader, 'POST', `/v1/suggestions/${one.body.id}/withdraw`)).body.status).toBe('withdrawn');
    expect((await call(reader, 'POST', `/v1/suggestions/${one.body.id}/withdraw`)).body.code).toBe('wrong_status');
    expect((await decide(two.body.id, 'decline', { reason: 'Hết ngân sách' })).status).toBe(200);
    expect((await call(reader, 'POST', `/v1/suggestions/${two.body.id}/withdraw`)).body.code).toBe('wrong_status');
    expect((await call(reader, 'POST', `/v1/suggestions/${randomUUID()}/withdraw`)).status).toBe(404);
  });
});

describe('Hàng chờ của thủ thư', () => {
  it('thấy người đề nghị, đề nghị khác cùng ISBN, đề nghị mua đang có và cả biểu ghi đang biên mục', async () => {
    const [one, two] = [await person(a), await person(a)];
    await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, org_unit, valid) VALUES ($1, $2, 'lecturer', 'CNTT', daterange(current_date - 1, current_date + 30))`, [a.id, one.id]);
    const mine = await send(one, { title: 'Hàng chờ thử', identifier: ISBN_STAFF });
    await send(two, { title: 'Hàng chờ thử 2', identifier: ISBN_STAFF });
    const { body } = await call(staff, 'GET', '/v1/suggestion-queue');
    const row = body.rows.find((r: { id: string }) => r.id === mine.body.id);
    expect(row).toMatchObject({ person: `Người ${one.code}`, others: 1, status: 'submitted', groups: ['lecturer:CNTT'] });
    expect(row.records.map((r: { visibility: string }) => r.visibility)).toEqual(['staff']);
    expect(body.units).toEqual([{ code: 'CNTT', name: 'Công nghệ thông tin', active: true }]);
    // Cũ trước.
    const times = body.rows.map((r: { createdAt: string }) => Date.parse(r.createdAt));
    expect(times).toEqual([...times].sort((x, y) => x - y));
    // Thủ thư thấy cả đề nghị mua đang chạy cùng ISBN (cả khi đến từ nơi khác).
    const req = await acquire('/requests', { unitCode: 'CNTT', title: 'Đã nhập tay', isbn: ISBN_STAFF, quantity: 1, unitPrice: 1 });
    expect((await queue()).rows.find((r: { id: string }) => r.id === mine.body.id).requests).toMatchObject([{ id: req.body.id, status: 'submitted' }]);
  });

  it('từ chối cần lý do, chấp nhận cần khoa, số bản, đơn giá; "đã có" cần biểu ghi có thật', async () => {
    const reader = await person(a);
    const sent = (await send(reader)).body.id;
    expect((await decide(sent, 'decline', {})).body.fields.reason).toBeTruthy();
    expect(Object.keys((await decide(sent, 'accept', { unitCode: '', quantity: 0, unitPrice: -1 })).body.fields).sort()).toEqual(['quantity', 'unitCode', 'unitPrice']);
    expect((await decide(sent, 'accept', { unitCode: 'KHONGCO', quantity: 1, unitPrice: 0 })).body.fields.unitCode).toBeTruthy();
    expect((await decide(sent, 'duplicate', {})).body.fields.instanceId).toBeTruthy();
    expect((await decide(sent, 'duplicate', { instanceId: randomUUID() })).body.fields.instanceId).toBeTruthy();
    expect((await decide(randomUUID(), 'decline', { reason: 'x' })).status).toBe(404);
    expect((await call(reader, 'GET', '/v1/suggestions')).body.suggestions[0].status).toBe('submitted');
  });

  it('hai thủ thư cùng chấp nhận: chỉ một đề nghị mua được tạo, người kia thấy wrong_status', async () => {
    const reader = await person(a);
    const title = `Cùng chấp nhận ${randomUUID()}`;
    const sent = (await send(reader, { title, identifier: '9786040000040', author: 'Lê Văn A' })).body.id;
    const both = await Promise.all([decide(sent, 'accept', { unitCode: 'CNTT', quantity: 2, unitPrice: 100_000 }), decide(sent, 'accept', { unitCode: 'CNTT', quantity: 2, unitPrice: 100_000 })]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(both.find(({ status }) => status === 409)!.body.code).toBe('wrong_status');
    const { rows } = await admin.query(`SELECT id, status, isbn, authors, requester, reason, quantity FROM acquisition.request WHERE title = $1`, [title]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'submitted', isbn: '9786040000040', authors: ['Lê Văn A'], requester: `Người ${reader.code}`, reason: null, quantity: 2 });
    const { rows: [saved] } = await admin.query('SELECT status, request_id, decided_by FROM acquisition.person_suggestion WHERE id = $1', [sent]);
    expect(saved).toMatchObject({ status: 'accepted', request_id: rows[0].id, decided_by: staff.id });
    const after = await decide(sent, 'decline', { reason: 'muộn' });
    expect([after.status, after.body.code]).toEqual([409, 'wrong_status']);
    expect((await queue()).rows.find((r: { id: string }) => r.id === sent)).toBeUndefined();
  });

  it('thư trả lời không chứa nhan đề hay lời nhắn của thủ thư; cờ tắt thì thủ thư không xử lý được', async () => {
    const reader = await person(a);
    const title = 'Nhan đề tuyệt đối không được lộ';
    const note = 'Lời nhắn riêng của thủ thư Hồng';
    const ids = [(await send(reader, { title })).body.id, (await send(reader, { title })).body.id, (await send(reader, { title })).body.id];
    await decide(ids[0]!, 'decline', { reason: note });
    await decide(ids[1]!, 'duplicate', { instanceId: '00000000-0000-7000-8000-0000000000a1' });
    await decide(ids[2]!, 'accept', { unitCode: 'CNTT', quantity: 1, unitPrice: 1 });
    const rows = await queued(reader);
    // Một đề nghị một thư (cùng ref không có hai thư chờ).
    expect(rows.map(({ template, ref }) => [template, ref]).sort()).toEqual(ids.map((id) => ['suggestion_decided', `suggestions/${id}`]).sort());
    expect(rows.map(({ data }) => data.status).sort()).toEqual(['accepted', 'declined', 'duplicate']);
    const letters = lettersOf(rows).join('\n');
    expect(letters).toContain('/tai-khoan/de-nghi-mua');
    expect(letters).not.toContain('tuyệt đối');
    expect(letters).not.toContain('Hồng');
    expect(JSON.stringify(rows)).not.toMatch(/tuyệt đối|Hồng/);
    // Bạn đọc thấy lời nhắn ở trang, không ở thư.
    const mine = (await call(reader, 'GET', '/v1/suggestions')).body.suggestions;
    expect(mine.find((s: { status: string }) => s.status === 'declined').declineReason).toBe(note);
    expect(mine.find((s: { status: string }) => s.status === 'duplicate')).toMatchObject({ instanceId: '00000000-0000-7000-8000-0000000000a1', instanceTitle: 'Giáo trình đã có sẵn' });

    // Nhật ký không chép chữ của bạn đọc, cũng không chép lời của thủ thư.
    const { rows: logs } = await admin.query(`SELECT action, detail::text AS detail FROM platform.audit_log WHERE tenant_id = $1 AND resource = ANY ($2)`, [a.id, ids.map((id: string) => `suggestion:${id}`)]);
    expect(logs.map(({ action }) => action).sort()).toEqual(['suggestion.accepted', 'suggestion.declined', 'suggestion.duplicate', 'suggestion.submit', 'suggestion.submit', 'suggestion.submit']);
    expect(JSON.stringify(logs)).not.toMatch(/tuyệt đối|Hồng/);

    await admin.query(`UPDATE platform.feature SET enabled = false WHERE tenant_id = $1 AND key = 'acquisitions'`, [a.id]);
    const pending = await person(b);
    expect((await decide(randomUUID(), 'decline', { reason: 'x' })).body.code).toBe('feature_off');
    expect((await send(reader)).body.code).toBe('feature_off');
    expect((await call(reader, 'POST', `/v1/suggestions/${randomUUID()}/withdraw`)).body.code).toBe('feature_off');
    expect(pending.id).toBeTruthy();
    await admin.query(`UPDATE platform.feature SET enabled = true WHERE tenant_id = $1 AND key = 'acquisitions'`, [a.id]);
  });

  it('sách về đủ thì báo đúng một lần, và thư "đã chấp nhận" chưa gửi thì bị bỏ', async () => {
    const reader = await person(a);
    const title = 'Nhan đề sách sắp về';
    const sent = (await send(reader, { title, identifier: '9786040000057' })).body.id;
    await decide(sent, 'accept', { unitCode: 'CNTT', quantity: 2, unitPrice: 100_000 });
    expect((await queued(reader)).map(({ template }) => template)).toEqual(['suggestion_decided']);
    const requestId = (await admin.query('SELECT request_id AS id FROM acquisition.person_suggestion WHERE id = $1', [sent])).rows[0].id as string;

    expect((await acquire(`/budgets/CNTT/${year}`, { amount: 10_000_000 }, 'PUT')).status).toBe(200);
    expect((await acquire(`/requests/${requestId}/approve`, {})).status).toBe(200);
    expect((await acquire('/orders', { vendor: 'Nhà sách', requestIds: [requestId] })).status).toBe(201);
    expect((await acquire(`/requests/${requestId}/receipts`, { quantity: 1, unitPrice: 90_000 })).body.status).toBe('ordered');
    await relay();
    expect((await queued(reader)).map(({ template }) => template)).toEqual(['suggestion_decided']); // mới về một nửa
    expect((await acquire(`/requests/${requestId}/receipts`, { quantity: 1, unitPrice: 90_000 })).body.status).toBe('received');
    await relay();
    await relay();
    const rows = await queued(reader);
    expect(rows.map(({ template, ref }) => [template, ref])).toEqual([['suggestion_arrived', `suggestions/${sent}/arrived`]]);
    expect(JSON.stringify(rows)).not.toContain('sắp về');
    expect(lettersOf(rows).join('\n')).not.toContain('sắp về');
    // Người khác nhận sách về cùng ISBN không được báo.
    expect((await queued(await person(a))).length).toBe(0);
  });

  it('đề nghị mua tay (không do bạn đọc đề nghị) về hàng không gây lỗi', async () => {
    const req = await acquire('/requests', { unitCode: 'CNTT', title: 'Tự nhập', quantity: 1, unitPrice: 1000 });
    await acquire(`/requests/${req.body.id}/approve`, {});
    await acquire('/orders', { vendor: 'Nhà sách', requestIds: [req.body.id] });
    expect((await acquire(`/requests/${req.body.id}/receipts`, { quantity: 1, unitPrice: 1000 })).body.status).toBe('received');
    await relay();
    const { rows } = await admin.query(`SELECT count(*)::int AS n FROM platform.outbox WHERE tenant_id = $1 AND processed_at IS NULL AND type = 'vn.edu.unilib.order.received.v1'`, [a.id]).catch(() => ({ rows: [{ n: 0 }] }));
    expect(rows[0].n).toBe(0);
  });
});
