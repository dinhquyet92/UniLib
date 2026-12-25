import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { toIso2709 } from '../src/modules/catalog/marc/iso2709.js';
import { toMarcXml } from '../src/modules/catalog/marc/marcxml.js';
import { fromText, toText } from '../src/modules/catalog/marc/record.js';
import { isPublicAddress, safeGet } from '../src/outbound/safe-get.js';
import { createSchool, type School } from './schools.js';

type Method = 'GET' | 'POST' | 'PUT';
interface User {
  readonly school: School;
  readonly token: string;
  readonly personId: string;
}

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let lan: User; // biên mục toàn trường A
let minh: User; // biên mục toàn trường A
let branch: User; // chỉ biên mục ở cơ sở 2 của trường A
let other: User; // biên mục trường B
let main: string;
let second: string;

const base = {
  kind: 'book', title: 'Nhan đề', subtitle: null, language: 'vi', publisher: null, publishedYear: 2020,
  abstract: { vi: null, en: null }, contributors: [], subjects: [], isbn: [], issn: [], doi: [],
};
const unique = () => randomUUID().replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]!).replaceAll('-', ' ');

async function makeUser(school: School, client: string, grants: { role: string; library?: string }[]): Promise<User> {
  const sub = randomUUID();
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, $3) RETURNING id`,
    [school.id, sub, `Người ${sub.slice(0, 4)}`],
  );
  for (const { role, library } of grants) {
    await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [
      school.id, rows[0].id, role, library ?? null,
    ]);
  }
  return { school, token: await idp.accessToken(sub, client), personId: rows[0].id };
}

async function call(user: User, method: Method, path: string, body?: object) {
  const reply = await app.inject({
    method,
    url: `/v1/cataloging/${path}`,
    headers: {
      host: user.school.host,
      authorization: `Bearer ${user.token}`,
      ...(Buffer.isBuffer(body) && { 'content-type': 'application/octet-stream' }),
    },
    ...(body && { payload: body }),
  });
  const json = /json/.test(String(reply.headers['content-type'])) ? reply.json() : null;
  return { status: reply.statusCode, body: json, text: reply.body, raw: reply.rawPayload };
}
const create = async (user: User, form: object = {}) => {
  const reply = await call(user, 'POST', 'records', { form: { ...base, title: unique(), ...form } });
  expect(reply.status, reply.text).toBe(201);
  return reply.body;
};
const publicGet = (school: School, id: string) => app.inject({ url: `/v1/instances/${id}`, headers: { host: school.host } });

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  a = await createSchool(admin, 'bma');
  b = await createSchool(admin, 'bmb');
  idp = await TestIdp.start({});
  for (const [school, prefix] of [[a, 'a'], [b, 'b']] as const) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id,
      { issuer: idp.issuer, web_client_id: `${prefix}-web`, admin_client_id: `${prefix}-admin`, code_claim: 'student_code' },
    ]);
  }
  main = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).rows[0].id;
  second = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`, [a.id])).rows[0].id;
  lan = await makeUser(a, 'a-admin', [{ role: 'cataloger' }]);
  minh = await makeUser(a, 'a-admin', [{ role: 'cataloger' }]);
  branch = await makeUser(a, 'a-admin', [{ role: 'cataloger', library: second }]);
  other = await makeUser(b, 'b-admin', [{ role: 'cataloger' }]);
  process.env.DATABASE_URL = inject('appUrl');
  process.env.DATABASE_POOL_MAX = '6';
  process.env.ALLOW_HTTP = '1';
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Ai được vào', () => {
  it('Mọi địa chỉ biên mục: chưa đăng nhập, sai vai trò, sai ứng dụng đều bị chặn', async () => {
    const reader = await makeUser(a, 'a-admin', []);
    const desk = await makeUser(a, 'a-admin', [{ role: 'circulation_desk' }]);
    const fromWeb = { ...lan, token: await idp.accessToken((await admin.query('SELECT idp_subject FROM iam.person WHERE id = $1', [lan.personId])).rows[0].idp_subject, 'a-web') };
    const id = randomUUID();
    const routes: [Method, string][] = [
      ['GET', 'records'], ['POST', 'records'], ['GET', `records/${id}`], ['PUT', `records/${id}`], ['PUT', `records/${id}/visibility`],
      ['GET', `records/${id}/history`], ['GET', `records/${id}/marc`], ['PUT', `records/${id}/marc`], ['GET', `records/${id}/export`],
      ['GET', 'export'], ['POST', `records/${id}/items`], ['PUT', `items/${id}`], ['GET', 'libraries'], ['GET', 'subjects'],
      ['GET', 'sources'], ['GET', 'sources/search'], ['GET', 'imports'], ['POST', 'imports/preview'], ['POST', 'imports'], ['POST', `imports/${id}/undo`],
    ];
    for (const [method, path] of routes) {
      for (const user of [reader, desk, fromWeb]) expect((await call(user, method, path)).status, `${method} ${path}`).toBe(403);
      expect((await call({ ...lan, token: 'a.b.c' }, method, path)).status).toBe(401);
      expect((await call({ ...other, school: a }, method, path)).status, `token trường B: ${path}`).toBe(401);
    }
  });

  it('Vai trò quản trị không tự mở được dữ liệu nghiệp vụ, chỉ vai trò đúng việc mới được', async () => {
    const record = await create(lan);
    for (const role of ['admin', 'tenant_admin', 'platform_admin', 'support']) {
      const user = await makeUser(a, 'a-admin', [{ role }]);
      for (const path of ['records', `records/${record.id}`, `records/${record.id}/history`]) {
        expect((await call(user, 'GET', path)).status, `${role} ${path}`).toBe(403);
      }
    }
    const helper = await makeUser(a, 'a-admin', [{ role: 'cataloger' }]);
    expect((await call(helper, 'GET', 'records')).status).toBe(200);
    await admin.query(`UPDATE iam.role_grant SET expires_at = now() - interval '1 second' WHERE person_id = $1`, [helper.personId]);
    expect((await call(helper, 'GET', 'records')).status).toBe(403); // hết hạn là mất quyền ngay
  });

  it('Trường B không đọc, sửa, công bố hay thêm bản in được vào biểu ghi của trường A', async () => {
    const record = await create(lan, { isbn: ['9780306406157'] });
    const body = { form: { ...base, title: 'Chiếm' }, version: 1 };
    const attempts: [Method, string, object?][] = [
      ['GET', `records/${record.id}`], ['PUT', `records/${record.id}`, body], ['GET', `records/${record.id}/marc`],
      ['GET', `records/${record.id}/history`], ['GET', `records/${record.id}/export?format=marcxml`],
      ['PUT', `records/${record.id}/visibility`, { visibility: 'public', version: 1 }],
      ['PUT', `records/${record.id}/marc`, { text: '=LDR  00000nam\\a2200000\\i\\4500\n=245  10$aX', version: 1 }],
    ];
    for (const [method, path, payload] of attempts) expect((await call(other, method, path, payload)).status, path).toBe(404);
    // Cơ sở của trường A không dùng được ở trường B, và ngược lại không lộ là "đã trùng".
    const own = await create(other, { isbn: ['9780306406157'] });
    expect((await call(other, 'POST', `records/${own.id}/items`, { libraryId: main, barcodes: ['X1'] })).status).toBe(422);
    expect((await call(other, 'GET', `records?q=${encodeURIComponent(record.form.title)}`)).body.records).toEqual([]);
    expect((await call(lan, 'GET', `records/${record.id}`)).body.form.title).toBe(record.form.title);
  });

  it('Biên mục viên của một cơ sở chỉ đụng được bản in của cơ sở mình', async () => {
    const record = await create(lan);
    const add = (user: User, libraryId: string, code: string) => call(user, 'POST', `records/${record.id}/items`, { libraryId, barcodes: [code] });
    expect((await add(branch, main, 'PV-1')).status).toBe(403);
    expect((await add(branch, second, 'PV-2')).status).toBe(201);
    const items = (await add(lan, main, 'PV-3')).body;
    const [inMain, inSecond] = [items.find((i: { barcode: string }) => i.barcode === 'PV-3'), items.find((i: { barcode: string }) => i.barcode === 'PV-2')];
    const save = (item: object & { id: string }, change: object) => call(branch, 'PUT', `items/${item.id}`, { ...item, ...change });
    expect((await save(inMain, { shelf: 'A1' })).status).toBe(403);
    expect((await save(inSecond, { libraryId: main })).status).toBe(403); // cũng không đẩy bản sang cơ sở khác
    expect((await save(inSecond, { shelf: 'A1' })).status).toBe(200);
    expect((await call(branch, 'GET', 'libraries')).body.map(({ code, editable }: { code: string; editable: boolean }) => [code, editable]))
      .toEqual([['CS2', true], ['MAIN', false]]);
    // Gỡ tài liệu làm mất nó ở cả cơ sở chính.
    await call(lan, 'PUT', `records/${record.id}/visibility`, { visibility: 'public', version: 1 });
    expect((await call(branch, 'PUT', `records/${record.id}/visibility`, { visibility: 'withdrawn', version: 2 })).status).toBe(403);
  });
});

