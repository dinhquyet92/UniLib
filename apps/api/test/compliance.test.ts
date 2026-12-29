import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { provisionTenant } from '@unilib/storage';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { SaxesParser } from 'saxes';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseIso2709 } from '../src/modules/catalog/marc/iso2709.js';
import { parseMarcXml } from '../src/modules/catalog/marc/marcxml.js';
import type { MarcRecord } from '../src/modules/catalog/marc/record.js';
import type { Facts } from '../src/modules/compliance/facts.js';
import { FulltextJob } from '../src/modules/compliance/fulltext-job.js';
import { evaluate } from '../src/modules/compliance/indicators.js';
import { DEFINITIONS, INDICATOR_KEYS, type IndicatorKey, type Standard } from '../src/modules/compliance/standards.js';
import { column, xlsx } from '../src/modules/compliance/xlsx.js';
import { Ingestion } from '../src/modules/repository/ingestion.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { makePdf } from './pdf.mjs';
import { createSchool, type School } from './schools.js';

// Báo cáo theo thông tư và gói gửi Thư viện Quốc gia (docs/dac-ta/phap-ly-vn.md, mục 3.7, 3.8, 8). PostgreSQL, SeaweedFS, ClamAV đều là bản thật.
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-e5-s-'));
const bulkRoot = mkdtempSync(join(tmpdir(), 'unilib-e5-'));
const OPEN = { level: 'open', basis: 'open_licence', licenceName: 'CC BY 4.0' };
const YEAR = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric' }).format(new Date()));
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

interface User { readonly school: School; readonly token: string; readonly id: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let lan: User; // phụ trách báo cáo trường A
let binh: User; // phụ trách báo cáo trường B
let cataloger: User;
let officer: User;

const q = async <T extends pg.QueryResultRow = any>(text: string, values: unknown[] = []) => (await admin.query<T>(text, values)).rows;
async function makeUser(school: School, role: string): Promise<User> {
  const sub = randomUUID();
  const [{ id }] = await q(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Cán bộ thử') RETURNING id`, [school.id, sub]);
  await q('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return { school, token: await idp.accessToken(sub, 'admin'), id };
}
async function call(user: User, method: 'GET' | 'POST' | 'PUT', path: string, body?: object | Buffer) {
  const reply = await app.inject({
    method, url: path.startsWith('/') ? path : `/v1/compliance/${path}`,
    headers: { host: user.school.host, authorization: `Bearer ${user.token}`, ...(Buffer.isBuffer(body) && { 'content-type': 'application/octet-stream' }) },
    ...(body && { payload: body }),
  });
  return { status: reply.statusCode, headers: reply.headers, body: /json/.test(String(reply.headers['content-type'])) ? reply.json() : null, text: reply.body, raw: reply.rawPayload };
}
const inSchool = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);
const quiet = new AbortController().signal;
const worker = (school: School) => inSchool(school, () => app.get(FulltextJob, { strict: false }).next(quiet));

/** Đọc ZIP không nén qua thư mục trung tâm. */
function unzip(data: Buffer): Map<string, Buffer> {
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const files = new Map<string, Buffer>();
  for (let n = data.readUInt16LE(end + 10), at = data.readUInt32LE(end + 16); n > 0; n--) {
    const [size, name, extra, comment, local] = [data.readUInt32LE(at + 24), data.readUInt16LE(at + 28), data.readUInt16LE(at + 30), data.readUInt16LE(at + 32), data.readUInt32LE(at + 42)];
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    files.set(data.toString('utf8', at + 46, at + 46 + name), data.subarray(start, start + size));
    at += 46 + name + extra + comment;
  }
  return files;
}
function wellFormed(xml: string): void {
  const parser = new SaxesParser({ xmlns: true });
  parser.on('error', (error) => { throw error; });
  parser.write(xml).close();
}
const status = (body: any) => Object.fromEntries(body.report.indicators.map((i: any) => [i.key, i.status]));
const indicator = (body: any, key: string) => body.report.indicators.find((i: any) => i.key === key);

async function record(school: School, title: string, input: { kind?: string; author?: string; visibility?: string; year?: number | null } = {}): Promise<string> {
  const { kind = 'thesis', author = 'Tác giả thử', visibility = 'public', year = 2024 } = input;
  const [{ id }] = await q(`INSERT INTO catalog.instance (tenant_id, kind, title, language, published_year, visibility, first_public_at) VALUES ($1, $2, $3, 'vi', $4, $5, now()) RETURNING id`,
    [school.id, kind, title, year, visibility]);
  if (author) await q(`INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name, role) VALUES ($1, $2, 1, $3, 'author')`, [school.id, id, author]);
  return id;
}
async function attach(instanceId: string, policy: object, pages: number): Promise<string> {
  const content = makePdf({ pages });
  const begun = await call(cataloger, 'POST', `/v1/cataloging/records/${instanceId}/uploads`, { fileName: 'luan-an.pdf', size: content.length, label: 'Toàn văn', policy });
  expect(begun.status, begun.text).toBe(201);
  const { id } = begun.body;
  let last = await call(cataloger, 'PUT', `/v1/cataloging/uploads/${id}/parts/1`, content);
  if (last.body.state === 'receiving') last = await call(cataloger, 'POST', `/v1/cataloging/uploads/${id}/finish`);
  await inSchool(a, () => app.get(Ingestion, { strict: false }).next(quiet, id));
  expect((await q('SELECT state FROM repository.upload WHERE id = $1', [id]))[0].state).toBe('done');
  return last.body.objectId;
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'eva'), await createSchool(admin, 'evb')];
  for (const school of [a, b]) {
    await q(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  }
  await provisionTenant(a.slug, { endpoint: S3, admin: S3_ADMIN, secretsDir, retentionDays: 1 });
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '8', ALLOW_HTTP: '1', S3_ENDPOINT: S3, SECRETS_DIR: secretsDir, BULK_DIR: bulkRoot });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  [lan, binh, cataloger, officer] = [await makeUser(a, 'compliance_reporter'), await makeUser(b, 'compliance_reporter'), await makeUser(a, 'cataloger'), await makeUser(a, 'privacy_officer')];
}, 60_000);
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  for (const dir of [secretsDir, bulkRoot]) rmSync(dir, { recursive: true, force: true });
});

