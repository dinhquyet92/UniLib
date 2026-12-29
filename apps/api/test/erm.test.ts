import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { MAX_BYTES, parseKbart, readBytes } from '../src/modules/eresource/kbart.js';
import { locationFor, normaliseDomain, normalisePrefix, OpenError, targetOf } from '../src/modules/eresource/proxy.js';
import { Renewals } from '../src/modules/eresource/renewals.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

const DOMAINS = ['sciencedirect.com'];
const refused = (stored: unknown, domains = DOMAINS) => {
  try {
    targetOf(stored, domains);
  } catch (error) {
    if (error instanceof OpenError) return error.code;
    throw error;
  }
  return 'ok';
};

describe('ERM: kiểm địa chỉ đích của proxy', () => {
  it('nhận địa chỉ đúng, kể cả tên miền con, chữ hoa và IDN', () => {
    expect(targetOf('https://www.sciencedirect.com/journal/x?a=1', DOMAINS).href).toBe('https://www.sciencedirect.com/journal/x?a=1');
    expect(targetOf('HTTPS://SCIENCEDIRECT.COM', DOMAINS).href).toBe('https://sciencedirect.com/');
    const idn = new URL('https://thư-viện.vn').hostname;
    expect(targetOf('https://thư-viện.vn/a', [idn]).hostname).toBe(idn);
  });
  it.each([
    ['tên miền lạ', 'https://evil.example/x'],
    ['đuôi giống tên miền nhưng không phải tên miền con', 'https://notsciencedirect.com/x'],
    ['tên miền đích nằm trong đường dẫn', 'https://evil.example/sciencedirect.com'],
    ['user:pass@', 'https://sciencedirect.com@evil.example/x'],
    ['user@ ở phần authority', 'https://user:pw@sciencedirect.com/'],
    ['//evil', '//evil.example/x'],
    ['http:///evil', 'http:///evil.example'],
    ['dấu gạch ngược', 'https://sciencedirect.com\\@evil.example/'],
    ['gạch ngược trong đường dẫn', 'https://sciencedirect.com/a\\b'],
    ['xuống dòng đã mã hoá', 'https://sciencedirect.com/a%0d%0aSet-Cookie:x=1'],
    ['xuống dòng thật', 'https://sciencedirect.com/a\r\nX: y'],
    ['khoảng trắng', 'https://sciencedirect.com/a b'],
    ['tab', 'https://sciencedirect.com/\ta'],
    ['ký tự NUL', 'https://sciencedirect.com/\u0000'],
    ['javascript:', 'javascript:alert(1)'],
    ['ftp:', 'ftp://sciencedirect.com/'],
    ['data:', 'data:text/html,x'],
    ['IP', 'https://127.0.0.1/'],
    ['không phải chuỗi', null],
  ])('chặn %s', (_, stored) => {
    expect(refused(stored)).not.toBe('ok');
  });
  it('chặn khi chưa khai tên miền nào', () => {
    expect(refused('https://sciencedirect.com/', [])).toBe('domain_not_allowed');
  });
  it('chuẩn hoá tên miền khai và từ chối dạng lạ', () => {
    expect(normaliseDomain(' ScienceDirect.COM ')).toBe('sciencedirect.com');
    expect(normaliseDomain('thư-viện.vn')).toBe(new URL('https://thư-viện.vn').hostname);
    expect(normaliseDomain('thư-viện.vn')).toMatch(/^xn--/);
    for (const bad of ['https://a.com', 'a.com/x', 'a.com:8080', 'user@a.com', 'localhost', '10.0.0.1', 'a b.com', 'a.com%0d', '', 5]) expect(normaliseDomain(bad)).toBeNull();
  });
});

