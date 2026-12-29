// Gọi chéo trường trên MỌI endpoint đang có (docs/dac-ta/van-hanh.md mục 5, ops/security/goi-cheo-truong.md).
// Không có danh sách endpoint viết tay: tuyến lấy từ Fastify (onRoute), quyền lấy từ @Access qua DiscoveryService.
// Endpoint mới tự được kiểm; vai trò mới tự được cấp; bảng mới có tenant_id tự vào phần so dữ liệu và dò id.
// Riêng phần "ca có thân yêu cầu hợp lệ" ở cuối là viết tay, để đi sâu hơn bước kiểm đầu vào ở các module chính.
import { randomBytes, randomUUID } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { ACCESS_RULE, type AccessRule } from '../src/auth/access.js';
import { RoleRegistry } from '../src/auth/public.js';
import { FeatureFlag } from '../src/modules/events/public/features.js';
import { SUGGESTED_RULES } from '../src/modules/circulation/rules.js';
import { ensurePages } from './pages.js';
import { createSchool, type School } from './schools.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
interface Route {
  readonly method: Method;
  readonly path: string;
  readonly rule: AccessRule;
  readonly name: string;
}
interface Tokens {
  /** Token của ứng dụng thủ thư. */
  readonly admin: string;
  /** Token của cổng bạn đọc. */
  readonly web: string;
  /** Token máy (client credentials) của một hệ thống đã khai ở trường, đủ mọi scope. */
  readonly machine: string;
}
interface Reply {
  readonly status: number;
  readonly body: string;
}

const GATEWAY_KEY = randomBytes(24).toString('hex');
/** Cùng một người (cùng `sub`) có đủ mọi vai trò ở cả ba trường, để chỉ issuer và client_id chặn được token lạc trường. */
const SUB = randomUUID();

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp; // máy chủ định danh của A, trường `twin` dùng chung (như một WSO2 cho nhiều trường)
let idpB: TestIdp;
let a: School;
let b: School;
let twin: School;
let tokens: Map<School, Tokens>;
const fastifyRoutes: string[] = [];
let routes: Route[] = [];

const one = async (text: string, values: unknown[] = []): Promise<string> => (await admin.query(text, values)).rows[0].id as string;