describe('Biểu ghi', () => {
  it('Học liệu điện tử: nhập bằng biểu mẫu, sửa qua MARC vẫn đúng loại, công bố thì bạn đọc thấy', async () => {
    const record = await create(lan, { kind: 'learning_object' });
    const { text } = (await call(lan, 'GET', `records/${record.id}/marc`)).body;
    expect(text).toMatch(/^=LDR {2}.{6}mm/);
    const saved = await call(lan, 'PUT', `records/${record.id}/marc`, { text: `${text.trimEnd()}\n=500  \\\\$aGhi chú`, version: 1 });
    expect(saved.body, saved.text).toMatchObject({ version: 2, form: { kind: 'learning_object' } });
    await call(lan, 'PUT', `records/${record.id}/visibility`, { visibility: 'public', version: 2 });
    expect((await publicGet(a, record.id)).json().kind).toBe('learning_object');
  });

  it('Nhập, công bố, gỡ: bạn đọc chỉ thấy khi đang công bố; có hàng đợi chỉ mục', async () => {
    const record = await create(lan, {
      title: '  Mạng   cảm biến ', contributors: [{ name: 'Trần Thị B', role: 'author' }, { name: 'Lê C', role: 'advisor' }],
      kind: 'thesis', subjects: ['Mạng', 'Mạng', 'Nông nghiệp'], isbn: ['0-201-63361-2'], abstract: { vi: 'Tóm tắt', en: '' },
    });
    expect(record).toMatchObject({ visibility: 'staff', version: 1, form: { title: 'Mạng cảm biến', isbn: ['9780201633610'], subjects: ['Mạng', 'Nông nghiệp'] } });
    expect((await publicGet(a, record.id)).statusCode).toBe(404);
    const move = (visibility: string, version: number) => call(lan, 'PUT', `records/${record.id}/visibility`, { visibility, version });
    expect((await move('withdrawn', 1)).status).toBe(422); // nháp thì không có gì để gỡ
    const published = (await move('public', 1)).body;
    expect(published).toMatchObject({ visibility: 'public', version: 2 });
    expect((await publicGet(a, record.id)).json()).toMatchObject({
      title: 'Mạng cảm biến', subjects: ['Mạng', 'Nông nghiệp'],
      contributors: [{ name: 'Trần Thị B', role: 'author' }, { name: 'Lê C', role: 'advisor' }],
    });
    const { rows } = await admin.query('SELECT 1 FROM discovery.index_queue WHERE instance_id = $1', [record.id]);
    expect(rows).toHaveLength(1);
    expect((await move('staff', 2)).status).toBe(422); // đã công bố thì không quay về nháp
    expect((await move('withdrawn', 2)).status).toBe(200);
    expect((await publicGet(a, record.id)).statusCode).toBe(404);
    expect((await move('public', 3)).body.firstPublicAt).toBe(published.firstPublicAt);
    // Sự kiện ra ngoài chỉ mang mã; sửa biểu ghi nháp không phát gì, sửa khi đang công khai thì phát 'updated'.
    const events = async () => (await admin.query(
      `SELECT split_part(type, '.', 5) AS what, data FROM platform.outbox WHERE subject = $1 ORDER BY id`, [`instances/${record.id}`])).rows;
    expect((await events()).map(({ what }) => what)).toEqual(['published', 'withdrawn', 'published']);
    const edited = await call(lan, 'PUT', `records/${record.id}`, { form: { ...record.form, title: 'Mạng cảm biến không dây' }, version: 4 });
    expect(edited.status).toBe(200);
    expect((await events()).at(-1)).toEqual({ what: 'updated', data: { instanceId: record.id } });
  });

  it('Nhập sai thì chỉ đúng mục sai', async () => {
    const reply = await call(lan, 'POST', 'records', {
      form: { ...base, title: ' ', kind: 'xyz', language: 'tiếng Việt', publishedYear: 20, isbn: ['9780306406158'], issn: ['0378-5954'], doi: ['abc'], contributors: [{ name: 'A', role: 'vua' }] },
    });
    expect(reply.status).toBe(422);
    expect(Object.keys(reply.body.fields).sort()).toEqual(['contributors', 'doi', 'isbn', 'issn', 'kind', 'language', 'publishedYear', 'title']);
    for (const form of [null, 5, 'x', [], { title: { a: 1 } }, { ...base, title: 'a\u0000b' }, { ...base, contributors: [null, 3] }, { ...base, subjects: Array(500).fill('x') }]) {
      const { status } = await call(lan, 'POST', 'records', { form });
      expect([201, 422], JSON.stringify(form)?.slice(0, 60)).toContain(status);
    }
  });

  it('Hai người cùng sửa: người sau bị báo, không ghi đè; nhật ký ghi ai đổi gì', async () => {
    const record = await create(lan);
    const save = (user: User, form: object, version: number) => call(user, 'PUT', `records/${record.id}`, { form: { ...record.form, ...form }, version });
    expect((await save(minh, { publisher: 'Nxb Trẻ' }, 1)).body.version).toBe(2);
    const late = await save(lan, { publishedYear: 1999 }, 1);
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ code: 'conflict', current: { version: 2, form: { publisher: 'Nxb Trẻ', publishedYear: 2020 } } });
    expect((await call(lan, 'GET', `records/${record.id}`)).body.form.publishedYear).toBe(2020);
    expect((await save(lan, {}, NaN)).status).toBe(422); // thiếu số phiên bản thì không được bỏ qua kiểm tra

    const log = (await call(lan, 'GET', `records/${record.id}/history`)).body;
    expect(log.map(({ action }: { action: string }) => action)).toEqual(['catalog.instance.update', 'catalog.instance.create']);
    expect(log[0].detail).toEqual({ changes: { publisher: { from: null, to: 'Nxb Trẻ' } } });
    const { rows } = await admin.query('SELECT full_name FROM iam.person WHERE id = $1', [minh.personId]);
    expect(log[0].by).toBe(rows[0].full_name);
  });

  it('20 lượt lưu cùng lúc trên cùng phiên bản: đúng một lượt thắng', async () => {
    const record = await create(lan);
    const replies = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      call(i % 2 ? lan : minh, 'PUT', `records/${record.id}`, { form: { ...record.form, publisher: `Nxb ${i}` }, version: 1 })));
    expect(replies.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(replies.filter(({ status }) => status === 409)).toHaveLength(19);
    expect((await call(lan, 'GET', `records/${record.id}`)).body.version).toBe(2);
  });

  it('Trùng ISBN hoặc gần trùng nhan đề thì hỏi trước; vẫn lưu được nếu thủ thư chọn', async () => {
    const title = `Nhập môn ${unique()}`;
    const first = await create(lan, { title, isbn: ['9786040000002'] });
    const tryCreate = (form: object, acceptDuplicates = false) => call(lan, 'POST', 'records', { form: { ...base, ...form }, acceptDuplicates });
    const byIsbn = await tryCreate({ title: 'Hoàn toàn khác', isbn: ['978-604-0-00000-2'] });
    expect(byIsbn.body).toMatchObject({ code: 'duplicate', duplicates: [{ id: first.id, reason: 'isbn' }] });
    const typo = await tryCreate({ title: title.toUpperCase().slice(0, -1) });
    expect(typo.body).toMatchObject({ code: 'duplicate', duplicates: [{ id: first.id, reason: 'title' }] });
    const head = await tryCreate({ title: `Giáo trình ${title.replace('Nhập', 'Nhâpj')}` }); // sai ngay ở đầu
    expect(head.body).toMatchObject({ code: 'duplicate', duplicates: [{ id: first.id }] });
    expect((await tryCreate({ title: `${title} tập 2` })).status).toBe(201);
    expect((await tryCreate({ title }, true)).status).toBe(201);
    // Sửa một biểu ghi thì không tự báo trùng với chính nó.
    expect((await call(lan, 'PUT', `records/${first.id}`, { form: { ...first.form, isbn: [], title: `${title}x` }, version: 1, acceptDuplicates: false })).body.duplicates?.map((d: { id: string }) => d.id) ?? []).not.toContain(first.id);
  });

  it('Mười người cùng nhập một ISBN: chỉ một biểu ghi được tạo khi chưa ai chấp nhận trùng', async () => {
    const replies = await Promise.all(Array.from({ length: 10 }, () =>
      call(lan, 'POST', 'records', { form: { ...base, title: unique(), isbn: ['9780804429573'] } })));
    expect(replies.filter(({ status }) => status === 201)).toHaveLength(1);
  });

  it('Sửa bằng biểu mẫu không xoá handle và liên kết tác giả đã kiểm soát', async () => {
    const record = await create(lan, { contributors: [{ name: 'Lê D', role: 'author' }] });
    const { rows } = await admin.query(`INSERT INTO catalog.authority (tenant_id, kind, label) VALUES ($1, 'person', 'Lê D') RETURNING id`, [a.id]);
    await admin.query('UPDATE catalog.contribution SET authority_id = $1 WHERE instance_id = $2', [rows[0].id, record.id]);
    await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'handle', $3)`, [a.id, record.id, `20.500/${record.id}`]);
    const contributors = [{ name: 'Mới', role: 'author' }, { name: 'Lê D', role: 'editor' }];
    expect((await call(lan, 'PUT', `records/${record.id}`, { form: { ...record.form, contributors, doi: ['10.1234/x'] }, version: 1 })).status).toBe(200);
    const kept = await admin.query(`SELECT (SELECT authority_id FROM catalog.contribution WHERE instance_id = $1 AND display_name = 'Lê D') AS authority,
      ARRAY(SELECT scheme FROM catalog.identifier WHERE instance_id = $1 ORDER BY 1) AS schemes`, [record.id]);
    expect(kept.rows[0]).toEqual({ authority: rows[0].id, schemes: ['doi', 'handle'] });
  });

  it('Danh sách: tìm không dấu, theo tác giả, ISBN có gạch, mã vạch; lọc trạng thái', async () => {
    const word = unique().split(' ')[0]!;
    const record = await create(lan, { title: `Giáo trình Đại số ${word}`, contributors: [{ name: `Vũ ${word}q`, role: 'author' }], isbn: ['9780131103627'] });
    await call(lan, 'POST', `records/${record.id}/items`, { libraryId: main, barcodes: [`TK-${word}`] });
    const ids = async (query: string) => (await call(lan, 'GET', `records?${query}`)).body.records.map(({ id }: { id: string }) => id);
    for (const q of [`giao trinh dai so ${word}`, `vu ${word}q`, '978-0-13-110362-7', '0131103628', `TK-${word}`]) {
      expect(await ids(`q=${encodeURIComponent(q)}`), q).toEqual([record.id]);
    }
    expect(await ids(`q=${word}&status=staff`)).toEqual([record.id]);
    expect(await ids(`q=${word}&status=public`)).toEqual([]);
    expect(await ids(`q=${encodeURIComponent('%')}`)).toEqual([]);
    expect((await call(lan, 'GET', 'records?status=abc')).status).toBe(400);
    expect((await call(lan, 'GET', `subjects?q=${encodeURIComponent('nong')}`)).body).toEqual(['Nông nghiệp']);
  });
});

describe('Bản in', () => {
  it('Thêm nhiều bản một lần; trùng một mã vạch thì không thêm bản nào', async () => {
    const record = await create(lan);
    const add = (barcodes: unknown, more = {}) => call(lan, 'POST', `records/${record.id}/items`, { libraryId: main, shelf: 'K1', callNumber: 'QA 300', barcodes, ...more });
    expect((await add(Array.from({ length: 50 }, (_, i) => `NB-${i}`))).body).toHaveLength(50);
    const logged = (await call(lan, 'GET', `records/${record.id}/history`)).body[0];
    expect(logged).toMatchObject({ action: 'catalog.item.add', detail: { shelf: 'K1' } });
    expect(logged.detail.barcodes).toHaveLength(50);
    expect((await call(lan, 'GET', 'records?q=nb-49')).body.records.map(({ id }: { id: string }) => id)).toEqual([record.id]); // gõ chữ thường vẫn ra
    const taken = await add(['NB-100', 'NB-7', 'NB-101']);
    expect(taken).toMatchObject({ status: 409, body: { fields: { barcodes: expect.stringContaining('NB-7.') } } });
    expect((await call(lan, 'GET', `records/${record.id}`)).body.items).toHaveLength(50);
    for (const bad of [[], ['a b'], ['x', 'x'], 'x', [null], Array.from({ length: 201 }, (_, i) => `Q${i}`)]) expect((await add(bad)).status).toBe(422);
    expect((await add(['Z1'], { condition: 'tốt' })).status).toBe(422);
  });

  it('Sửa bản in: hai người cùng sửa thì báo; đang có người mượn thì không thanh lý', async () => {
    const record = await create(lan);
    const [item] = (await call(lan, 'POST', `records/${record.id}/items`, { libraryId: main, barcodes: ['SB-1'] })).body;
    const save = (user: User, change: object) => call(user, 'PUT', `items/${item.id}`, { ...item, ...change });
    expect((await save(lan, { shelf: 'K2' })).body[0]).toMatchObject({ shelf: 'K2', version: 2 });
    expect((await save(minh, { condition: 'lost' })).status).toBe(409);
    expect((await save(minh, { version: 2, barcode: 'NB-1' })).body.fields.barcode).toMatch(/đã dùng/);
    await admin.query(
      `INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, due_at, rule_snapshot) VALUES ($1, $2, $3, $4, now() + interval '1 day', '{}')`,
      [a.id, item.id, lan.personId, main],
    );
    expect((await save(minh, { version: 2, condition: 'withdrawn' })).body.fields.condition).toMatch(/đang có người mượn/);
    expect((await save(minh, { version: 2, condition: 'repair', shelf: 'K2' })).body[0]).toMatchObject({ condition: 'repair', away: 'on_loan' });
    const log = (await call(lan, 'GET', `records/${record.id}/history`)).body;
    expect(log[0]).toMatchObject({ action: 'catalog.item.update', detail: { barcode: 'SB-1', changes: { condition: { from: 'normal', to: 'repair' } } } });
  });
});

const marcOf = (title: string, isbn?: string) =>
  fromText(`=LDR  00000nam\\a2200000\\i\\4500\n=008  240131s2023\\\\\\\\vm\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\vie\\d${isbn ? `\n=020  \\\\$a${isbn} :$c50000 đ` : ''}\n=100  1\\$aHồ, E,$d1980-\n=245  10$a${title} /$cHồ E.\n=650  \\4$aThử nhập\n=852  \\\\$aKho$hQA1\n=9ZZ  12$xtrường lạ $xlặp`);

describe('MARC', () => {
  it('Nhập có xem trước, báo lỗi từng biểu ghi; xuất ra đủ mọi trường; gửi lại không sinh bản trùng', async () => {
    const existing = await create(lan, { isbn: ['9780262033848'] });
    const [one, two, dup] = [marcOf(unique()), marcOf(unique()), marcOf(unique(), '9780262033848')];
    const broken = toIso2709(one);
    broken.write('?????', 12);
    const file = Buffer.concat([toIso2709(one), broken, toIso2709(two), toIso2709(dup), toIso2709(fromText('=LDR  00000nam\\a2200000\\i\\4500\n=100  1\\$aX'))]);
    const preview = (await call(lan, 'POST', 'imports/preview', file)).body;
    expect(preview.entries.map(({ status }: { status: string }) => status)).toEqual(['new', 'error', 'new', 'duplicate', 'error']);
    expect(preview.entries[3].duplicateOf.id).toBe(existing.id);
    expect(preview.entries[4].errors[0]).toMatch(/245/);

    const run = (numbers: string, data: Buffer = file, digest = preview.digest) => call(lan, 'POST', `imports?digest=${digest}&name=thu.mrc&numbers=${numbers}`, data);
    expect((await run('1,2')).status).toBe(422); // số 2 hỏng
    expect((await run('1', toIso2709(two))).status).toBe(422); // không phải tệp đã xem
    expect((await run('1,3,4')).body).toMatchObject({ created: 3, skipped: 0 });
    expect((await run('1,3,4')).body).toMatchObject({ created: 0, skipped: 3 });
    // Cùng nội dung nhưng ở dạng XML cũng nhận ra.
    const again = (await call(lan, 'POST', 'imports/preview', Buffer.from(toMarcXml([one])))).body;
    expect(again.entries[0].status).toBe('imported');

    const { rows } = await admin.query('SELECT id, marc, visibility FROM catalog.instance WHERE tenant_id = $1 AND title = $2', [a.id, one.fields.find(({ tag }) => tag === '245')! && toText(one).match(/\$a([^$]*) \/\$c/)![1]]);
    expect(rows[0].visibility).toBe('staff');
    expect(rows[0].marc.fields).toEqual(one.fields);
    const iso = await call(lan, 'GET', `records/${rows[0].id}/export?format=iso2709`);
    expect(iso.raw.equals(toIso2709(one))).toBe(true);

    // Sửa bằng biểu mẫu: cột marc vẫn là bản gốc, bản xuất ra có phần sửa và đủ các trường khác.
    const record = (await call(lan, 'GET', `records/${rows[0].id}`)).body;
    await call(lan, 'PUT', `records/${record.id}`, { form: { ...record.form, publisher: 'Nxb Mới' }, version: 1 });
    const stored = await admin.query('SELECT marc FROM catalog.instance WHERE id = $1', [record.id]);
    expect(stored.rows[0].marc.fields).toEqual(one.fields);
    const { text } = (await call(lan, 'GET', `records/${record.id}/marc`)).body;
    const [before, after] = [toText({ ...one, leader: rows[0].marc.leader }).split('\n'), text.split('\n')];
    expect(after.filter((line: string) => !before.includes(line))).toEqual(['=264  \\1$bNxb Mới,']);
    expect(before.filter((line) => !after.includes(line))).toEqual([]);
  });

  it('Sửa MARC: cập nhật cả biểu mẫu, chống ghi đè, báo dòng sai', async () => {
    const record = await create(lan, { kind: 'textbook' });
    const { text, version } = (await call(lan, 'GET', `records/${record.id}/marc`)).body;
    const save = (next: string, at = version) => call(lan, 'PUT', `records/${record.id}/marc`, { text: next, version: at });
    expect((await save(`${text}\nhỏng`)).body.fields.marc).toMatch(/Dòng/);
    expect((await save('=LDR  00000nam\\a2200000\\i\\4500')).body.fields.marc).toMatch(/245/);
    const saved = await save(`${text}\n=650  \\4$aĐề mục từ MARC\n=999  \\\\$zriêng`);
    expect(saved.body).toMatchObject({ version: 2, hasMarc: true, form: { kind: 'textbook', subjects: ['Đề mục từ MARC'] } });
    expect((await save(text)).status).toBe(409);
    expect((await call(lan, 'GET', `records/${record.id}/history`)).body[0].detail.added).toContain('=999  \\\\$zriêng');
  });

  it('Hoàn tác lần nhập: xoá bản chưa ai đụng tới, giữ bản đã sửa hoặc đã có bản in', async () => {
    const records = [marcOf(unique()), marcOf(unique()), marcOf(unique())];
    const file = Buffer.concat(records.map((record) => toIso2709(record)));
    const { digest } = (await call(lan, 'POST', 'imports/preview', file)).body;
    const { importId } = (await call(lan, 'POST', `imports?digest=${digest}&name=x&numbers=1,2,3`, file)).body;
    const { rows } = await admin.query('SELECT id FROM catalog.instance WHERE import_id = $1 ORDER BY id', [importId]);
    await call(lan, 'POST', `records/${rows[0].id}/items`, { libraryId: main, barcodes: ['HT-1'] });
    expect((await call(other, 'POST', `imports/${importId}/undo`)).status).toBe(404);
    expect((await call(lan, 'GET', 'imports')).body[0]).toMatchObject({ id: importId, records: 3, untouched: 2 });
    expect((await call(lan, 'POST', `imports/${importId}/undo`)).body).toEqual({ removed: 2, kept: 1 });
    expect((await call(lan, 'POST', 'imports/preview', file)).body.entries.map(({ status }: { status: string }) => status)).toEqual(['imported', 'new', 'new']);
  });

  it('Tệp rác, tệp trống, xuất cả danh sách', async () => {
    for (const junk of [Buffer.from('xin chào'), Buffer.from('<html>'), Buffer.from('<a/>'), Buffer.from([0xff, 0xfe, 0x1d])]) {
      const reply = await call(lan, 'POST', 'imports/preview', junk);
      expect(reply.status === 422 || reply.body.entries.every(({ status }: { status: string }) => status === 'error')).toBe(true);
    }
    expect((await call(lan, 'POST', 'imports/preview', { a: 1 })).status).toBe(422);
    const word = unique().split(' ')[0]!;
    await create(lan, { title: `Một & ${word}` });
    await create(lan, { title: `Hai <hai> ${word} khác hẳn`, contributors: [{ name: 'A & B', role: 'author' }] });
    const xml = await call(lan, 'GET', `export?format=marcxml&q=${word}`);
    expect(xml.text.match(/<record>/g)).toHaveLength(2);
    expect(xml.text).toContain('Hai &lt;hai&gt;');
    expect((await call(lan, 'GET', 'export?format=pdf')).status).toBe(400);
  });
});

describe('Lấy biểu ghi theo ISBN qua SRU', () => {
  let server: Server;
  let origin: string;
  let asked: URL[];
  let answer: (url: URL) => { status?: number; body?: string; location?: string } | null;
  const wrap = (records: string) => `<?xml version="1.0"?><zs:searchRetrieveResponse xmlns:zs="http://www.loc.gov/zing/srw/"><zs:records><zs:record><zs:recordData>${records}</zs:recordData></zs:record></zs:records></zs:searchRetrieveResponse>`;
  const inner = (record: ReturnType<typeof marcOf>) => /<record>.*<\/record>/s.exec(toMarcXml([record]))![0].replace('<record>', '<record xmlns="http://www.loc.gov/MARC21/slim">');
  const configure = (servers: object[]) =>
    admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'sru', $2)
                 ON CONFLICT (tenant_id, kind) DO UPDATE SET config = EXCLUDED.config`, [a.id, { servers }]);
  const search = async (user = lan, isbn = '9780262033848') => (await call(user, 'GET', `sources/search?isbn=${isbn}`)).body;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const url = new URL(request.url!, origin);
      asked.push(url);
      const reply = answer(url);
      if (reply) response.writeHead(reply.status ?? 200, { ...(reply.location && { location: reply.location }) }).end(reply.body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.closeAllConnections() ?? server.close());

  it('Lấy về, lưu kèm bản gốc; bỏ biểu ghi không mang ISBN đã hỏi', async () => {
    asked = [];
    const record = marcOf(unique(), '0-262-03384-4');
    answer = () => ({ body: wrap(inner(record) + inner(marcOf('Cuốn khác', '9780306406157'))) });
    await configure([{ name: 'Thư viện mẫu', url: `${origin}/sru?db=x`, isbn_index: 'dc.isbn', allow_private: true }]);
    const [found] = await search();
    expect(found).toMatchObject({ source: 'Thư viện mẫu', error: null, records: [{ form: { isbn: ['9780262033848'], publishedYear: 2023 } }] });
    expect(asked[0]!.searchParams.get('query')).toBe('dc.isbn=9780262033848 or dc.isbn=0262033844');
    expect(asked[0]!.searchParams.get('db')).toBe('x');
    const [{ form, marcText }] = found.records;
    const saved = await call(lan, 'POST', 'records', { form: { ...form, publisher: 'Thủ thư thêm' }, marcText, acceptDuplicates: true });
    expect(saved.body).toMatchObject({ hasMarc: true, visibility: 'staff', form: { publisher: 'Thủ thư thêm' } });
    const { rows } = await admin.query('SELECT marc FROM catalog.instance WHERE id = $1', [saved.body.id]);
    expect(rows[0].marc).toEqual(record);
    expect((await call(other, 'GET', 'sources')).body).toEqual([]); // cấu hình riêng từng trường
    expect((await call(lan, 'GET', 'sources/search?isbn=123')).status).toBe(422);
  });

  it('Máy chủ hỏng, chuyển hướng, trả lời quá lớn, báo lỗi SRU: nói rõ, không kéo sập máy chủ khác', async () => {
    asked = [];
    const good = marcOf(unique(), '9780262033848');
    const diagnostic = '<r xmlns:d="http://www.loc.gov/zing/srw/diagnostic/"><d:diagnostic><d:message>Unsupported index</d:message></d:diagnostic></r>';
    answer = ({ pathname }) => ({
      '/tot': { body: wrap(inner(good)) }, '/500': { status: 500 }, '/chuyen': { status: 302, location: `${origin}/dich` },
      '/lon': { body: 'x'.repeat(3_000_000) }, '/loi': { body: diagnostic },
    })[pathname] ?? { body: 'rác' };
    await configure(['tot', '500', 'chuyen', 'lon', 'loi'].map((path) => ({ name: path, url: `${origin}/${path}`, allow_private: true })));
    const results = await search();
    expect(results.map(({ records }: { records: object[] }) => records.length)).toEqual([1, 0, 0, 0, 0]);
    expect(results.slice(1).every(({ error }: { error: string | null }) => error)).toBe(true);
    expect(results[4].error).toMatch(/Unsupported index/);
    expect(asked.map(({ pathname }) => pathname)).not.toContain('/dich');
  });

  it('Chống SSRF: địa chỉ nội bộ bị chặn, kể cả tên miền trỏ về máy trong, trừ khi khai rõ', async () => {
    asked = [];
    answer = () => ({ body: wrap('') });
    const { port } = server.address() as AddressInfo;
    await configure([origin, `http://localhost:${port}`, `http://[::ffff:127.0.0.1]:${port}`, `http://2130706433:${port}`, 'file:///etc/passwd'].map((url, i) => ({ name: `s${i}`, url })));
    for (const { error } of await search()) expect(error).toBeTruthy();
    expect(asked).toEqual([]);
    const options = { allowPrivate: false, allowHttp: false, timeoutMs: 500, maxBytes: 100 };
    await expect(safeGet(new URL('http://example.com/'), options)).rejects.toThrow('https');
    for (const address of ['10.1.2.3', '169.254.169.254', '172.31.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::', 'x']) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) expect(isPublicAddress(address), address).toBe(true);
  });

  it('Máy chủ im lặng thì bỏ cuộc đúng hạn', async () => {
    asked = [];
    answer = () => null;
    const options = { allowPrivate: true, allowHttp: true, timeoutMs: 300, maxBytes: 100 };
    await expect(safeGet(new URL(origin), options)).rejects.toThrow('không trả lời kịp');
  });
});
