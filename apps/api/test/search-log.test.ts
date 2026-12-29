import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { SearchRequest } from '../src/modules/discovery/query.js';
import { loggable, SearchLog } from '../src/modules/discovery/search-log.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

it('Câu tìm: chuẩn hoá mà vẫn giữ dấu; bỏ câu trông như thông tin của một người, giữ ISBN', () => {
  expect(loggable('  Mạng   CẢM biến, (2024) '.normalize('NFD'))).toBe('mạng cảm biến 2024');
  expect(loggable('Lập trình C++ và C#')).toBe('lập trình c++ và c#');
  expect(loggable('giáo trình 2019-2020')).toBe('giáo trình 2019 2020');
  expect(loggable('ISBN 978-0-306-40615-7')).toBe('9780306406157');
  for (const raw of ['', ' ?! ', 'an@example.edu.vn', '0912 345 678', '0912.345.678', '001234567890', 'nguyễn an 20210001']) expect(loggable(raw), raw).toBeNull();
});

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

const search = async (query: string, token?: string) => {
  const reply = await app.inject({ method: 'GET', url: `/v1/search?${query}`, headers: { host: a.host, ...(token && { authorization: `Bearer ${token}` }) } });
  expect(reply.statusCode, reply.body).toBe(200);
  return reply.json();
};
const logged = async (school: School = a) => (await admin.query('SELECT * FROM discovery.search_log WHERE tenant_id = $1 ORDER BY query', [school.id])).rows;
const as = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'nka'), await createSchool(admin, 'nkb')];
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`,
    [a.id, { issuer: idp.issuer, web_client_id: 'web', code_claim: 'student_code' }]);
  delete process.env.OPENSEARCH_URL; // tìm trên PostgreSQL, để không phụ thuộc chỉ mục
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
// Chỉ xoá nhật ký của hai trường thử này: các tệp thử khác dùng chung CSDL và chạy song song.
beforeEach(() => admin.query('DELETE FROM discovery.search_log WHERE tenant_id = ANY($1)', [[a.id, b.id]]));
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Nhật ký tìm kiếm', () => {
  it('Ghi câu tìm, số kết quả, nhóm bạn đọc, giờ làm tròn; không ghi gì chỉ ra người tìm', async () => {
    const sub = randomUUID();
    const { rows: [person] } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'x') RETURNING id`, [a.id, sub]);
    for (const kind of ['undergraduate', 'lecturer']) {
      await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, $3, '[2020-01-01,2100-01-01)')`, [a.id, person.id, kind]);
    }
    await search('q=S%C3%A1ch');
    await search('q=khong-co-sach-nay', await idp.accessToken(sub, 'web'));
    const rows = await logged();
    expect(rows).toMatchObject([
      { query: 'khong co sach nay', results: 0, patron_group: 'lecturer' },
      { query: 'sách', results: 1, patron_group: null },
    ]);
    for (const row of rows) {
      expect(row.searched_at.getTime() % 3_600_000).toBe(0);
      expect(JSON.stringify(row)).not.toContain(person.id);
      expect(row.id[14]).toBe('4'); // mã ngẫu nhiên, không phải uuidv7 có thời điểm
    }
    expect(await logged(b)).toEqual([]);
  });

  it('Sang trang, lọc, đổi thứ tự, câu trống hay câu có email thì không ghi', async () => {
    for (const query of ['q=sach&page=2', 'q=sach&kind=book', 'q=sach&ready=1', 'q=sach&sort=newest', 'q=', 'q=an%40example.edu.vn']) await search(query);
    expect(await logged()).toEqual([]);
  });

  it('Ghi hỏng thì tìm kiếm vẫn trả lời', async () => {
    // Chỉ chặn trường này: các tệp thử khác chạy cùng lúc trên cùng CSDL vẫn đọc ghi được bảng.
    await admin.query(`ALTER TABLE discovery.search_log ADD CONSTRAINT loi_thu CHECK (tenant_id <> '${a.id}') NOT VALID`);
    try {
      expect((await search('q=sach')).total).toBe(1);
      expect(errors.mock.calls.flat().join()).toContain('Không ghi được nhật ký tìm kiếm');
    } finally {
      await admin.query('ALTER TABLE discovery.search_log DROP CONSTRAINT loi_thu');
    }
  });

  it('Sau 90 ngày chỉ còn số đếm theo tuần, câu hiếm gộp vào dòng trống; hai worker chạy cùng lúc không đếm hai lần', async () => {
    const add = (query: string, results: number, days: number, times: number) => admin.query(
      `INSERT INTO discovery.search_log (tenant_id, query, results, searched_at)
       SELECT $1, $2, $3, date_trunc('week', now(), 'Asia/Ho_Chi_Minh') - make_interval(days => $4) + interval '3 hours' FROM generate_series(1, $5)`,
      [a.id, query, results, days, times]);
    await add('mạng cảm biến', 0, 105, 4);
    await add('mạng cảm biến', 3, 105, 2);
    await add('tên một người', 0, 105, 1);
    await add('câu hiếm khác', 2, 105, 1);
    await add('còn mới', 1, 70, 5);
    const log = app.get(SearchLog, { strict: false });
    await Promise.all([as(a, () => log.rollUp()), as(a, () => log.rollUp())]);
    await as(b, () => log.rollUp());
    const { rows } = await admin.query('SELECT tenant_id, query, searches::int, misses::int, extract(isodow FROM week)::int AS day FROM discovery.search_weekly ORDER BY query');
    expect(rows).toEqual([
      { tenant_id: a.id, query: '', searches: 2, misses: 1, day: 1 },
      { tenant_id: a.id, query: 'mạng cảm biến', searches: 6, misses: 4, day: 1 },
    ]);
    expect((await logged()).map(({ query }) => query)).toEqual(Array(5).fill('còn mới'));
  });
});