async function setUpSchool(school: School, provider: TestIdp): Promise<Tokens> {
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
    school.id,
    { issuer: provider.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' },
  ]);
  const person = await one(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, 'CB-MOI-VAI', $2, 'Đủ mọi vai trò') RETURNING id`, [school.id, SUB]);
  // Bật hết cờ tính năng: endpoint đang tắt trả lời giống nhau cho mọi người, nên phần từ chối bên dưới sẽ đạt rỗng.
  const features = app.get(DiscoveryService, { strict: false }).getProviders().flatMap(({ instance }) => (instance instanceof FeatureFlag ? [instance.key] : []));
  expect(features.length).toBeGreaterThan(0);
  await admin.query('INSERT INTO platform.feature (tenant_id, key, enabled) SELECT $1, key, true FROM unnest($2::text[]) AS key', [school.id, features]);
  for (const { role } of app.get(RoleRegistry).list()) {
    await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, person, role]);
  }
  // Scope lấy từ chính luật @Access của các endpoint, nên scope mới tự được cấp.
  const scopes = [...new Set(routes.flatMap(({ rule }) => (isMachine(rule) ? [rule.machine] : [])))];
  const client = `may-${school.slug}`;
  // Trạm tự mượn chỉ phục vụ khi đã gắn với một cơ sở.
  await admin.query(`INSERT INTO iam.machine_client (tenant_id, client_id, name, scopes, library_id)
                     SELECT $1, $2, $2, $3, id FROM iam.library WHERE tenant_id = $1 ORDER BY code LIMIT 1`, [school.id, client, scopes]);
  return {
    admin: await provider.accessToken(SUB, `admin-${school.slug}`),
    web: await provider.accessToken(SUB, `web-${school.slug}`),
    machine: await provider.accessToken(client, client, { aut: 'APPLICATION', scope: scopes.join(' ') }),
  };
}

async function send(school: School, method: Method, url: string, token?: string, payload?: object): Promise<Reply> {
  const reply = await app.inject({
    method, url,
    headers: { host: school.host, ...(token && { authorization: `Bearer ${token}` }) },
    ...(payload && { payload }),
  });
  // traceId khác nhau theo từng yêu cầu nên không đưa vào phép so sánh "giống hệt".
  return { status: reply.statusCode, body: reply.body.replace(/,"traceId":"[0-9a-f]{32}"/, '') };
}

/** Mọi endpoint mà controller nào đó khai, kèm luật @Access của nó. */
function discover(): Route[] {
  const scanner = new MetadataScanner();
  return app.get(DiscoveryService, { strict: false }).getControllers().flatMap(({ instance, metatype }) => {
    if (!instance || !metatype) return [];
    const prototype = Object.getPrototypeOf(instance);
    const bases = [Reflect.getMetadata('path', metatype) ?? ''].flat() as string[];
    return scanner.getAllMethodNames(prototype).flatMap((name) => {
      const handler = prototype[name];
      const verb = Reflect.getMetadata('method', handler) as RequestMethod | undefined;
      if (verb === undefined) return [];
      const rule = (Reflect.getMetadata(ACCESS_RULE, handler) ?? Reflect.getMetadata(ACCESS_RULE, metatype)) as AccessRule;
      return bases.flatMap((base) => ([Reflect.getMetadata('path', handler) ?? ''].flat() as string[]).map((path) => ({
        method: RequestMethod[verb] as Method,
        path: `/${[base, path].join('/')}`.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1'),
        rule,
        name: `${metatype.name}.${name}`,
      })));
    });
  });
}

const open = (rule: AccessRule) => rule === 'public' || rule === 'anyone';
const isStaff = (rule: AccessRule): rule is Extract<AccessRule, { roles: unknown }> => typeof rule === 'object' && 'roles' in rule;
const isMachine = (rule: AccessRule): rule is Extract<AccessRule, { machine: unknown }> => typeof rule === 'object' && 'machine' in rule;
/** Endpoint mà người đăng nhập (thủ thư hay bạn đọc) có thể được nhận. */
const forPeople = (rule: AccessRule) => rule !== 'public' && rule !== 'gateway' && !isMachine(rule);
const label = ({ method, path }: Route) => `${method} ${path}`;
const fill = (path: string, value: (param: string) => string) => path.replace(/:(\w+)/g, (_, param: string) => value(param));
/** Mã không có thật, cùng dạng với loại tham số. */
const unknown = (param: string) => (param === 'n' ? '1' : param === 'code' ? 'KHONG-CO' : param === 'prefix' ? '20.500.0' : param === 'suffix' ? '999999' : randomUUID());
const bodyFor = (method: Method, token: string): object | undefined => (method === 'GET' || method === 'DELETE' ? undefined : { idToken: token });

/** Dấu vân tay mọi dòng của một trường, ở mọi bảng có tenant_id. */
async function snapshot(school: School): Promise<Record<string, string>> {
  const { rows } = await admin.query<{ name: string }>(`
    SELECT format('%I.%I', c.table_schema, c.table_name) AS name FROM information_schema.columns c
      JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
       -- Phân vùng nhật ký được việc nền tạo và xoá theo tháng, nên không ổn định giữa hai lần chụp; bảng cha đã gồm dữ liệu của chúng.
       AND NOT (SELECT relispartition FROM pg_class WHERE oid = format('%I.%I', c.table_schema, c.table_name)::regclass) ORDER BY 1`);
  const result: Record<string, string> = {};
  for (const { name } of rows) {
    const found = await admin.query(`SELECT count(*)::text || ':' || md5(coalesce(string_agg(t::text, ',' ORDER BY t::text), '')) AS print FROM ${name} t WHERE tenant_id = $1`, [school.id]);
    result[name] = found.rows[0].print;
  }
  return result;
}

/** Mã uuid thật của một trường, gom từ mọi bảng có cột id: mỗi bảng tối đa 3 mã. */
async function realIds(school: School): Promise<Map<string, string[]>> {
  const { rows } = await admin.query<{ name: string }>(`
    SELECT format('%I.%I', c.table_schema, c.table_name) AS name FROM information_schema.columns c
      JOIN information_schema.columns k ON (k.table_schema, k.table_name, k.column_name) = (c.table_schema, c.table_name, 'tenant_id')
      JOIN information_schema.tables t ON (t.table_schema, t.table_name) = (c.table_schema, c.table_name)
     WHERE c.column_name = 'id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE' ORDER BY 1`);
  const result = new Map<string, string[]>();
  for (const { name } of rows) {
    const ids = (await admin.query(`SELECT id::text FROM ${name} WHERE tenant_id = $1 ORDER BY 1 LIMIT 3`, [school.id])).rows.map((row) => row.id as string);
    if (ids.length) result.set(name, ids);
  }
  return result;
}

/** Dữ liệu thật của trường A, phần lớn tạo qua chính API để đúng như lúc chạy. */
async function seed() {
  const t = a.id;
  const staff = tokens.get(a)!.admin;
  const asStaff = async (method: Method, url: string, payload: object) => {
    const reply = await send(a, method, url, staff, payload);
    expect(reply.status, `dựng dữ liệu: ${method} ${url} ${reply.body}`).toBeLessThan(300);
    return reply.body ? JSON.parse(reply.body) : null;
  };
  const library = await one(`SELECT id FROM iam.library WHERE tenant_id = $1`, [t]);
  await admin.query(`UPDATE tenancy.tenant SET handle_prefix = '20.500.11111' WHERE id = $1`, [t]);
  await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'handle', '20.500.11111/1')`, [t, a.instanceId]);
  await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'media', true, now())`, [`media.${a.host}`, t]); // để mở được phiên đọc
  await admin.query(`INSERT INTO iam.org_unit (tenant_id, code, name) VALUES ($1, 'KHOA-A', '{"vi":"Khoa của A"}')`, [t]);

  const readerSub = randomUUID();
  const person = (code: string, sub: string | null = null) =>
    one(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $3, $2) RETURNING id`, [t, code, sub]);
  const reader = await person('BD-A', readerSub);
  const second = await person('BD-A2');
  const third = await person('BD-A3');
  const fourth = await person('BD-A4');
  const unlinked = 'CHUA-NOI';
  await person(unlinked);
  await person('DA-NOI', randomUUID());
  const borrower = await one(`SELECT id FROM iam.person WHERE tenant_id = $1 AND external_id = 'SV1'`, [t]);
  for (const who of [reader, second, third, fourth, borrower]) {
    await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, 'undergraduate', daterange('2020-01-01', NULL))`, [t, who]);
  }

  const instance = (title: string) => one(
    `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, 'book', $2, 'public', now()) RETURNING id`, [t, title]);
  const lent = await instance('Sách đang mượn của A');
  const item = await one(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode) VALUES ($1, $2, $3, 'A-MUON') RETURNING id`, [t, lent, library]);

  await asStaff('PUT', '/v1/circulation/rules', { rules: SUGGESTED_RULES.map((rule) => ({ ...rule, libraryId: null })) });
  await asStaff('POST', '/v1/circulation/checkouts', { personId: reader, barcode: 'A-MUON' });
  await asStaff('POST', '/v1/circulation/checkouts', { personId: borrower, barcode: 'BC1' }); // hết bản trên kệ thì mới đặt trước được
  await asStaff('POST', '/v1/circulation/holds', { personId: reader, instanceId: a.instanceId, libraryId: library });
  await asStaff('POST', '/v1/circulation/holds', { personId: second, instanceId: a.instanceId, libraryId: library });
  const hold = (who: string) => one(`SELECT id FROM circulation.hold WHERE tenant_id = $1 AND person_id = $2`, [t, who]);
  const loan = await one(`SELECT id FROM circulation.loan WHERE tenant_id = $1 AND person_id = $2`, [t, reader]);
  await admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, loan_id, kind, amount) VALUES ($1, $2, $3, 'fine', 5000)`, [t, reader, loan]);

  const collection = (code: string) => one(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, $2, '{"vi":"Bộ của A"}') RETURNING id`, [t, code]);
  const shelf = await collection('bo-a');
  const empty = await collection('bo-rong');

  const object = await one(`INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, 'Toàn văn') RETURNING id`, [t, a.instanceId]);
  await admin.query(`INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, page_count, scan_status)
                     VALUES ($1, $2, 1, 'reading', $3, 'application/pdf', 1000, decode(repeat('00', 32), 'hex'), 4, 'clean')`, [t, object, `${a.slug}/x.pdf`]);
  await ensurePages(admin, object);
  const licence = await one(`INSERT INTO access.licence (tenant_id, name, basis, valid) VALUES ($1, 'Của A', 'open_licence', daterange('2020-01-01', NULL)) RETURNING id`, [t]);
  await admin.query(`INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level) VALUES ($1, $2, $3, 'authenticated')`, [t, object, licence]);

  const course = await one(`INSERT INTO course.course (tenant_id, code, title) VALUES ($1, 'HP-A', '{"vi":"Học phần của A"}') RETURNING id`, [t]);
  const reading = await one(`INSERT INTO course.reading_item (tenant_id, course_id, requirement, citation, citation_key)
    VALUES ($1, $2, 'required', '{"title":"Chưa có trong kho","authors":[],"year":2020,"publisher":null,"isbn":[]}', 'khoa-a') RETURNING id`, [t, course]);

  const issue = (code: string, kind: string) => one(
    `INSERT INTO iam.account_mismatch (tenant_id, idp_subject, code, kind) VALUES ($1, $2, $3, $4) RETURNING id`, [t, randomUUID(), code, kind]);
  const notFound = await issue('GO-SAI', 'not_found');
  const conflict = await issue('DA-NOI', 'conflict');

  const target = await one(`INSERT INTO repository.submission_target (tenant_id, collection_id, degree, label) VALUES ($1, $2, 'master', '{"vi":"Luận văn"}') RETURNING id`, [t, shelf]);
  await admin.query(`INSERT INTO repository.submission (tenant_id, submitter_id, collection_id, target_id, metadata) VALUES ($1, $2, $3, $4, '{}')`, [t, reader, shelf, target]);
  await admin.query(`INSERT INTO catalog.marc_import (tenant_id, file_name, created_by) VALUES ($1, 'a.mrc', $2)`, [t, reader]);
  await admin.query(`INSERT INTO repository.upload (tenant_id, instance_id, is_new, label, file_name, byte_size, part_size, created_by)
                     VALUES ($1, $2, true, 'x', 'x.pdf', 10, 10, $3)`, [t, a.instanceId, reader]);

  return {
    library, reader, third, fourth, unlinked, lent, item, loan, hold: await hold(reader), deskHold: await hold(second), shelf, empty, object, course, reading,
    notFound, conflict, readerToken: await idp.accessToken(readerSub, `web-${a.slug}`),
  };
}