describe('Quy tắc thuần', () => {
  const facts: Facts = {
    year: 2026, today: '2026-12-31', until: '2026-12-31', learners: null, learnersHidden: false, courses: [], facilities: [], internal: null, loans: 0, online: null,
    downloadsSince: null, holdings: { titles: 0, copies: 0, digitalTitles: 0, theses: 0 }, people: [], spent: null,
  };
  const all = (confirmed: boolean) => new Map(INDICATOR_KEYS.map((key): [IndicatorKey, Standard] => [key, {
    id: key, indicator: key, ...DEFINITIONS[key], confirmedAt: confirmed ? '2026-12-01T00:00:00Z' : null, confirmedBy: null, confirmedById: null, version: 1 }]));
  const facility = { libraryId: 'x', code: 'A', name: 'A', copies: 100, version: 1, seats: 50, readingArea: 200, closedArea: null, openArea: null, closedCopies: null, staff: null, budget: null };

  it('thiếu số liệu thì mọi chỉ số là "chưa có số liệu", dù ngưỡng đã xác nhận', () => {
    expect(new Set(evaluate(facts, all(true)).map((i) => i.status))).toEqual(new Set(['no_data']));
  });
  it('một cơ sở chưa nhập thì tổng của trường chưa có, không coi cơ sở đó là 0', () => {
    const rows = evaluate({ ...facts, learners: 1000, facilities: [facility, { ...facility, seats: null, readingArea: null }] }, all(true));
    expect(rows.filter((i) => ['seats', 'reading_area', 'seat_area'].includes(i.key)).map((i) => i.status)).toEqual(['no_data', 'no_data', 'no_data']);
  });
  it('đúng bằng ngưỡng là đạt, thiếu một chút là chưa đạt; ngưỡng chưa xác nhận thì không kết luận', () => {
    const at = (seats: number, confirmed: boolean) => evaluate({ ...facts, learners: 1000, facilities: [{ ...facility, seats }] }, all(confirmed)).find((i) => i.key === 'seats')!;
    expect([at(50, true), at(49, true), at(50, false)].map(({ status, provisional, value }) => [status, provisional, value])).toEqual([
      ['met', 'met', 5], ['short', 'short', 4.9], ['unverified', 'met', 5]]);
  });
  it('số hoá dựa trên định mức bản, nên phải xác nhận cả hai định mức đó', () => {
    const map = all(true);
    map.set('reference_copies', { ...map.get('reference_copies')!, confirmedAt: null });
    const courses = [{ code: 'M', title: 'M', orgUnit: null, learners: 100, items: [{ requirement: 'textbook' as const, holdings: { copies: 0, seats: 3, unlimited: false } }] }];
    // 100 người học, 50 trên 1.000 thì cần 5 bản; một nửa là 2,5 nên 3 lượt đọc đồng thời là đủ.
    expect(evaluate({ ...facts, courses }, map).find((i) => i.key === 'digitised')).toMatchObject({ status: 'unverified', provisional: 'met', value: 100 });
    expect(evaluate({ ...facts, courses }, all(true)).find((i) => i.key === 'digitised')!.status).toBe('met');
  });
  it('.xlsx: đủ phần, XML đúng, chữ không bao giờ thành công thức', () => {
    const data = xlsx([{ name: 'Một/hai', rows: [['Tên', 'Số'], ['=1+1', 5], ['@SUM(A1)', null], ['<a> & "b"\u0001', 1.5]], widths: [10, 20] }, { name: 'Ba', rows: [['x']] }]);
    const files = unzip(data);
    expect([...files.keys()]).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']);
    for (const text of files.values()) wellFormed(text.toString('utf8'));
    const sheet = files.get('xl/worksheets/sheet1.xml')!.toString('utf8');
    expect(sheet).not.toMatch(/<f[ >]/);
    expect(sheet).toContain(`>'=1+1</t>`);
    expect(sheet).toContain(`>'@SUM(A1)</t>`);
    expect(sheet).toContain('&lt;a&gt; &amp; &quot;b&quot;</t>');
    expect(sheet).toContain('<c r="B2"><v>5</v></c>');
    expect([column(0), column(25), column(26), column(701), column(702)]).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
  });
});

