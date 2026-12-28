import { randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { needed } from '../src/modules/analytics/accreditation.js';
import { monthStart } from '../src/modules/analytics/dashboard.js';
import { maskGroups } from '../src/modules/analytics/privacy.js';
import { Analytics } from '../src/modules/analytics/public/record.js';
import { Readings } from '../src/modules/analytics/readings.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let analyst: string;
let analystB: string;
let outsider: string;

const one = async (text: string, values: unknown[]) => (await admin.query(text, values)).rows[0];

async function person(school: School, role: string | null) {
  const code = `tk${randomUUID().slice(0, 8)}`;
  const { id } = await one(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Cán bộ') RETURNING id`, [school.id, code]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return idp.accessToken(code, 'admin');
}
async function call(token: string, method: 'GET' | 'PUT', path: string, payload?: object, school = a) {
  const reply = await app.inject({ method, url: `/v1/analytics${path}`, headers: { host: school.host, authorization: `Bearer ${token}` }, ...(payload && { payload }) });
  const json = String(reply.headers['content-type']).startsWith('application/') && String(reply.headers['content-type']).includes('json');
  return { status: reply.statusCode, body: json ? reply.json() : null, text: reply.body };
}
const collect = () => app.get(TenantContext).run(a, () => app.get(Readings, { strict: false }).collect());

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  a = await createSchool(admin, 'tk');
  b = await createSchool(admin, 'tkb');
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
    await admin.query(`INSERT INTO tenancy.domain VALUES ($2, $1, 'admin', true, now())`, [school.id, `admin.${school.slug}.example`]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  analyst = await person(a, 'analyst');
  analystB = await person(b, 'analyst');
  outsider = await person(a, 'circulation_manager');
});
afterAll(async () => {
  await app?.close();
  await idp.stop();
  await admin.end();
});

describe('Quy tắc thuần', () => {
  it('ẩn nhóm dưới 5, và ẩn thêm một nhóm khi chỉ còn một nhóm bị ẩn', () => {
    const counts = (list: number[]) => maskGroups(list.map((count) => ({ count }))).map((g) => g.count);
    expect(counts([12, 7, 3])).toEqual([12, null, null]);
    expect(counts([12, 4, 3])).toEqual([12, null, null]);
    expect(counts([12, 7, 0])).toEqual([12, 7, 0]);
  });
  it('số bản cần làm tròn lên, và tính tháng qua năm', () => {
    expect([needed(50, 0), needed(50, 1), needed(50, 101), needed(null, 100)]).toEqual([null, 1, 6, null]);
    expect([monthStart('2027-01-15', 0), monthStart('2027-01-15', 1), monthStart('2027-01-15', 12)]).toEqual(['2027-01-01', '2026-12-01', '2026-01-01']);
  });
});

describe('Thống kê', () => {
  let book: string;
  let thesis: string;
  let digital: string;

  it('cần vai trò; cờ tắt thì không trả số liệu', async () => {
    expect((await call(outsider, 'GET', '')).status).toBe(403);
    expect((await call(analyst, 'GET', '')).body).toEqual({ enabled: false });
    expect((await call(analyst, 'GET', '/accreditation')).body).toEqual({ enabled: false });
    const file = await call(analyst, 'GET', '/counter');
    expect([file.status, file.body.code]).toEqual([409, 'feature_off']);
    for (const school of [a, b]) await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'analytics', true)`, [school.id]);
  });

  it('gom lượt đọc: bỏ mở lặp trong 30 giây, mỗi người mỗi giờ một lượt duy nhất, chạy lại không nhân đôi', async () => {
    thesis = randomUUID();
    await admin.query(
      `INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at, published_year)
       VALUES ($1, $2, 'thesis', '=Luận văn thử', 'public', now(), 2026)`, [a.id, thesis]);
    ({ id: digital } = await one(`INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, 'Toàn văn') RETURNING id`, [a.id, thesis]));
    const { id: reader } = await one(`SELECT id FROM iam.person WHERE tenant_id = $1 AND external_id = 'SV1'`, [a.id]);
    // Giữa trưa hôm qua theo giờ Việt Nam: không vướng ranh giới ngày hay giờ dù chạy lúc nào.
    const open = (person: string | null, seconds: number) => admin.query(
      `INSERT INTO access.read_session (tenant_id, digital_object_id, file_id, person_id, onsite, ticket_hash, ticket_expires_at, started_at)
       VALUES ($1, $2, gen_random_uuid(), $3, false, $4, now(),
               (((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 1) + time '12:00') AT TIME ZONE 'Asia/Ho_Chi_Minh' + make_interval(secs => $5))`,
      [a.id, digital, person, randomBytes(32), seconds]);
    await open(reader, 0);
    await open(reader, 10); // bấm đúp
    await open(reader, 120);
    await open(null, 0);
    await open(null, 1); // khách: không biết có phải cùng người, tính cả hai
    await collect();
    await collect();
    const row = await one('SELECT requests, unique_requests, instance_id FROM analytics.reading_daily WHERE tenant_id = $1', [a.id]);
    expect(row).toEqual({ requests: 4, unique_requests: 3, instance_id: thesis });
    // Phiên đọc bị xoá thì số đã gom vẫn còn.
    await admin.query('DELETE FROM access.read_session WHERE tenant_id = $1', [a.id]);
    await collect();
    expect((await one('SELECT requests FROM analytics.reading_daily WHERE tenant_id = $1', [a.id])).requests).toBe(4);
  });

  it('bảng điều khiển khớp dữ liệu, ẩn số nhỏ và không lẫn trường', async () => {
    book = a.instanceId;
    const { id: reader } = await one(`SELECT id FROM iam.person WHERE tenant_id = $1 AND external_id = 'SV1'`, [a.id]);
    const { id: item, library_id: library } = await one('SELECT id, library_id FROM catalog.item WHERE tenant_id = $1', [a.id]);
    for (let i = 0; i < 6; i++) {
      await admin.query(
        `INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, returned_at, outcome, rule_snapshot)
         VALUES ($1, $2, $3, $4, now() + interval '1 day', now(), 'returned', '{}')`, [a.id, item, reader, library]);
    }
    const idle = randomUUID();
    await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, created_at) VALUES ($1, $2, 'book', 'Sách bỏ quên', now() - interval '2 years')`, [a.id, idle]);
    await admin.query(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode) VALUES ($1, $2, $3, 'BQ1')`, [a.id, idle, library]);
    const search = (group: string, times: number, results: number) => admin.query(
      `INSERT INTO discovery.search_log (tenant_id, query, results, patron_group) SELECT $1, 'kinh tế lượng', $4, $2 FROM generate_series(1, $3)`,
      [a.id, group, times, results]);
    await search('undergraduate', 8, 0);
    await search('lecturer', 2, 1);
    await search('staff', 6, 1);
    await app.get(TenantContext).run(a, () => app.get(Analytics, { strict: false }).record({ name: 'assistant.question' }));
    await app.get(TenantContext).run(a, () => app.get(Analytics, { strict: false }).record({ name: 'assistant.question' }));

    const { body } = await call(analyst, 'GET', '?months=3');
    expect(body.monthly).toHaveLength(3);
    expect(body.totals).toMatchObject({ loans: 6, reads: 4, searches: 16, misses: 8, copies: 2, turnover: 3 });
    expect(body.byKind).toEqual([{ kind: 'book', copies: 2, loans: 6, turnover: 3 }]);
    expect(body.top).toEqual([{ instanceId: book, title: `Sách của ${a.slug}`, loans: 6, reads: 0 }]);
    expect(body.unmet).toEqual([{ query: 'kinh tế lượng', searches: 16, misses: 8 }]);
    expect(body.groups).toEqual([{ group: 'undergraduate', count: 8 }, { group: 'staff', count: null }, { group: 'lecturer', count: null }]);
    expect(body.usage).toEqual([{ name: 'assistant.question', count: 2 }]);
    expect(body.unused).toMatchObject({ months: 12, total: 1, items: [{ instanceId: idle, title: 'Sách bỏ quên', copies: 1 }] });
    expect((await call(analyst, 'GET', '/unused')).text).toContain('Sách bỏ quên');

    const other = (await call(analystB, 'GET', '?months=3', undefined, b)).body;
    expect(other.totals).toMatchObject({ loans: 0, reads: 0, searches: 0, copies: 1 });
    expect([other.top, other.usage, other.unused.total]).toEqual([[], [], 0]);
  });

  it('báo cáo kiểm định theo ngưỡng cấu hình được', async () => {
    await admin.query(`INSERT INTO iam.org_unit (tenant_id, code, name) VALUES ($1, 'KT', '{"vi":"Kinh tế"}')`, [a.id]);
    const course = async (code: string, items: [string, string | null][]) => {
      const { id } = await one(`INSERT INTO course.course (tenant_id, code, title, org_unit) VALUES ($1, $2, '{"vi":"Môn thử"}', 'KT') RETURNING id`, [a.id, code]);
      await admin.query(
        `INSERT INTO course.section (tenant_id, course_id, external_id, term, valid, planned_size)
         VALUES ($1, $2, $3, 'HK1', daterange(current_date - 10, current_date + 90), 100)`, [a.id, id, `${code}-1`]);
      for (const [requirement, instance] of items) {
        await admin.query(
          `INSERT INTO course.reading_item (tenant_id, course_id, requirement, instance_id, matched_by, citation)
           VALUES ($1, $2, $3, $4::uuid, CASE WHEN $4::uuid IS NOT NULL THEN 'librarian' END, '{"title":"x"}')`, [a.id, id, requirement, instance]);
      }
    };
    await course('KT101', [['textbook', book], ['recommended', null]]);
    await course('KT102', []);

    let { body } = await call(analyst, 'GET', '/accreditation');
    // 100 người học, 50 bản trên 1.000 thì cần 5 bản; kho có 1.
    expect(body.courses.map((c: { code: string; status: string }) => [c.code, c.status])).toEqual([['KT101', 'short'], ['KT102', 'no_list']]);
    expect(body.courses[0]).toMatchObject({ learners: 100, textbook: { listed: 1, available: 1, enough: 0 }, recommended: { listed: 1, available: 0 } });
    expect(body.units).toEqual([expect.objectContaining({ unit: 'KT', name: 'Kinh tế', courses: 2, withList: 1, meeting: 0 })]);

    const bad = await call(analyst, 'PUT', '/settings', { textbookPer1000: 0 });
    expect([bad.status, Object.keys(bad.body.fields)]).toEqual([422, ['textbookPer1000', 'requiredPer1000', 'coveragePercent', 'unusedMonths']]);
    expect((await call(analyst, 'PUT', '/settings', { textbookPer1000: 10, requiredPer1000: 20, coveragePercent: 80, unusedMonths: 6 })).status).toBe(200);
    ({ body } = await call(analyst, 'GET', '/accreditation'));
    expect([body.settings.textbookPer1000, body.courses[0].status, body.summary.meeting]).toEqual([10, 'met', 1]);
    expect((await call(analyst, 'GET', '/accreditation/export')).text).toContain('KT101');
    expect((await call(analystB, 'GET', '/accreditation', undefined, b)).body).toMatchObject({ settings: { textbookPer1000: 50 }, courses: [] });
  });

  it('COUNTER chỉ kể tài liệu do trường phát hành, số khớp lượt đã gom', async () => {
    const report = await call(analyst, 'GET', `/counter`);
    expect(report.status).toBe(200);
    const lines = report.text.split('\r\n').map((line) => line.split('\t'));
    expect(lines.slice(0, 3)).toEqual([['Report_Name', 'Item Report'], ['Report_ID', 'IR'], ['Release', '5.1']]);
    const head = lines.findIndex(([first]) => first === 'Item');
    const rows = lines.slice(head + 1).filter((line) => line.length > 1);
    const at = (name: string) => lines[head]!.indexOf(name);
    expect(rows.map((r) => [r[0], r[at('Data_Type')], r[at('Metric_Type')], r[at('Reporting_Period_Total')]])).toEqual([
      ["'=Luận văn thử", 'Thesis_or_Dissertation', 'Total_Item_Requests', '4'],
      ["'=Luận văn thử", 'Thesis_or_Dissertation', 'Unique_Item_Requests', '3'],
    ]);
    expect((await call(analyst, 'GET', '/counter?year=1999')).status).toBe(422);
    expect((await call(analystB, 'GET', '/counter', undefined, b)).text).not.toContain('Luận văn thử');
  });
});