let data: Awaited<ReturnType<typeof seed>>;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  [idp, idpB] = await Promise.all([TestIdp.start({}), TestIdp.start({})]);
  [a, b, twin] = [await createSchool(admin, 'xa'), await createSchool(admin, 'xb'), await createSchool(admin, 'xc')];
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: GATEWAY_KEY });
  process.env.OPENSEARCH_URL = ''; // tìm kiếm chạy trên PostgreSQL, nơi RLS giữ ranh giới
  app = await createApp();
  // Nest đăng ký tuyến lúc init(), nên móc vào trước đó thì thấy mọi tuyến, kể cả tuyến không đi qua controller.
  (app.getHttpAdapter().getInstance() as unknown as FastifyInstance).addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) if (method !== 'HEAD' && method !== 'OPTIONS') fastifyRoutes.push(`${method} ${route.url.replace(/(.)\/$/, '$1')}`);
  });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  routes = discover();
  tokens = new Map([[a, await setUpSchool(a, idp)], [b, await setUpSchool(b, idpB)], [twin, await setUpSchool(twin, idp)]]);
  data = await seed();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), idpB?.stop(), admin?.end()]);
});

/** Gọi từng endpoint thoả điều kiện, trả về những lượt có mã trả lời không như mong đợi. */
async function offenders(
  pick: (rule: AccessRule) => boolean,
  call: (route: Route, url: string) => Promise<Reply>,
  bad: (status: number) => boolean,
): Promise<string[]> {
  const chosen = routes.filter(({ rule }) => pick(rule));
  expect(chosen.length).toBeGreaterThan(0);
  const found: string[] = [];
  for (const route of chosen) {
    const { status, body } = await call(route, fill(route.path, unknown));
    if (bad(status)) found.push(`${label(route)} (${route.name}) → ${status} ${body.slice(0, 120)}`);
  }
  return found;
}
const notRefused = (status: number) => status !== 401 && status !== 403;
const refused = (status: number) => !notRefused(status);