describe('Báo cáo theo thông tư', () => {
  let closedId: string;

  it('cần vai trò; cờ tắt thì như không có', async () => {
    expect((await call(cataloger, 'GET', 'report')).status).toBe(403);
    expect((await call(lan, 'GET', 'report')).status).toBe(404);
    expect((await call(lan, 'GET', 'deliveries')).status).toBe(404);
    for (const school of [a, b]) await q(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'compliance_reports', true)`, [school.id]);
    expect((await call(officer, 'GET', 'report')).status).toBe(403);
    expect((await call(officer, 'GET', 'impact')).status).toBe(200);
  });

  it('chưa nhập gì: không chỉ số nào ra "đạt", ngưỡng nạp sẵn đều chưa đối chiếu', async () => {
    const { body } = await call(lan, 'GET', 'report');
    expect(Object.values(status(body))).not.toContain('met');
    expect(status(body)).toMatchObject({ seats: 'no_data', usage: 'no_data', internal_digital: 'no_data', textbook_copies: 'no_data' });
    const { body: list } = await call(lan, 'GET', 'standards');
    expect(list.standards).toHaveLength(10);
    expect(list.standards.every((s: any) => s.confirmedAt === null)).toBe(true);
    expect((await call(lan, 'GET', 'report?year=1999')).status).toBe(422);
  });

  it('nhóm dưới 5 người học thì ẩn, không ra số', async () => {
    const [{ id: course }] = await q(`INSERT INTO course.course (tenant_id, code, title) VALUES ($1, 'M1', '{"vi":"Môn"}') RETURNING id`, [a.id]);
    await q(`INSERT INTO course.section (tenant_id, course_id, external_id, term, valid) VALUES ($1, $2, 'M1-1', 'HK', daterange(current_date - 3, current_date + 90))`, [a.id, course]);
    const enrol = (count: number) => q(`
      WITH p AS (INSERT INTO iam.person (tenant_id, external_id, full_name) SELECT $1, gen_random_uuid()::text, 'SV' FROM generate_series(1, $2) RETURNING id)
      INSERT INTO course.enrolment (tenant_id, section_id, person_id, role) SELECT $1, s.id, p.id, 'student' FROM p, course.section s WHERE s.tenant_id = $1`, [a.id, count]);
    await enrol(4);
    let { body } = await call(lan, 'GET', 'report');
    expect(body.report.annual.find((r: any) => r.label.startsWith('Sinh viên có tên'))).toMatchObject({ value: null, hidden: true });
    expect(indicator(body, 'usage')).toMatchObject({ status: 'no_data', value: null });
    expect(JSON.stringify(indicator(body, 'seats'))).not.toContain('4 người học');
    await enrol(6);
    ({ body } = await call(lan, 'GET', 'report'));
    expect(body.report.annual.find((r: any) => r.label.startsWith('Sinh viên có tên'))).toMatchObject({ value: 10, hidden: false });
    await q(`INSERT INTO course.reading_item (tenant_id, course_id, requirement, instance_id, matched_by, citation) VALUES
             ($1, $2, 'textbook', $3, 'librarian', '{"title":"x"}'), ($1, $2, 'recommended', NULL, NULL, '{"title":"y"}')`, [a.id, course, a.instanceId]);
  });

  it('số tính tay khớp, và chỉ kết luận sau khi có người xác nhận ngưỡng', async () => {
    const { body: list } = await call(lan, 'GET', 'facilities');
    const library = list.facilities[0];
    expect(library).toMatchObject({ copies: 1, seats: null, version: 0 });
    const input = { year: YEAR, version: 0, seats: 2, readingArea: 6, closedArea: 0.01, openArea: null, closedCopies: 1, staff: 3, budget: 5_000_000 };
    expect((await call(lan, 'PUT', `facilities/${library.libraryId}`, { ...input, seats: -1, readingArea: 1.234 })).body.fields).toMatchObject({ seats: expect.any(String), readingArea: expect.any(String) });
    expect((await call(lan, 'PUT', `facilities/${library.libraryId}`, { ...input, closedCopies: 9 })).status).toBe(422);
    expect((await call(lan, 'PUT', `facilities/${library.libraryId}`, input)).status).toBe(200);
    expect((await call(lan, 'PUT', `facilities/${library.libraryId}`, input)).status).toBe(409);
    const [{ id: item }] = await q('SELECT id FROM catalog.item WHERE tenant_id = $1', [a.id]);
    const [{ id: reader }] = await q(`SELECT id FROM iam.person WHERE tenant_id = $1 AND external_id = 'SV1'`, [a.id]);
    await q(`INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, returned_at, outcome, rule_snapshot)
             SELECT $1, $2, $3, $4, now() + interval '1 day', now(), 'returned', '{}' FROM generate_series(1, 30)`, [a.id, item, reader, library.libraryId]);
    // Trước ngày đếm mới lấy lượt mở đọc; từ ngày đó lấy lượt đã lọc. Dòng của reading_daily từ ngày đó trở đi không được cộng lần nữa.
    await q(`INSERT INTO analytics.setting_counter (tenant_id, counter_since, rolled_at) VALUES ($1, make_date($2, 1, 1) , now())`, [a.id, YEAR]);
    await q(`INSERT INTO analytics.reading_daily VALUES ($1, make_date($2, 1, 1), gen_random_uuid(), $3, 7, 7)`, [a.id, YEAR, a.instanceId]);
    await q(`INSERT INTO analytics.item_usage_daily VALUES ($1, make_date($2, 1, 1), $3, 40, 30, 25, 20)`, [a.id, YEAR, a.instanceId]);

    const { body } = await call(lan, 'GET', 'report');
    // 10 người học. Giáo trình: 0,5 bản làm tròn lên 1, có 1. Tham khảo: dòng chưa gắn biểu ghi là thiếu.
    expect(indicator(body, 'textbook_copies')).toMatchObject({ value: 100, provisional: 'met', status: 'unverified' });
    expect(indicator(body, 'reference_copies')).toMatchObject({ value: 0, provisional: 'short', status: 'unverified' });
    expect(indicator(body, 'seats')).toMatchObject({ value: 20, required: 5, provisional: 'met' }); // 2 chỗ trên 10 người
    expect(indicator(body, 'seat_area')).toMatchObject({ value: 3, provisional: 'met' }); // 6 m² cho 2 chỗ
    expect(indicator(body, 'reading_area')).toMatchObject({ value: 6, provisional: 'short' });
    expect(indicator(body, 'closed_stack')).toMatchObject({ value: 10, provisional: 'met' }); // 0,01 m² cho 1 bản
    expect(indicator(body, 'open_stack')).toMatchObject({ value: null, status: 'no_data' });
    if (indicator(body, 'usage').standard) expect(indicator(body, 'usage')).toMatchObject({ value: 5.5, required: 10, provisional: 'short' }); // (30 + 25) / 10
    expect(Object.values(status(body))).not.toContain('met');

    const { standards } = (await call(lan, 'GET', 'standards')).body;
    const seats = standards.find((s: any) => s.indicator === 'seats');
    expect((await call(lan, 'POST', `standards/${seats.id}/confirm`, { version: 99 })).status).toBe(409);
    expect((await call(lan, 'POST', `standards/${seats.id}/confirm`, { version: 1 })).status).toBe(200);
    expect(status((await call(lan, 'GET', 'report')).body)).toMatchObject({ seats: 'met', seat_area: 'unverified' });
    // Sửa ngưỡng là mất xác nhận.
    const changed = await call(lan, 'PUT', `standards/${seats.id}`, { ...seats, version: 2, threshold: 25 });
    expect(changed.body.standards.find((s: any) => s.id === seats.id)).toMatchObject({ threshold: 25, confirmedAt: null, version: 3 });
    expect(indicator((await call(lan, 'GET', 'report')).body, 'seats')).toMatchObject({ status: 'unverified', provisional: 'short' });
  });

  it('nội sinh: tính cả bộ con, chỉ tệp đọc đã quét sạch', async () => {
    const [{ id: parent }] = await q(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, 'ns', '{"vi":"Nội sinh"}') RETURNING id`, [a.id]);
    const [{ id: child }] = await q(`INSERT INTO catalog.collection (tenant_id, code, name, parent_id) VALUES ($1, 'ns.con', '{"vi":"Con"}', $2) RETURNING id`, [a.id, parent]);
    await q('INSERT INTO catalog.instance_collection (tenant_id, instance_id, collection_id) VALUES ($1, $2, $3)', [a.id, a.instanceId, child]);
    expect((await call(lan, 'PUT', 'collections', { ids: [randomUUID()] })).status).toBe(422);
    expect((await call(lan, 'PUT', 'collections', { ids: [parent] })).body.collections.filter((c: any) => c.internal)).toHaveLength(1);
    expect(indicator((await call(lan, 'GET', 'report')).body, 'internal_digital')).toMatchObject({ value: 0, detail: '0 trên 1 tài liệu có tệp đọc' });
  });

  it('chốt: ảnh chụp không đổi theo số liệu mới, có SHA-256, sửa thì ra bản mới kèm lý do', async () => {
    const first = await call(lan, 'POST', 'reports', { year: YEAR, revision: 0 });
    expect(first.status, first.text).toBe(201);
    closedId = first.body.id;
    const [stored] = await q(`SELECT snapshot, encode(sha256, 'hex') AS sha FROM compliance.report WHERE id = $1`, [closedId]);
    expect([sha(stored.snapshot), first.body.sha256]).toEqual([stored.sha, stored.sha]);
    await q('DELETE FROM circulation.loan WHERE tenant_id = $1', [a.id]);
    const { body } = await call(lan, 'GET', `reports/${closedId}`);
    expect(body.report.annual.find((r: any) => r.label === 'Lượt mượn').value).toBe(30);
    expect((await call(lan, 'GET', 'report')).body.report.annual.find((r: any) => r.label === 'Lượt mượn').value).toBe(0);
    await expect(q(`UPDATE compliance.report SET snapshot = '{}' WHERE id = $1`, [closedId])).rejects.toThrow();
    expect((await call(lan, 'POST', 'reports', { year: YEAR, revision: 0, reason: 'x' })).status).toBe(409);
    expect((await call(lan, 'POST', 'reports', { year: YEAR, revision: 1 })).body.fields).toHaveProperty('reason');
    expect((await call(lan, 'POST', 'reports', { year: YEAR, revision: 1, reason: 'Sửa số mượn' })).body).toMatchObject({ revision: 2, reason: 'Sửa số mượn' });
    expect((await q(`SELECT count(*)::int AS n FROM platform.audit_log WHERE tenant_id = $1 AND action = 'compliance.report.close'`, [a.id]))[0].n).toBe(2);
  });

  it('tải .xlsx của bản đã chốt; LibreOffice mở được nếu máy có', async () => {
    const reply = await call(lan, 'GET', `reports/${closedId}/export`);
    expect([reply.status, reply.headers['cache-control']]).toEqual([200, 'no-store']);
    const files = unzip(reply.raw);
    for (const text of files.values()) wellFormed(text.toString('utf8'));
    expect(files.get('xl/worksheets/sheet1.xml')!.toString('utf8')).toContain('Chưa đối chiếu');
    expect(files.get('xl/worksheets/sheet3.xml')!.toString('utf8')).toContain('SHA-256');
    if (!existsSync('/usr/bin/soffice')) return;
    const dir = mkdtempSync(join(tmpdir(), 'unilib-e5-x-'));
    try {
      writeFileSync(join(dir, 'bao-cao.xlsx'), reply.raw);
      execFileSync('/usr/bin/soffice', ['--headless', `-env:UserInstallation=file://${dir}/ho-so`, '--convert-to', 'csv:Text - txt - csv (StarCalc):44,34,76', '--outdir', dir, join(dir, 'bao-cao.xlsx')], { stdio: 'ignore', timeout: 90_000 });
      expect(readFileSync(join(dir, 'bao-cao.csv'), 'utf8')).toContain('Chỗ ngồi trên người học');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 100_000);

  it('hai trường không lẫn số, không đọc được báo cáo của nhau', async () => {
    const { body } = await call(binh, 'GET', 'report');
    expect(body.closed).toEqual([]);
    expect(body.report.annual.find((r: any) => r.label.startsWith('Sinh viên có tên')).value).toBeNull();
    expect((await call(binh, 'GET', 'facilities')).body.facilities[0]).toMatchObject({ seats: null, version: 0 });
    expect((await call(binh, 'GET', `reports/${closedId}`)).status).toBe(404);
    expect((await call(binh, 'GET', `reports/${closedId}/export`)).status).toBe(404);
  });
});