describe('ERM: địa chỉ proxy', () => {
  const target = targetOf('https://www.sciencedirect.com/a?x=1&y=%C3%A9#f', DOMAINS);
  it('mã hoá đích đúng một lần', () => {
    const location = locationFor('proxy', target, 'https://proxy.uni.example/login');
    expect(location).toBe(`https://proxy.uni.example/login?url=${encodeURIComponent(target.href)}`);
    expect(new URL(location).searchParams.get('url')).toBe(target.href);
    expect(location).not.toContain('%2525');
  });
  it('chế độ open chuyển thẳng tới đích', () => {
    expect(locationFor('open', target, null)).toBe(target.href);
  });
  it.each([
    'http://proxy.example/login', 'https://proxy.example/login?a=1', 'https://proxy.example/login#x', 'https://u:p@proxy.example/login',
    'https://proxy.example/log\\in', 'https://proxy.example/\nlogin', 'https://127.0.0.1/login', 'https://[::1]/login', '//proxy.example/login', 'proxy.example/login', 'https://proxy.example/%0d%0a', '',
  ])('từ chối tiền tố %j', (prefix) => {
    expect(normalisePrefix(prefix)).toBeNull();
    expect(() => locationFor('proxy', target, prefix)).toThrow(OpenError);
  });
  it('nhận tên miền nội bộ của trường', () => {
    expect(normalisePrefix('https://ezproxy.truong.local/login')).toBe('https://ezproxy.truong.local/login');
    expect(normalisePrefix('https://proxy.example')).toBe('https://proxy.example/');
  });
});

describe('ERM: đọc KBART', () => {
  const head = 'publication_title\tprint_identifier\tonline_identifier\tdate_first_issue_online\tdate_last_issue_online\ttitle_url\ttitle_id\tcoverage_depth\tembargo_info\tpublisher_name';
  it('đọc dòng đúng, cột lạ vào extra, báo từng dòng lỗi', () => {
    const { titles, errors, bad } = parseKbart([
      head,
      'Tạp chí A\t1234-5678\t8765-4321\t1990\t\thttps://x.example/a\tA1\tfulltext\t\tNXB X',
      'Không URL\t\t\t\t\t\tB1\t\t\t',
      'URL sai\t\t\t\t\tjavascript:alert(1)\tC1\t\t\t',
      'Có user\t\t\t\t\thttps://u:p@x.example/\tD1\t\t\t',
      '\t\t\t\t\thttps://x.example/e\tE1\t\t\t',
      'Quá nhiều cột\t\t\t\t\thttps://x.example/f\tF1\t\t\tX\tthừa',
      'Tạp chí A\t\t\t\t\thttps://x.example/a2\tA1\t\t\t',
    ].join('\r\n'));
    expect(titles.map((t) => t.rowKey)).toEqual(['A1', 'A1#8']);
    expect(titles[0]).toMatchObject({ publicationTitle: 'Tạp chí A', printId: '1234-5678', onlineId: '8765-4321', coverageFrom: '1990', coverageTo: null, depth: 'fulltext', extra: { publisher_name: 'NXB X', title_id: 'A1' } });
    expect(errors.map((e) => e.line)).toEqual([3, 4, 5, 6, 7]);
    expect(bad).toBe(5);
  });
  it('từ chối cả tệp khi thiếu cột bắt buộc, cột lặp, tên cột lạ hoặc trống', () => {
    for (const bad of ['', 'title_url\nhttps://a.example', 'publication_title\ttitle_url\ttitle_url\na\thttps://a.example\thttps://a.example', 'publication_title\ttitle_url\t<x>\n']) expect(() => parseKbart(bad)).toThrow();
  });
  it('giới hạn số dòng và kích thước, nhận gzip, chỉ UTF-8', () => {
    const rows = `${head}\n${'a\t\t\t\t\thttps://x.example\tT\t\t\t\n'.repeat(200_001)}`;
    expect(() => parseKbart(rows)).toThrow(/200\.000/);
    expect(() => readBytes(Buffer.alloc(MAX_BYTES + 1, 97))).toThrow(/20 MB/);
    expect(() => readBytes(gzipSync(Buffer.alloc(MAX_BYTES + 1, 97)))).toThrow(/20 MB/);
    expect(readBytes(gzipSync(Buffer.from('\uFEFFa')))).toBe('a');
    expect(() => readBytes(Buffer.from([0xff, 0xfe, 0x41]))).toThrow(/UTF-8/);
    expect(() => readBytes(Buffer.from([0x1f, 0x8b, 0x00]))).toThrow(/nén/);
  });
});

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let staff: string;
let reader: string;
let readerId: string;
let resourceId: string;