describe('Liệt kê endpoint', () => {
  it('Đủ mọi tuyến Fastify đang phục vụ, tuyến nào cũng có @Access', () => {
    // Sàn để bài thử không "đạt rỗng" nếu cách liệt kê hỏng.
    expect(routes.length).toBeGreaterThan(100);
    expect(routes.filter(({ rule }) => !open(rule)).length).toBeGreaterThan(80);
    expect(routes.filter(({ path }) => path.includes(':')).length).toBeGreaterThan(40);
    expect([...fastifyRoutes].sort()).toEqual(routes.map(label).sort());
    expect(routes.filter(({ rule }) => rule === undefined).map(label)).toEqual([]);
  });
});

describe('Token dùng được ở đúng trường của nó (để phần từ chối bên dưới có nghĩa)', () => {
  for (const name of ['a', 'b', 'twin'] as const) {
    it(`Trường ${name}: mọi endpoint cần đăng nhập đều nhận token đủ vai trò`, async () => {
      const school = { a, b, twin }[name];
      const { admin: token } = tokens.get(school)!;
      expect(await offenders(forPeople, (route, url) => send(school, route.method, url, token, bodyFor(route.method, token)), refused)).toEqual([]);
    }, 60_000);
  }

  it('Token cổng bạn đọc dùng được cho endpoint của bạn đọc, không mở được phần quản trị', async () => {
    const { web } = tokens.get(a)!;
    const call = (route: Route, url: string) => send(a, route.method, url, web, bodyFor(route.method, web));
    expect(await offenders((rule) => rule === 'member' || rule === 'signed_in' || rule === 'anyone', call, refused)).toEqual([]);
    expect(await offenders(isStaff, call, (status) => status !== 403)).toEqual([]);
  }, 60_000);

  it('Token máy dùng được cho endpoint của máy; người không gọi được endpoint của máy, máy không gọi được phần của người', async () => {
    const { machine, admin: staff, web } = tokens.get(a)!;
    const as = (token: string) => (route: Route, url: string) => send(a, route.method, url, token, bodyFor(route.method, token));
    expect(await offenders(isMachine, as(machine), refused)).toEqual([]);
    expect(await offenders(isMachine, as(staff), notRefused)).toEqual([]);
    expect(await offenders(isMachine, as(web), notRefused)).toEqual([]);
    expect(await offenders((rule) => rule !== 'public' && !isMachine(rule), as(machine), notRefused)).toEqual([]);
  }, 60_000);

  it('Endpoint của media-gateway nhận khoá gateway', async () => {
    expect(await offenders((rule) => rule === 'gateway', (route, url) => send(a, route.method, url, GATEWAY_KEY, bodyFor(route.method, 'x')), refused)).toEqual([]);
  });
});