describe('Gói gửi Thư viện Quốc gia', () => {
  const ids: Record<string, string> = {};
  let openObject: string;
  let delivery: any;
  const range = { kinds: ['thesis'], from: `${YEAR}-01-01`, to: `${YEAR}-12-31` };
  const detail = async () => (await call(lan, 'GET', `deliveries/${delivery.id}`)).body;
  const close = () => q(`UPDATE access.policy SET level = 'closed' WHERE digital_object_id = $1`, [openObject]);
  const reopen = () => q(`UPDATE access.policy SET level = 'open' WHERE digital_object_id = $1`, [openObject]);
  const basis = 'Tác giả đồng ý bằng văn bản số 12';

  it('phân loại: hạn chế thì loại, thiếu trường thì báo, không lộ nhan đề bài bị loại', async () => {
    Object.assign(ids, {
      open: await record(a, '=Luận án mở & "ngoặc"'), plain: await record(a, 'Luận văn không tệp'),
      closed: await record(a, 'Bí mật đóng tệp'), staff: await record(a, 'Bí mật đang ẩn', { visibility: 'staff' }),
      gone: await record(a, 'Bí mật đã gỡ', { visibility: 'withdrawn' }), noAuthor: await record(a, 'Thiếu tác giả', { author: '' }), book: await record(a, 'Sách khác loại', { kind: 'book' }),
    });
    openObject = await attach(ids.open!, OPEN, 2);
    await attach(ids.closed!, { level: 'closed' }, 3);
    await record(b, 'Luận án trường khác');
    expect((await call(lan, 'POST', 'deliveries/preview', range)).body).toEqual({ included: 2, invalid: 1, excluded: 3 });
    expect((await call(lan, 'POST', 'deliveries', { ...range, name: '', kinds: [] })).status).toBe(422);
    const made = await call(lan, 'POST', 'deliveries', { ...range, name: 'Đợt thử' });
    expect(made.status, made.text).toBe(201);
    delivery = made.body;
    const page = await detail();
    const by = new Map<string, any>(page.items.map((i: any) => [i.id, i]));
    expect([...by.keys()].sort()).toEqual([ids.open, ids.plain, ids.closed, ids.staff, ids.gone, ids.noAuthor].sort());
    expect(by.get(ids.closed!)).toMatchObject({ status: 'excluded', problems: ['closed'], title: null, authors: [], canSendFulltext: false });
    expect(by.get(ids.staff!)).toMatchObject({ status: 'excluded', problems: ['not_public'], title: null });
    expect(by.get(ids.noAuthor!)).toMatchObject({ status: 'invalid', problems: ['missing_author'] });
    expect(by.get(ids.open!)).toMatchObject({ status: 'included', canSendFulltext: true });
    expect(JSON.stringify(page)).not.toContain('Bí mật');
  }, 60_000);

  it('gói: MARC 21 và MARCXML đọc lại ra đúng biểu ghi, SHA-256 khớp, không có bài hạn chế', async () => {
    const reply = await call(lan, 'GET', `deliveries/${delivery.id}/package`);
    expect([reply.status, reply.headers['content-type'], reply.headers['cache-control']]).toEqual([200, 'application/zip', 'no-store']);
    const files = unzip(reply.raw);
    expect([...files.keys()]).toEqual(['marc21.xml', 'marc21.mrc', 'danh-sach.csv', 'manifest.json']);
    const manifest = JSON.parse(files.get('manifest.json')!.toString('utf8'));
    expect(manifest).toMatchObject({ format: 'unilib-goi-tvqg/1', records: 2, missingFromIso2709: [], fulltext: [] });
    for (const { name, sha256, bytes } of manifest.files) expect([sha(files.get(name)!), files.get(name)!.length]).toEqual([sha256, bytes]);
    const iso = parseIso2709(files.get('marc21.mrc')!, 100);
    const xml = parseMarcXml(files.get('marc21.xml')!, 100).records;
    expect([iso, xml].map((list) => list.flatMap(({ errors, warnings }) => [...errors, ...warnings]))).toEqual([[], []]);
    expect(iso.map(({ record }) => (record as MarcRecord).fields)).toEqual(xml.map(({ record }) => (record as MarcRecord).fields));
    const titles = iso.map(({ record }) => (record!.fields.find((f) => f.tag === '245') as any).subfields[0].value);
    expect(titles).toEqual(['=Luận án mở & "ngoặc"', 'Luận văn không tệp']);
    const csv = files.get('danh-sach.csv')!.toString('utf8');
    expect(csv).toContain(`"'=Luận án mở & ""ngoặc"""`);
    for (const data of files.values()) for (const hidden of ['Bí mật', 'Thiếu tác giả', 'trường khác', ids.closed!, ids.staff!, ids.gone!]) expect(data.includes(hidden)).toBe(false);
    // Tải lại, dữ liệu không đổi, ra đúng từng byte.
    expect((await call(lan, 'GET', `deliveries/${delivery.id}/package`)).raw.equals(reply.raw)).toBe(true);
    expect((await detail()).delivery.packageSha256).toBe(sha(reply.raw));
  });

  it('bài vừa bị đóng thì rời gói ngay lần tải sau', async () => {
    await close();
    const files = unzip((await call(lan, 'GET', `deliveries/${delivery.id}/package`)).raw);
    expect(JSON.parse(files.get('manifest.json')!.toString('utf8')).records).toBe(1);
    for (const data of files.values()) expect(data.includes(ids.open!)).toBe(false);
    await reopen();
  });

  it('đề tài đang được đề nghị hạn chế công bố thì rời gói dù tệp còn mở, gỡ đề nghị thì vào lại', async () => {
    const [person] = await q(`SELECT id FROM iam.person WHERE tenant_id = $1 LIMIT 1`, [a.id]);
    const [row] = await q(
      `INSERT INTO repository.restriction (tenant_id, instance_id, kind, basis, requested_by) VALUES ($1, $2, 'fulltext', 'Thoả thuận sáng chế', $3) RETURNING id`,
      [a.id, ids.open, person.id]);
    const files = unzip((await call(lan, 'GET', `deliveries/${delivery.id}/package`)).raw);
    expect(JSON.parse(files.get('manifest.json')!.toString('utf8')).records).toBe(1); // còn bài không tệp
    for (const data of files.values()) expect(data.includes(ids.open!)).toBe(false);
    expect((await call(lan, 'GET', `deliveries/${delivery.id}`)).body.items.find((i: any) => i.id === ids.open)).toMatchObject({ status: 'excluded', problems: ['restricted'], title: null });
    await q(`UPDATE repository.restriction SET state = 'cancelled', version = version + 1 WHERE id = $1`, [row.id]);
    expect(JSON.parse(unzip((await call(lan, 'GET', `deliveries/${delivery.id}/package`)).raw).get('manifest.json')!.toString('utf8')).records).toBe(2);
  });

  it('toàn văn: từng cuốn, phải có căn cứ, worker chép và băm lại; bị đóng giữa chừng thì phải chép lại', async () => {
    const choose = async (instance: string, value: string | null) => call(lan, 'PUT', `deliveries/${delivery.id}/items/${instance}`, { basis: value, version: (await detail()).delivery.version });
    expect((await choose(ids.open!, 'ngắn')).status).toBe(422);
    expect((await choose(ids.plain!, basis)).status).toBe(422);
    expect((await choose(ids.closed!, basis)).status).toBe(422);
    expect((await choose(ids.open!, basis)).body).toMatchObject({ needsBuild: true, counts: { fulltext: 1 } });
    expect((await call(lan, 'GET', `deliveries/${delivery.id}/package`)).status).toBe(409);
    const build = async () => {
      expect((await call(lan, 'POST', `deliveries/${delivery.id}/build`, { version: (await detail()).delivery.version })).status).toBe(200);
      expect(await worker(a)).toBe(true);
      return (await detail()).delivery;
    };
    const built = await build();
    expect(built).toMatchObject({ state: 'ready', needsBuild: false, error: null });
    const [file] = readdirSync(built.fulltextDir);
    const manifest = JSON.parse(unzip((await call(lan, 'GET', `deliveries/${delivery.id}/package`)).raw).get('manifest.json')!.toString('utf8'));
    expect(manifest.fulltext).toEqual([{ instanceId: ids.open, files: [{ name: file, sha256: sha(readFileSync(join(built.fulltextDir, file!))), bytes: expect.any(Number) }] }]);

    await close();
    expect((await call(lan, 'GET', `deliveries/${delivery.id}/package`)).status).toBe(409);
    expect((await call(lan, 'POST', `deliveries/${delivery.id}/sent`, { version: (await detail()).delivery.version })).status).toBe(409);
    expect((await detail()).delivery).toMatchObject({ needsBuild: true, counts: { fulltext: 0 } });
    const again = await build();
    expect(again).toMatchObject({ state: 'ready', needsBuild: false, fulltextDir: null });
    expect(existsSync(built.fulltextDir)).toBe(false);
    await reopen();
  }, 60_000);

  it('đã gửi: chỉ khi gói còn đúng như lúc tải; sau đó không đổi được và không dựng gói khác', async () => {
    const version = async () => (await detail()).delivery.version;
    await call(lan, 'GET', `deliveries/${delivery.id}/package`);
    await q(`UPDATE catalog.instance SET title = 'Nhan đề mới' WHERE id = $1`, [ids.plain]);
    expect((await call(lan, 'POST', `deliveries/${delivery.id}/sent`, { version: await version() })).status).toBe(409);
    const last = await call(lan, 'GET', `deliveries/${delivery.id}/package`);
    expect((await call(lan, 'POST', `deliveries/${delivery.id}/sent`, { version: 0 })).body.code).toBe('conflict');
    expect((await call(lan, 'POST', `deliveries/${delivery.id}/sent`, { version: await version() })).body.state).toBe('sent');
    expect((await call(lan, 'GET', `deliveries/${delivery.id}/package`)).raw.equals(last.raw)).toBe(true);
    expect((await call(lan, 'PUT', `deliveries/${delivery.id}/items/${ids.open}`, { basis, version: await version() })).status).toBe(409);
    expect((await call(lan, 'POST', `deliveries/${delivery.id}/confirm`, { version: await version(), receiptNo: 'BN-1', confirmedOn: '2200-01-01' })).status).toBe(422);
    expect((await call(lan, 'POST', `deliveries/${delivery.id}/confirm`, { version: await version(), receiptNo: 'BN-1', confirmedOn: `${YEAR}-01-02` })).body).toMatchObject({ state: 'confirmed', receiptNo: 'BN-1' });
    await q(`UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = $1`, [ids.open]);
    expect((await call(lan, 'GET', `deliveries/${delivery.id}/package`)).status).toBe(409);
    expect((await detail()).items.find((i: any) => i.id === ids.open).title).toBeNull();
    await q(`UPDATE catalog.instance SET visibility = 'public' WHERE id = $1`, [ids.open]);
  });

  it('trường khác không thấy đợt gửi', async () => {
    expect((await call(binh, 'GET', 'deliveries')).body).toEqual({ deliveries: [] });
    expect((await call(binh, 'GET', `deliveries/${delivery.id}`)).status).toBe(404);
    expect((await call(binh, 'GET', `deliveries/${delivery.id}/package`)).status).toBe(404);
    expect((await call(binh, 'PUT', `thesis-deposits/${ids.open}`, { state: 'submitted', receiptNo: 'x', submittedOn: `${YEAR}-01-01`, version: 0 })).status).toBe(404);
  });

  it('nộp luận án: ba tình trạng, đủ thông tin mới ghi, bài ẩn không hiện', async () => {
    const save = (id: string, body: object) => call(lan, 'PUT', `thesis-deposits/${id}`, body);
    const { body } = await call(lan, 'GET', 'thesis-deposits');
    expect(body.items.map((i: any) => i.instanceId).sort()).toEqual([ids.open, ids.plain, ids.closed, ids.noAuthor].sort());
    expect(body.items.every((i: any) => i.state === 'not_submitted' && i.version === 0)).toBe(true);
    expect((await save(ids.open!, { state: 'submitted', version: 0 })).body.fields).toEqual({ receiptNo: expect.any(String), submittedOn: expect.any(String) });
    expect((await save(ids.plain!, { state: 'not_applicable', version: 0 })).body.fields).toHaveProperty('reason');
    expect((await save(ids.staff!, { state: 'not_submitted', version: 0 })).status).toBe(404);
    expect((await save(ids.open!, { state: 'submitted', receiptNo: 'TVQG-9', submittedOn: `${YEAR}-01-05`, version: 0 })).body).toMatchObject({ state: 'submitted', receiptNo: 'TVQG-9', version: 1 });
    expect((await save(ids.open!, { state: 'not_submitted', version: 0 })).status).toBe(409);
    expect((await save(ids.plain!, { state: 'not_applicable', reason: 'Luận văn thạc sĩ', version: 0 })).status).toBe(200);
    const counted = async (state: string) => (await call(lan, 'GET', `thesis-deposits?state=${state}`)).body.total;
    expect([await counted('submitted'), await counted('not_applicable'), await counted('not_submitted')]).toEqual([1, 1, 2]);
  });
});