async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: object | Buffer, token = staff, school = a) {
  const reply = await app.inject({
    method, url: path,
    headers: { host: school.host, authorization: `Bearer ${token}`, ...(Buffer.isBuffer(payload) && { 'content-type': 'application/octet-stream' }) },
    ...(payload && { payload }),
  });
  const type = String(reply.headers['content-type'] ?? '');
  return { status: reply.statusCode, body: type.includes('json') ? reply.json() : null, headers: reply.headers };
}
const day = (offset: number) => new Date(Date.now() + 7 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
async function person(school: School, role?: string) {
  const code = `erm${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người thử') RETURNING id`, [school.id, code]);
  if (role) await admin.query(`INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)`, [school.id, id, role]);
  return { id: id as string, token: await idp.accessToken(code, role ? 'admin' : 'web') };
}

describe('ERM: hợp đồng, KBART, mở qua proxy', () => {
  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
    idp = await TestIdp.start({});
    a = await createSchool(admin, 'erm');
    b = await createSchool(admin, 'ermb');
    for (const school of [a, b]) {
      await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
      await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'acquisitions', true)`, [school.id]);
    }
    staff = (await person(a, 'eresource_manager')).token;
    ({ id: readerId, token: reader } = await person(a));
    Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1' });
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    ({ body: { id: resourceId } } = await call('POST', '/v1/eresources', { name: 'ScienceDirect', url: 'https://www.sciencedirect.com/browse' }));
  });
  afterAll(async () => {
    await app?.close();
    await idp.stop();
    await admin.end();
  });

  it('licence, điều khoản và thoả thuận; bạn đọc không vào được', async () => {
    expect((await call('POST', '/v1/erm/licences', { name: 'HĐ Elsevier' }, reader)).status).toBe(403);
    expect((await call('POST', '/v1/erm/licences', { name: '' })).status).toBe(422);
    expect((await call('POST', '/v1/erm/licences', { name: 'X', startsOn: '2026-02-01', endsOn: '2026-01-01' })).status).toBe(422);
    expect((await call('POST', '/v1/erm/licences', { name: 'X', terms: [{ term: 'khong_co', value: 'permitted' }] })).status).toBe(422);
    const { body: { id } } = await call('POST', '/v1/erm/licences', {
      name: 'HĐ Elsevier', licensor: 'Elsevier', startsOn: day(-300), endsOn: day(30), status: 'active',
      terms: [{ term: 'ill_print', value: 'permitted' }, { term: 'text_data_mining', value: 'prohibited', note: 'Cấm cào dữ liệu' }],
    });
    expect((await call('POST', '/v1/erm/licences', { name: 'HĐ Elsevier' })).status).toBe(422);
    const agreement = await call('POST', '/v1/erm/agreements', { name: 'Elsevier 2026', resourceId, licenceId: id, status: 'active', cancelBy: day(10), noticeDays: 45 });
    expect(agreement.status).toBe(201);
    expect((await call('POST', '/v1/erm/agreements', { name: 'Lạc', resourceId: randomUUID() })).status).toBe(422);
    const { body } = await call('GET', '/v1/erm/licences');
    expect(body.licences[0]).toMatchObject({ name: 'HĐ Elsevier', daysLeft: 30, terms: [{ term: 'ill_print', value: 'permitted' }, { term: 'text_data_mining', value: 'prohibited' }] });
    expect(body.agreements[0]).toMatchObject({ resourceName: 'ScienceDirect', cancelDaysLeft: 10, noticeDays: 45 });
    expect((await call('DELETE', `/v1/erm/licences/${id}`)).status).toBe(409);
    expect((await call('GET', '/v1/erm/licences', undefined, staff, b)).status).toBeGreaterThanOrEqual(401);
  });

  it('nhắc hạn phát một lần dù chạy hai lần, đổi hạn thì nhắc lại', async () => {
    const run = () => app.get(TenantContext).run(a, () => app.get(Renewals, { strict: false }).remind());
    await Promise.all([run(), run()]);
    await run();
    const events = async (type: string) => (await admin.query(`SELECT data FROM platform.outbox WHERE tenant_id = $1 AND type = $2`, [a.id, type])).rows.map((r) => r.data);
    const [licence] = (await call('GET', '/v1/erm/licences')).body.licences;
    expect(await events('vn.edu.unilib.eresource.licence_expiring.v1')).toEqual([{ licenceId: licence.id, endsOn: day(30), daysLeft: 30 }]);
    expect(await events('vn.edu.unilib.eresource.cancel_by.v1')).toEqual([expect.objectContaining({ resourceId, cancelBy: day(10), daysLeft: 10 })]);
    await call('PUT', `/v1/erm/licences/${licence.id}`, { name: licence.name, status: 'active', endsOn: day(20) });
    await run();
    expect(await events('vn.edu.unilib.eresource.licence_expiring.v1')).toHaveLength(2);
  });

  it('nhập KBART: báo dòng lỗi, thay toàn bộ nên nhập lại không nhân đôi, nhận gzip', async () => {
    const head = 'publication_title\tprint_identifier\tonline_identifier\ttitle_url\ttitle_id\tpublisher_name';
    const file = [head, 'Tạp chí A\t1234-5678\t\thttps://x.example/a\tA1\tNXB', 'Tạp chí B\t\t8765-4321\thttps://x.example/b\tB1\t', 'Hỏng\t\t\tjavascript:alert(1)\tC1\t'].join('\n');
    expect((await call('POST', `/v1/erm/kbart/${resourceId}`, Buffer.from('rác'))).status).toBe(422);
    const first = await call('POST', `/v1/erm/kbart/${resourceId}?name=a.tsv`, Buffer.from(file));
    expect(first.body).toEqual({ rowsOk: 2, rowsBad: 1, errors: [{ line: 4, message: expect.stringContaining('title_url') }] });
    const again = await call('POST', `/v1/erm/kbart/${resourceId}`, gzipSync(Buffer.from(file)));
    expect(again.body.rowsOk).toBe(2);
    const count = await admin.query(`SELECT count(*)::int AS n FROM eresource.title WHERE resource_id = $1`, [resourceId]);
    expect(count.rows[0].n).toBe(2);
    const { body } = await call('GET', '/v1/erm/titles?q=8765-4321');
    expect(body.items).toEqual([expect.objectContaining({ title: 'Tạp chí B', resourceName: 'ScienceDirect' })]);
    expect((await call('GET', '/v1/erm/kbart')).body.resources[0]).toMatchObject({ titles: 2, rowsOk: 2, rowsBad: 1 });
    expect((await call('POST', `/v1/erm/kbart/${randomUUID()}`, Buffer.from(file))).status).toBe(404);
  });

  describe('open', () => {
    const open = (id = resourceId, token = reader) => call('GET', `/v1/eresources/${id}/open`, undefined, token);
    const setUrl = (url: string | null) => admin.query(`UPDATE eresource.resource SET url = $2 WHERE id = $1`, [resourceId, url]);
    const flag = (on: boolean) => admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'eresource_proxy', $2) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = $2`, [a.id, on]);
    const opens = async () => (await admin.query(`SELECT coalesce(sum(count), 0)::int AS n FROM eresource.open_count WHERE resource_id = $1`, [resourceId])).rows[0].n as number;

    it('cờ tắt thì không mở', async () => {
      expect((await open()).body.code).toBe('feature_off');
    });

    it('cấu hình: tiền tố xấu bị từ chối, tên miền chuẩn hoá', async () => {
      await flag(true);
      expect((await call('PUT', '/v1/erm/access/config', { loginPrefix: 'http://proxy.example/login' }, reader)).status).toBe(403);
      for (const loginPrefix of ['http://proxy.example/login', 'https://proxy.example/login?x=1', 'https://u:p@proxy.example/login']) {
        expect((await call('PUT', '/v1/erm/access/config', { loginPrefix, enabled: true })).status).toBe(422);
      }
      expect((await call('PUT', '/v1/erm/access/config', { loginPrefix: 'https://proxy.uni.example/login', enabled: true })).status).toBe(200);
      expect((await call('PUT', `/v1/erm/access/${resourceId}`, { mode: 'proxy', domains: ['https://evil.example/x'] })).status).toBe(422);
      expect((await call('PUT', `/v1/erm/access/${resourceId}`, { mode: 'vpn', domains: [] })).status).toBe(422);
      expect((await call('PUT', `/v1/erm/access/${resourceId}`, { mode: 'proxy', domains: ['ScienceDirect.com'] })).body).toEqual({ mode: 'proxy', domains: ['sciencedirect.com'] });
    });

    it('chuyển hướng qua proxy đúng URL lưu, đếm ẩn danh', async () => {
      await admin.query(`INSERT INTO eresource.subscription (tenant_id, resource_id, starts_on, ends_on, cost) VALUES ($1, $2, $3, $4, 1)`, [a.id, resourceId, day(-30), day(30)]);
      const reply = await open();
      expect(reply.status).toBe(302);
      expect(reply.headers.location).toBe(`https://proxy.uni.example/login?url=${encodeURIComponent('https://www.sciencedirect.com/browse')}`);
      expect(reply.headers['referrer-policy']).toBe('no-referrer');
      expect(await opens()).toBe(1);
      const columns = (await admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'open_count'`)).rows.map((r) => r.column_name);
      expect(columns.join()).not.toMatch(/person|user/);
      expect((await open(resourceId, 'sai')).status).toBe(401);
      expect((await call('GET', `/v1/eresources/${resourceId}/open?url=https://evil.example`, undefined, reader)).headers.location).toContain('sciencedirect.com');
    });

    it.each([
      ['evil.example', 'https://evil.example/x'],
      ['@', 'https://sciencedirect.com@evil.example/x'],
      ['%0d%0a', 'https://www.sciencedirect.com/a%0d%0aSet-Cookie:x=1'],
      ['gạch ngược', 'https://www.sciencedirect.com\\@evil.example/'],
    ])('chặn URL lưu có mẫu tấn công %s', async (_, url) => {
      await setUrl(url);
      const before = await opens();
      const reply = await open();
      expect(reply.status).toBe(409);
      expect(reply.headers.location).toBeUndefined();
      expect(await opens()).toBe(before);
    });

    it('hết kỳ đăng ký, người không hoạt động, cờ proxy tắt, chế độ khác', async () => {
      await setUrl('https://www.sciencedirect.com/browse');
      expect((await open()).status).toBe(302);
      await admin.query(`UPDATE iam.person SET status = 'suspended' WHERE id = $1`, [readerId]);
      expect((await open()).status).toBe(403);
      await admin.query(`UPDATE iam.person SET status = 'active' WHERE id = $1`, [readerId]);
      await admin.query(`UPDATE eresource.proxy_config SET enabled = false WHERE tenant_id = $1`, [a.id]);
      expect((await open()).body.code).toBe('proxy_off');
      await call('PUT', `/v1/erm/access/${resourceId}`, { mode: 'open', domains: ['sciencedirect.com'] });
      expect((await open()).headers.location).toBe('https://www.sciencedirect.com/browse');
      await call('PUT', `/v1/erm/access/${resourceId}`, { mode: 'campus', domains: ['sciencedirect.com'] });
      expect((await open()).body.code).toBe('campus_only');
      await call('PUT', `/v1/erm/access/${resourceId}`, { mode: 'open', domains: ['sciencedirect.com'] });
      await admin.query(`UPDATE eresource.subscription SET ends_on = $2 WHERE resource_id = $1`, [resourceId, day(-1)]);
      const ended = await open();
      expect([ended.status, ended.body.code]).toEqual([403, 'subscription_ended']);
      expect((await open(randomUUID())).status).toBe(404);
      await flag(false);
      expect((await open()).body.code).toBe('feature_off');
    });
  });
});