describe('Từ chối', () => {
  it('Không token: mọi endpoint không công khai trả 401 hoặc 403, không đổi dữ liệu', async () => {
    const before = await snapshot(a);
    expect(await offenders((rule) => !open(rule), (route, url) => send(a, route.method, url, undefined, bodyFor(route.method, 'x')), notRefused)).toEqual([]);
    expect(await snapshot(a)).toEqual(before);
  }, 60_000);

  // Trường B có máy chủ định danh riêng (chặn ở chữ ký, issuer); trường twin dùng chung với A (chỉ còn client_id chặn).
  for (const name of ['b', 'twin'] as const) {
    for (const kind of ['admin', 'web', 'machine'] as const) {
      it(`Token ${kind} của trường A trên tên miền trường ${name}: 401 hoặc 403, kể cả endpoint 'anyone'`, async () => {
        const school = { b, twin }[name];
        const token = tokens.get(a)![kind];
        const [before, own] = [await snapshot(a), await snapshot(school)];
        expect(await offenders((rule) => rule !== 'public', (route, url) => send(school, route.method, url, token, bodyFor(route.method, token)), notRefused)).toEqual([]);
        expect(await snapshot(a)).toEqual(before);
        expect(await snapshot(school)).toEqual(own);
      }, 60_000);
    }
  }
});

