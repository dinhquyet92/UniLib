// Báo cáo COUNTER 5.1 và máy chủ SUSHI (docs/dac-ta/bao-quan-thong-ke.md, mục 3.4). Hình dạng JSON kiểm bằng tay theo trang của
// COUNTER; CHƯA kiểm bằng schema chính thức.
import { createHash, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseRequest } from '../src/modules/analytics/counter51/request.js';
import { parseCounter } from '../src/modules/eresource/counter.js';
import { createSchool, type School } from './schools.js';

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let analyst: string;
let analystB: string;
let desk: string;
const ids: Record<string, string> = {};

const rows = async (text: string, values: unknown[] = []) => (await admin.query(text, values)).rows;
const feature = (school: School, key: string, on: boolean) => admin.query(
  `INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = EXCLUDED.enabled`, [school.id, key, on]);
const person = async (school: School, role: string) => {
  const code = `su${randomUUID().slice(0, 8)}`;
  const [{ id }] = await rows(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Cán bộ') RETURNING id`, [school.id, code]);
  await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return idp.accessToken(code, 'admin');
};
const call = async (url: string, { school = a, token, method = 'GET', payload, ip = '198.51.100.1' }: { school?: School; token?: string; method?: string; payload?: object; ip?: string } = {}) => {
  const reply = await app.inject({
    method: method as 'GET', url, headers: { host: school.host, 'x-forwarded-for': ip, ...(token && { authorization: `Bearer ${token}` }) }, ...(payload && { payload }),
  });
  return { status: reply.statusCode, headers: reply.headers, text: reply.body, json: () => reply.json() };
};
const PERIOD = 'begin_date=2025-02&end_date=2025-04';
const report = (key: string, format: string, query = PERIOD) => call(`/v1/analytics/counter51/${key}?${query}&format=${format}`, { token: analyst });
const total = (text: string, metric: string) => parseCounter(text).counts.filter((c) => c.metric === metric).reduce((n, c) => n + c.count, 0);

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'su'), await createSchool(admin, 'sub')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1', TRUSTED_PROXIES: '127.0.0.1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  [analyst, analystB, desk] = [await person(a, 'analyst'), await person(b, 'analyst'), await person(a, 'circulation_manager')];

  const add = async (key: string, kind: string, visibility = 'public') => {
    const [{ id }] = await rows(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, $2, $3, $4, now()) RETURNING id`, [a.id, kind, key, visibility]);
    ids[key] = id;
  };
  await add('Sách hay', 'book');
  await add('=Luận văn', 'thesis');
  await add('Bài báo', 'article');
  await add('Tên mật', 'book', 'withdrawn');
  ids.gone = randomUUID();
  await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'isbn', '9786041234567'), ($1, $3, 'handle', '20.500.1/7')`, [a.id, ids['Sách hay'], ids['=Luận văn']]);
  const usage = (key: string, day: string, ...counts: number[]) => admin.query('INSERT INTO analytics.item_usage_daily VALUES ($1, $2, $3, $4, $5, $6, $7)', [a.id, day, ids[key], ...counts]);
  await usage('Sách hay', '2025-03-02', 10, 8, 5, 4);
  await usage('Sách hay', '2025-03-20', 3, 2, 1, 1);
  await usage('Sách hay', '2025-04-20', 7, 7, 0, 0);
  await usage('=Luận văn', '2025-03-05', 4, 3, 2, 2);
  await usage('Bài báo', '2025-04-05', 6, 5, 6, 5);
  await usage('Tên mật', '2025-04-06', 2, 2, 1, 1);
  await usage('gone', '2025-04-07', 1, 1, 1, 1);
  // Trước ngày đếm cách mới chỉ có lượt mở đọc; từ ngày đó trở đi thì bảng cũ không được cộng thêm.
  const old = (day: string) => admin.query('INSERT INTO analytics.reading_daily VALUES ($1, $2, $3, $4, 9, 6)', [a.id, day, randomUUID(), ids['Sách hay']]);
  await old('2025-02-10');
  await old('2025-03-02');
  await admin.query(`INSERT INTO analytics.setting_counter (tenant_id, counter_since, rolled_at) VALUES ($1, '2025-03-01', '2025-04-30T17:30Z')`, [a.id]);
  const [{ id: one }, { id: two }] = await rows(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, 'x1', '{"vi":"Bộ một"}'), ($1, 'x2', '{"vi":"Bộ hai"}') RETURNING id`, [a.id]) as [{ id: string }, { id: string }];
  await admin.query('INSERT INTO catalog.instance_collection (tenant_id, instance_id, collection_id) VALUES ($1, $2, $4), ($1, $2, $5), ($1, $3, $4)', [a.id, ids['Sách hay'], ids['Bài báo'], one, two]);
});
afterAll(async () => {
  delete process.env.TRUSTED_PROXIES;
  await app?.close();
  await Promise.all([idp.stop(), admin.end()]);
});

describe('GET /v1/analytics/counter51/:report', () => {
  it('Đúng vai trò, theo cờ, chặn tham số sai', async () => {
    expect((await call(`/v1/analytics/counter51/ir?${PERIOD}`, { token: desk })).status).toBe(403);
    expect((await report('ir', 'json')).status).toBe(409);
    await feature(a, 'analytics', true);
    for (const query of ['', 'begin_date=2025-04&end_date=2025-02', 'begin_date=2020-01&end_date=2024-01', 'begin_date=2025-02-30&end_date=2025-04', 'begin_date=2025-02&end_date=2999-01']) {
      expect((await report('ir', 'json', query)).status, query).toBe(422);
    }
    expect((await report('ir', 'xml')).status).toBe(422);
    expect((await report('constructor', 'json')).status).toBe(404);
  });

  it('Khứ hồi: JSON và TSV đọc lại bằng parseCounter ra cùng số, khớp bảng nguồn; Total ≥ Unique', async () => {
    for (const key of ['ir', 'tr', 'pr', 'dr']) {
      const [json, tsv] = [(await report(key, 'json')).text, (await report(key, 'tsv')).text];
      const read = [json, tsv].map((text) => {
        const { report: id, counts } = parseCounter(text);
        // TSV ghi cả tháng bằng 0, JSON thì bỏ.
        return { id, counts: counts.filter((c) => c.count).map((c) => `${c.month} ${c.metric} ${c.count}`).sort() };
      });
      expect(read[0]).toEqual(read[1]);
      expect(read[0]!.id).toBe(key.toUpperCase());
      for (const what of ['Item_Investigations', 'Item_Requests']) expect(total(json, `Total_${what}`)).toBeGreaterThanOrEqual(total(json, `Unique_${what}`));
    }
    // 9 lượt mở đọc tháng 2 từ bảng cũ, cộng 16 lượt cách mới.
    for (const key of ['ir', 'pr']) {
      const { text } = await report(key, 'json');
      expect([total(text, 'Total_Item_Investigations'), total(text, 'Unique_Item_Investigations'), total(text, 'Total_Item_Requests'), total(text, 'Unique_Item_Requests')]).toEqual([33, 28, 25, 20]);
    }
  });

  it('IR: hình dạng JSON; tài liệu đã gỡ hay đã xoá thì không lộ nhan đề; ghi chú số cũ', async () => {
    const body = (await report('ir', 'json')).json();
    expect(body.Report_Header).toMatchObject({
      Release: '5.1', Report_ID: 'IR', Report_Name: 'Item Report', Institution_ID: { Proprietary: [`UniLib:${a.slug}`] },
      Report_Filters: { Begin_Date: '2025-02-01', End_Date: '2025-04-30' },
    });
    expect(body.Report_Header.Exceptions).toEqual([
      { Code: 3031, Message: 'Usage Not Ready for Requested Dates', Data: '2025-04' }, // vẫn có trong báo cáo, nhưng chưa trọn tháng
      { Code: 3040, Message: 'Partial Data Returned', Data: expect.stringContaining('Before 2025-03-01') },
    ]);
    const items: { Item: string; Item_ID: object; Attribute_Performance: { Data_Type: string; Performance: object }[] }[] = body.Report_Items[0].Items;
    expect(items.map((i) => i.Item).sort()).toEqual(['', '', '=Luận văn', 'Bài báo', 'Sách hay']);
    expect(JSON.stringify(body)).not.toContain('Tên mật');
    expect(items.find((i) => i.Item === 'Sách hay')).toEqual({
      Item: 'Sách hay', Item_ID: { Proprietary: `UniLib:${ids['Sách hay']}`, ISBN: '9786041234567' }, Platform: 'UniLib', Publisher: expect.any(String),
      Attribute_Performance: [{ Data_Type: 'Book', Performance: {
        Total_Item_Investigations: { '2025-03': 13, '2025-04': 7 }, Total_Item_Requests: { '2025-02': 9, '2025-03': 6 },
        Unique_Item_Investigations: { '2025-03': 10, '2025-04': 7 }, Unique_Item_Requests: { '2025-02': 6, '2025-03': 5 },
      } }],
    });
    expect(items.find((i) => i.Item === '=Luận văn')!.Item_ID).toMatchObject({ URI: 'https://hdl.handle.net/20.500.1/7' });
  });

  it('TR chỉ có nhan đề và thêm Unique_Title cho sách; PR một nền tảng; DR mỗi bộ sưu tập', async () => {
    const tr = (await report('tr', 'json')).json().Report_Items;
    expect(tr.map((t: { Title: string }) => t.Title)).not.toContain('Bài báo');
    const metrics = (title: string) => Object.keys(tr.find((t: { Title: string }) => t.Title === title).Attribute_Performance[0].Performance);
    expect(metrics('Sách hay')).toContain('Unique_Title_Requests');
    expect(metrics('=Luận văn')).not.toContain('Unique_Title_Requests');
    const pr = (await report('pr', 'json')).json().Report_Items;
    expect(pr).toHaveLength(1);
    expect(Object.keys(pr[0])).toEqual(['Platform', 'Attribute_Performance']);
    expect(pr[0].Attribute_Performance.map((p: { Data_Type: string }) => p.Data_Type)).toEqual(['Article', 'Book', 'Thesis_or_Dissertation', 'Unspecified']);
    const dr = (await report('dr', 'json')).json().Report_Items;
    expect(dr.map((d: { Database: string; Attribute_Performance: object[] }) => [d.Database, d.Attribute_Performance.length])).toEqual([['Bộ hai', 1], ['Bộ một', 2]]);
  });

  it('TSV: 13 dòng đầu, dòng trống, cột đúng thứ tự, bỏ dòng tổng bằng 0, chặn công thức Excel', async () => {
    const { text, headers } = await report('ir', 'tsv');
    expect(headers['content-disposition']).toBe('attachment; filename="counter-ir-2025-02-2025-04.tsv"');
    const lines = text.trimEnd().split('\r\n').map((line) => line.split('\t'));
    expect(lines.slice(0, 13).map(([name]) => name)).toEqual(['Report_Name', 'Report_ID', 'Release', 'Institution_Name', 'Institution_ID', 'Metric_Types', 'Report_Filters', 'Report_Attributes', 'Exceptions', 'Reporting_Period', 'Created', 'Created_By', 'Registry_Record']);
    expect(lines[13]).toEqual(['']);
    expect(lines[14]).toEqual(['Item', 'Publisher', 'Publisher_ID', 'Platform', 'DOI', 'Proprietary_ID', 'ISBN', 'Print_ISSN', 'Online_ISSN', 'URI', 'Data_Type', 'Metric_Type', 'Reporting_Period_Total', 'Feb-2025', 'Mar-2025', 'Apr-2025']);
    for (const line of lines.slice(15)) {
      const [sum, ...months] = line.slice(12).map(Number);
      expect(sum).toBeGreaterThan(0);
      expect(months.reduce((x, y) => x + y, 0)).toBe(sum);
    }
    expect(text).toContain("'=Luận văn");
  });

  it('Lọc Metric_Type, Data_Type; giá trị và tham số lạ thì bỏ qua kèm ghi chú', async () => {
    const body = (await report('ir', 'json', `${PERIOD}&metric_type=Total_Item_Requests&data_type=Book|Article|La&yop=2020`)).json();
    expect(body.Report_Header.Report_Filters).toMatchObject({ Metric_Type: ['Total_Item_Requests'], Data_Type: ['Book', 'Article'] });
    expect(body.Report_Header.Exceptions.map((e: { Code: number; Data: string }) => [e.Code, e.Data]).slice(2)).toEqual([[3050, 'yop'], [3060, 'data_type']]);
    expect(total(JSON.stringify(body), 'Total_Item_Requests')).toBe(9 + 6 + 6 + 1);
    expect(parseCounter(JSON.stringify(body)).counts.every((c) => c.metric === 'Total_Item_Requests')).toBe(true);
    const empty = (await report('ir', 'json', 'begin_date=2025-04&end_date=2025-04&data_type=Journal')).json();
    expect([empty.Report_Items, empty.Report_Header.Exceptions.map((e: { Code: number }) => e.Code)]).toEqual([[], [3031]]);
    const none = (await report('ir', 'json', 'begin_date=2025-03&end_date=2025-03&data_type=Journal')).json();
    expect(none.Report_Header.Exceptions).toEqual([{ Code: 3030, Message: 'No Usage Available for Requested Dates' }]);
    expect(parseRequest('ir', { begin_date: '2025-01', end_date: '2027-12' }, [])).not.toHaveProperty('Code'); // đúng 36 tháng
  });
});

describe('SUSHI', () => {
  let key: string;
  let client: string;
  const clients = '/v1/analytics/sushi/clients';
  const query = (overrides: Record<string, string> = {}) => new URLSearchParams({ customer_id: 'kho-1', requestor_id: 'ben-1', api_key: key, ...overrides }).toString();
  const sushi = (path: string, overrides: Record<string, string> = {}, options: Parameters<typeof call>[1] = {}) => call(`/v1/sushi/r51/${path}?${query(overrides)}`, options);

  it('Quản khoá: đúng vai trò, báo lỗi từng mục, khoá chỉ hiện một lần và chỉ lưu băm, có nhật ký', async () => {
    expect((await call(clients, { token: desk })).status).toBe(403);
    const body = { name: 'Bên thu thập', customerId: 'kho-1', requestorId: 'ben-1' };
    expect((await call(clients, { token: analyst, method: 'POST', payload: body })).status).toBe(409);
    await feature(a, 'sushi', true);
    const bad = await call(clients, { token: analyst, method: 'POST', payload: { customerId: 'có dấu' } });
    expect([bad.status, Object.keys(bad.json().fields)]).toEqual([422, ['name', 'customerId', 'requestorId']]);
    const made = await call(clients, { token: analyst, method: 'POST', payload: body });
    expect(made.status).toBe(201);
    ({ key, id: client } = made.json());
    const again = await call(clients, { token: analyst, method: 'POST', payload: { ...body, requestorId: 'ben-2' } });
    expect(again.json().fields).toEqual({ customerId: expect.stringContaining('đã cấp') });

    const list = await call(clients, { token: analyst });
    expect(list.json()).toMatchObject({ enabled: true, clients: [{ id: client, customerId: 'kho-1', keyLast4: key.slice(-4), enabled: true, lastUsedAt: null }] });
    expect(list.text).not.toContain(key);
    const [stored] = await rows('SELECT api_key_hash AS hash FROM analytics.sushi_client WHERE id = $1', [client]);
    expect(stored.hash.equals(createHash('sha256').update(key).digest())).toBe(true);
    const log = await rows(`SELECT detail::text FROM platform.audit_log WHERE tenant_id = $1 AND action = 'analytics.sushi_client.created'`, [a.id]);
    expect(log).toHaveLength(1);
    expect(log[0].detail).not.toContain(key);
    // Trường khác không thấy, không thu hồi được.
    expect((await call(clients, { token: analystB, school: b })).json().clients).toEqual([]);
    expect((await call(`${clients}/${client}`, { token: analystB, school: b, method: 'DELETE' })).status).toBe(404);
  });

  it('status công khai; mọi đường khác cần khoá, sai kiểu nào cũng cùng một lỗi', async () => {
    expect((await call('/v1/sushi/r51/status')).json()).toEqual([{ Description: expect.any(String), Service_Active: true }]);
    for (const path of ['members', 'reports', 'reports/ir']) {
      const none = await call(`/v1/sushi/r51/${path}`, { ip: '198.51.100.2' });
      expect([none.status, none.json().Code]).toEqual([400, 1030]);
      for (const wrong of [{ api_key: 'sai' }, { api_key: '' }, { requestor_id: 'ben-9' }, { customer_id: 'kho-9' }] as Record<string, string>[]) {
        const reply = await sushi(path, wrong, { ip: '198.51.100.2' });
        expect([reply.status, reply.json()]).toEqual([401, { Code: 2020, Message: 'APIKey Invalid' }]);
      }
    }
    // Khoá của trường A ở tên miền trường B.
    await feature(b, 'sushi', true);
    expect((await sushi('reports', {}, { school: b })).status).toBe(401);
  });

  it('members, reports; reports/ir và pr chỉ trả tháng đã gom trọn', async () => {
    expect((await sushi('members')).json()).toEqual([{ Customer_ID: 'kho-1', Requestor_ID: 'ben-1', Name: 'Bên thu thập', Institution_ID: { Proprietary: [`UniLib:${a.slug}`] } }]);
    const list = (await sushi('reports')).json();
    expect(list.map((r: { Report_ID: string; Path: string }) => [r.Report_ID, r.Path])).toEqual([['PR', '/r51/reports/pr'], ['IR', '/r51/reports/ir']]);
    // rolled_at là 00:30 ngày 1/5 giờ Việt Nam, lùi một giờ còn ở tháng 4: tháng 3 mới là tháng trọn.
    expect(list[0]).toMatchObject({ First_Month_Available: '2025-02', Last_Month_Available: '2025-03' });
    const reply = await sushi('reports/ir', { begin_date: '2025-03-01', end_date: '2025-04-30' });
    expect([reply.status, reply.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(reply.json().Report_Header.Exceptions).toEqual([{ Code: 3031, Message: 'Usage Not Ready for Requested Dates', Data: '2025-04' }]);
    expect(total(reply.text, 'Total_Item_Requests')).toBe(8);
    await admin.query(`UPDATE analytics.setting_counter SET rolled_at = '2025-04-30T18:30Z' WHERE tenant_id = $1`, [a.id]);
    expect(total((await sushi('reports/pr', { begin_date: '2025-03', end_date: '2025-04' })).text, 'Total_Item_Requests')).toBe(16);

    for (const path of ['reports/tr', 'reports/dr', 'reports/tr_b1', 'reports/IR']) expect((await sushi(path, { begin_date: '2025-03', end_date: '2025-04' })).status, path).toBe(404);
    for (const dates of [{}, { begin_date: '2025-04', end_date: '2025-03' }, { begin_date: '2020-01', end_date: '2023-01' }] as Record<string, string>[]) {
      const bad = await sushi('reports/ir', dates);
      expect([bad.status, bad.json().Code]).toEqual([400, 3020]);
    }
    const [used] = await rows('SELECT last_used_at IS NOT NULL AS used FROM analytics.sushi_client WHERE id = $1', [client]);
    expect(used.used).toBe(true);
  });

  it('30 yêu cầu mỗi phút cho mỗi bên; bên khác không bị ảnh hưởng', async () => {
    const other = (await call(clients, { token: analyst, method: 'POST', payload: { name: 'Bên hai', customerId: 'kho-2', requestorId: 'ben-2' } })).json().key;
    const codes: number[] = [];
    for (let i = 0; i < 40; i++) codes.push((await sushi('members')).status);
    expect(codes).toContain(429);
    const refused = await sushi('members');
    expect(refused.json()).toEqual({ Code: 1020, Message: 'Client has made too many requests' });
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect((await sushi('members', { customer_id: 'kho-2', requestor_id: 'ben-2', api_key: other })).status).toBe(200);
    client = (await call(clients, { token: analyst })).json().clients[1].id;
    key = other;
  });

  it('Tắt khoá, thu hồi, tắt cờ đều có hiệu lực ngay', async () => {
    const second = { customer_id: 'kho-2', requestor_id: 'ben-2' };
    const put = (enabled: unknown) => call(`${clients}/${client}`, { token: analyst, method: 'PUT', payload: { enabled } });
    expect((await put('x')).status).toBe(422);
    expect((await put(false)).status).toBe(200);
    expect((await sushi('members', second)).status).toBe(401);
    await put(true);
    expect((await sushi('members', second)).status).toBe(200);
    await feature(a, 'sushi', false);
    expect((await sushi('members', second)).status).toBe(404);
    expect((await call('/v1/sushi/r51/status')).json()[0].Service_Active).toBe(false);
    expect((await call(`${clients}/${client}`, { token: analyst, method: 'DELETE' })).status).toBe(200);
    await feature(a, 'sushi', true);
    expect((await sushi('members', second)).status).toBe(401);
  });
});