describe('Bảng kê cho hồ sơ mẫu', () => {
  it('lấy từ mọi nguồn đã khai, bên nhận chỉ có tên máy chủ, đếm chủ thể theo trường', async () => {
    await q(`INSERT INTO platform.webhook_endpoint (tenant_id, name, url, types) VALUES ($1, 'LMS thử', 'https://nhan.example/duong-dan?khoa=bi-mat', ARRAY['loan.created'])`, [a.id]);
    const reply = await call(officer, 'GET', 'impact');
    const { body } = reply;
    expect(body.sources.map((s: any) => s.key)).toEqual(expect.arrayContaining(['iam', 'circulation', 'repository']));
    expect(body.recipients.find((r: any) => r.kind === 'webhook')).toMatchObject({ name: 'LMS thử', host: 'nhan.example', active: true });
    expect(reply.text).not.toContain('bi-mat');
    expect(body.subjects).toBe((await q(`SELECT count(*)::int AS n FROM iam.person WHERE tenant_id = $1 AND status <> 'erased'`, [a.id]))[0].n);
    const files = unzip((await call(officer, 'GET', 'impact/export')).raw);
    for (const text of files.values()) wellFormed(text.toString('utf8'));
    expect(files.get('xl/worksheets/sheet1.xml')!.toString('utf8')).toContain('người viết điền');
    expect((await call(binh, 'GET', 'impact')).text).not.toContain('LMS thử');
  });
});