describe('Mã thật của trường A đưa vào đường dẫn, gọi trên tên miền trường B', () => {
  it('Trả lời y hệt một mã không tồn tại, và dữ liệu trường A không đổi', async () => {
    const found = await realIds(a);
    // Phải có mã thật của các module chính, không thì phần dò bên dưới rỗng.
    expect([...found.keys()]).toEqual(expect.arrayContaining([
      'iam.person', 'iam.role_grant', 'iam.account_mismatch', 'catalog.instance', 'catalog.item', 'catalog.collection', 'catalog.marc_import',
      'repository.digital_object', 'repository.upload', 'repository.submission', 'circulation.loan', 'circulation.hold', 'course.course', 'course.reading_item',
    ]));
    const ids = [...new Set([...found.values()].flat())];
    const special: Record<string, string[]> = { code: ['KHOA-A', 'BD-A'], prefix: ['20.500.11111'], suffix: ['1'], n: ['1'] };
    const mine = tokens.get(b)!;
    const actors = [undefined, mine.admin, mine.web, mine.machine];
    const stable = (reply: Reply, values: string[]) => ({
      status: reply.status,
      body: values.reduce((text, value) => (value.length > 1 ? text.replaceAll(value, '·') : text), reply.body)
        .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})/g, '·'),
    });
    const before = await snapshot(a);
    const leaks: string[] = [];
    let calls = 0;
    for (const route of routes.filter(({ path }) => path.includes(':'))) {
      const params = [...route.path.matchAll(/:(\w+)/g)].map((match) => match[1]!);
      const pools = params.map((param) => special[param] ?? ids);
      for (const token of actors) {
        const missing = params.map(unknown);
        const request = (values: string[]) => {
          let index = 0;
          return send(b, route.method, fill(route.path, () => values[index++]!), token, bodyFor(route.method, token ?? 'x'));
        };
        const baseline = stable(await request(missing), missing);
        // Nhiều tham số thì ghép theo vị trí, không lấy tích: đủ cho "tài liệu/phần" và "tiền tố/số".
        for (let i = 0; i < Math.max(...pools.map((pool) => pool.length)); i++) {
          const values = pools.map((pool) => pool[i % pool.length]!);
          const reply = stable(await request(values), values);
          calls++;
          if (reply.status !== baseline.status || reply.body !== baseline.body) {
            leaks.push(`${label(route)} [${token === mine.admin ? 'thủ thư B' : token === mine.web ? 'bạn đọc B' : token ? 'máy B' : 'khách'}] ${values.join('/')}: ${reply.status} ${reply.body.slice(0, 160)} ≠ ${baseline.status} ${baseline.body.slice(0, 160)}`);
          }
        }
      }
    }
    expect(leaks.slice(0, 20)).toEqual([]);
    expect(calls).toBeGreaterThan(1_000);
    expect(await snapshot(a)).toEqual(before);
  }, 180_000);
});

// Phần dò ở trên gửi thân yêu cầu rỗng nên nhiều endpoint ghi dừng ở bước kiểm đầu vào. Ở đây thân yêu cầu hợp lệ:
// trường B bị từ chối trước, rồi đúng lời gọi đó ở trường A thành công (chứng minh mã và thân yêu cầu là thật).
// Chỉ gồm chỗ các bài khác (circulation, cataloging, upload, submission, course-reserves, account-issues) chưa phủ.
describe('Ca có thân yêu cầu hợp lệ ở các module chính', () => {
  interface Case {
    readonly name: string;
    readonly method: Method;
    /** Lời gọi của trường B, chứa mã của trường A. */
    readonly attack: () => [url: string, body?: object];
    readonly status: number;
    /** Khi trả 200: phải rỗng đúng như thế này. */
    readonly empty?: object;
    /** Lời gọi đối chứng ở trường A; bỏ trống là cùng đường dẫn và thân yêu cầu. */
    readonly control?: () => [url: string, body?: object];
    /** Đối chứng bằng bạn đọc của trường A, không phải thủ thư. */
    readonly asReader?: boolean;
    /** Cả hai phía đều gọi bằng token máy của trường mình. */
    readonly asMachine?: boolean;
  }
  let ownLibrary: string;
  let ownPerson: string;
  let ownReading: string;
  beforeAll(async () => {
    ownLibrary = await one(`SELECT id FROM iam.library WHERE tenant_id = $1`, [b.id]);
    ownPerson = await one(`SELECT id FROM iam.person WHERE tenant_id = $1 AND external_id = 'SV1'`, [b.id]);
    const course = await one(`INSERT INTO course.course (tenant_id, code, title) VALUES ($1, 'HP-B', '{"vi":"x"}') RETURNING id`, [b.id]);
    ownReading = await one(`INSERT INTO course.reading_item (tenant_id, course_id, requirement, citation, citation_key)
      VALUES ($1, $2, 'required', '{"title":"x","authors":[],"year":null,"publisher":null,"isbn":[]}', 'b') RETURNING id`, [b.id, course]);
  });

  const item = (libraryId: string) => ({ libraryId, shelf: 'K1', callNumber: null, loanType: 'standard', condition: 'normal' });
  const cases: Case[] = [
    { name: 'Hỏi không nợ cho bạn đọc của trường A', method: 'GET', status: 404, asMachine: true, attack: () => ['/v1/patrons/BD-A/clearance'] },
    { name: 'Sửa bản in', method: 'PUT', status: 404,
      attack: () => [`/v1/cataloging/items/${data.item}`, { ...item(ownLibrary), barcode: 'A-MUON', version: 1 }],
      control: () => [`/v1/cataloging/items/${data.item}`, { ...item(data.library), barcode: 'A-MUON', version: 1 }] },
    { name: 'Thêm bản in vào biểu ghi', method: 'POST', status: 404,
      attack: () => [`/v1/cataloging/records/${data.lent}/items`, { ...item(ownLibrary), barcodes: ['CHIEM-1'] }],
      control: () => [`/v1/cataloging/records/${data.lent}/items`, { ...item(data.library), barcodes: ['THEM-1'] }] },
    { name: 'Xem khoa và bộ sưu tập của biểu ghi', method: 'GET', status: 404, attack: () => [`/v1/cataloging/records/${data.lent}/placement`] },
    { name: 'Gán khoa của trường A vào biểu ghi của mình', method: 'PUT', status: 422,
      attack: () => [`/v1/cataloging/records/${b.instanceId}/placement`, { orgUnit: 'KHOA-A', collections: [] }],
      control: () => [`/v1/cataloging/records/${a.instanceId}/placement`, { orgUnit: 'KHOA-A', collections: [data.shelf] }] },
    { name: 'Sửa bộ sưu tập', method: 'PUT', status: 404, attack: () => [`/v1/cataloging/collections/${data.shelf}`, { name: { vi: 'Đổi tên' }, parentId: null }] },
    { name: 'Tạo bộ con dưới bộ của trường A', method: 'POST', status: 422,
      attack: () => ['/v1/cataloging/collections', { name: { vi: 'Con' }, code: 'con', parentId: data.shelf }] },
    { name: 'Xoá bộ sưu tập', method: 'DELETE', status: 404, attack: () => [`/v1/cataloging/collections/${data.empty}`] },
    { name: 'Hỏi cơ sở đặt trước', method: 'GET', status: 404, attack: () => [`/v1/instances/${a.instanceId}/hold-options`] },
    { name: 'Liên kết cố định', method: 'GET', status: 404, attack: () => ['/v1/handles/20.500.11111/1'] },
    { name: 'Thử quy định mượn cho bạn đọc của trường A', method: 'GET', status: 404,
      attack: () => [`/v1/circulation/rules/try?personId=${data.reader}&barcode=BC1`], // BC1: trường nào cũng có một bản
      control: () => [`/v1/circulation/rules/try?personId=${data.reader}&barcode=A-MUON`] },
    { name: 'Đặt trước hộ bạn đọc của trường A', method: 'POST', status: 404,
      attack: () => ['/v1/circulation/holds', { personId: data.third, instanceId: a.instanceId, libraryId: ownLibrary }],
      control: () => ['/v1/circulation/holds', { personId: data.third, instanceId: a.instanceId, libraryId: data.library }] },
    { name: 'Đặt trước sách của trường A cho bạn đọc của mình', method: 'POST', status: 404,
      attack: () => ['/v1/circulation/holds', { personId: ownPerson, instanceId: a.instanceId, libraryId: ownLibrary }],
      control: () => ['/v1/circulation/holds', { personId: data.fourth, instanceId: a.instanceId, libraryId: data.library }] },
    { name: 'Miễn phí', method: 'POST', status: 404, attack: () => [`/v1/circulation/patrons/${data.reader}/waivers`, { amount: 5000, note: 'thử' }] }, // đối chứng xoá hết nợ, ca gia hạn bên dưới cần vậy
    { name: 'Bạn đọc tự gia hạn lượt mượn', method: 'POST', status: 404, asReader: true, attack: () => [`/v1/me/loans/${data.loan}/renew`, {}] },
    { name: 'Bạn đọc tự huỷ đặt trước', method: 'POST', status: 404, asReader: true, attack: () => [`/v1/me/holds/${data.hold}/cancel`, {}] },
    { name: 'Quầy huỷ đặt trước', method: 'POST', status: 404, attack: () => [`/v1/circulation/holds/${data.deskHold}/cancel`, {}] },
    { name: 'Lưu trang đang đọc', method: 'POST', status: 404, asReader: true, attack: () => [`/v1/reading-positions/${data.object}`, { page: 3 }] },
    { name: 'Xem tài liệu số', method: 'GET', status: 404, asReader: true, attack: () => [`/v1/digital-objects/${data.object}`] },
    { name: 'Mở phiên đọc', method: 'POST', status: 404, asReader: true, attack: () => ['/v1/read-sessions', { objectId: data.object }] },
    // Không trả 404 cho học phần không có, nhưng cũng không đọc hay đổi gì của trường A.
    { name: 'Dò lại học liệu của học phần', method: 'POST', status: 200, empty: { checked: 0, found: 0, suggested: 0, missing: 0 },
      attack: () => [`/v1/course-reserves/courses/${data.course}/rematch`, {}] },
    { name: 'Gắn biểu ghi của trường A vào học phần của mình', method: 'PUT', status: 422,
      attack: () => [`/v1/course-reserves/items/${ownReading}/match`, { instanceId: a.instanceId }],
      control: () => [`/v1/course-reserves/items/${data.reading}/match`, { instanceId: a.instanceId }] },
    { name: 'Nối tài khoản chưa khớp', method: 'POST', status: 404,
      attack: () => [`/v1/account-issues/${data.notFound}/link`, { code: 'SV1' }],
      control: () => [`/v1/account-issues/${data.notFound}/link`, { code: data.unlinked }] },
    { name: 'Chuyển hồ sơ sang tài khoản mới', method: 'POST', status: 404, attack: () => [`/v1/account-issues/${data.conflict}/relink`, { confirmed: true }] },
    { name: 'Cấp vai trò gắn cơ sở của trường A', method: 'POST', status: 422,
      attack: () => ['/v1/tenant-admin/roles', { code: 'SV1', role: 'cataloger', libraryId: data.library }],
      control: () => ['/v1/tenant-admin/roles', { code: 'BD-A2', role: 'cataloger', libraryId: data.library }] },
  ];

  it('Trường B bị từ chối, dữ liệu trường A không đổi; cùng lời gọi ở trường A thì được', async () => {
    const before = await snapshot(a);
    const mine = tokens.get(b)!;
    for (const { name, method, attack, status, empty, asMachine } of cases) {
      const [url, body] = attack();
      const reply = await send(b, method, url, asMachine ? mine.machine : mine.admin, body);
      expect(reply.status, `trường B: ${name} ${reply.body}`).toBe(status);
      if (empty) expect(JSON.parse(reply.body), name).toEqual(empty);
    }
    expect(await snapshot(a)).toEqual(before);
    for (const { name, method, attack, control, asReader, asMachine } of cases) {
      const [url, body] = (control ?? attack)();
      const reply = await send(a, method, url, asReader ? data.readerToken : tokens.get(a)![asMachine ? 'machine' : 'admin'], body);
      expect(reply.status, `đối chứng ở trường A: ${name} ${reply.body}`).toBeLessThan(300);
    }
  }, 60_000);

  it('Đọc trang đang dở và danh sách bản đọc: trường B nhận rỗng, trường A thấy dữ liệu', async () => {
    const own = tokens.get(b)!.admin;
    const position = `/v1/reading-positions/${data.object}`; // ca "Lưu trang đang đọc" ở trên đã lưu trang 3
    expect(JSON.parse((await send(b, 'GET', position, own)).body)).toEqual({ page: null });
    expect(JSON.parse((await send(a, 'GET', position, data.readerToken)).body)).toEqual({ page: 3 });
    const readings = `/v1/instances/${a.instanceId}/readings`;
    expect(JSON.parse((await send(b, 'GET', readings, own)).body)).toEqual([]);
    expect(JSON.parse((await send(a, 'GET', readings, data.readerToken)).body)).toHaveLength(1);
  });
});
