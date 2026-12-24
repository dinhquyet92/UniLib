import { randomUUID } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createPool } from '../src/database/pool.js';
import { apaName, apaNames, apaText, bibEscape, cite, type CitationSource } from '../src/modules/catalog/citation.js';
import { readCsv, writeCsv } from '../src/modules/catalog/sheet/csv.js';
import { readXlsx, writeXlsx } from '../src/modules/catalog/sheet/xlsx.js';
import { SheetError, writeZip } from '../src/modules/catalog/sheet/zip.js';
import { Indexer } from '../src/modules/discovery/public.js';
import { contrast } from '../src/modules/settings/brand-settings.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { TenantDirectory } from '../src/tenancy/tenant-directory.js';
import { TenantRunner } from '../src/tenancy/tenant-runner.js';
import { createSchool, type School } from './schools.js';

// Tiện ích tìm kiếm và nhập liệu: docs/13-tim-kiem-nhap-lieu.md

const OPENSEARCH = process.env.TEST_OPENSEARCH_URL ?? 'http://127.0.0.1:9200';

const source = (more: Partial<CitationSource> = {}): CitationSource => ({
  kind: 'book', title: 'Giáo trình cơ sở dữ liệu', subtitle: null, language: 'vi', publisher: 'NXB Giáo dục',
  publishedYear: 2024, contributors: [{ name: 'Nguyễn, Văn An', role: 'author' }], subjects: ['Cơ sở dữ liệu'],
  identifiers: [{ scheme: 'isbn', value: '9786040000001' }], abstract: null, school: 'Trường Đại học Mẫu',
  pageUrl: 'https://lib.mau.example/vi/tai-lieu/1', ...more,
});

describe('Trích dẫn', () => {
  it('Tên "Họ, Tên" thành chữ viết tắt; tên viết liền giữ nguyên', () => {
    expect(apaName('Nguyễn, Văn An')).toBe('Nguyễn, V. A.');
    expect(apaName('Lê, Thị-Thu Hà')).toBe('Lê, T.-T. H.');
    expect(apaName('Nguyễn Văn An')).toBe('Nguyễn Văn An');
    expect(apaNames(['Doe, John', 'Roe, Jane'])).toBe('Doe, J., & Roe, J.');
    expect(apaNames(['A, B', 'C, D', 'E, F'])).toBe('A, B., C, D., & E, F.');
    const many = Array.from({ length: 22 }, (_, i) => `Tác giả${i + 1}, X`);
    expect(apaNames(many)).toBe(`${many.slice(0, 19).map(apaName).join(', ')}, . . . Tác giả22, X.`);
  });

  it('APA 7 cho sách, luận văn, bài báo, không tác giả, không năm', () => {
    expect(apaText(cite(source()).apa)).toBe(
      'Nguyễn, V. A. (2024). Giáo trình cơ sở dữ liệu. NXB Giáo dục. https://lib.mau.example/vi/tai-lieu/1');
    expect(cite(source()).apa.filter(({ italic }) => italic).map(({ text }) => text)).toEqual(['Giáo trình cơ sở dữ liệu']);
    expect(apaText(cite(source({
      kind: 'thesis', publisher: null, title: 'Học máy trong dự báo lũ', subtitle: 'trường hợp sông Hồng',
      contributors: [{ name: 'Lê Văn Cường', role: 'author' }, { name: 'Phạm, Thị Dung', role: 'advisor' }],
      identifiers: [{ scheme: 'handle', value: '20.500.99999/7' }],
    })).apa)).toBe('Lê Văn Cường. (2024). Học máy trong dự báo lũ: trường hợp sông Hồng [Luận văn, Trường Đại học Mẫu]. https://hdl.handle.net/20.500.99999/7');
    expect(apaText(cite(source({
      kind: 'article', publisher: null, title: 'Mạng cảm biến không dây',
      contributors: [{ name: 'Doe, John', role: 'author' }, { name: 'Trần Thị B', role: 'author' }],
      identifiers: [{ scheme: 'doi', value: '10.1234/abc' }],
    })).apa)).toBe('Doe, J., & Trần Thị B. (2024). Mạng cảm biến không dây. https://doi.org/10.1234/abc');
    expect(apaText(cite(source({ contributors: [], publishedYear: null })).apa)).toBe(
      'Giáo trình cơ sở dữ liệu. (n.d.). NXB Giáo dục. https://lib.mau.example/vi/tai-lieu/1');
    expect(apaText(cite(source({ contributors: [{ name: 'Hoàng, Minh', role: 'editor' }] })).apa)).toMatch(/^Hoàng, M\. \(Ed\.\)\. \(2024\)\./);
  });

  it('BibTeX: đúng kiểu, tên viết liền bọc ngoặc, thoát ký tự đặc biệt', () => {
    const { bibtex } = cite(source({
      kind: 'thesis', publisher: null, title: 'R&D 100% {chất lượng} $_#',
      contributors: [{ name: 'Lê Văn Cường', role: 'author' }, { name: 'Doe, John', role: 'author' }],
    }));
    expect(bibtex).toMatch(/^@thesis\{le2024chat,\n/);
    expect(bibtex).toContain('  author = {{Lê Văn Cường} and Doe, John},\n');
    expect(bibtex).toContain('  title = {{R\\&D 100\\% \\{chất lượng\\} \\$\\_\\#}},\n');
    expect(bibtex).toContain('  type = {Luận văn},\n  school = {Trường Đại học Mẫu},\n');
    expect(bibtex.trimEnd().endsWith('}')).toBe(true);
    expect(bibEscape('a\\b~c^d')).toBe('a\\textbackslash{}b\\textasciitilde{}c\\textasciicircum{}d');
    expect(cite(source()).bibtex).toMatch(/^@book\{nguyen2024giao,/);
    expect(cite(source({ kind: 'map' })).bibtex).toMatch(/^@misc\{/);
  });

  it('RIS: mỗi dòng "XX  - …", xuống dòng CRLF, kết thúc ER', () => {
    const { ris } = cite(source({ abstract: { vi: 'Dòng một\ndòng hai' }, subjects: ['A', 'B'] }));
    const lines = ris.split('\r\n');
    expect(lines[0]).toBe('TY  - BOOK');
    expect(lines).toContain('AU  - Nguyễn, Văn An');
    expect(lines).toContain('PY  - 2024');
    expect(lines).toContain('SN  - 9786040000001');
    expect(lines).toContain('AB  - Dòng một dòng hai');
    expect(lines.filter((l) => l.startsWith('KW'))).toEqual(['KW  - A', 'KW  - B']);
    expect(lines.at(-2)).toBe('ER  - ');
    expect(lines.at(-1)).toBe('');
    expect(lines.slice(0, -1).every((l) => /^[A-Z][A-Z0-9]  - /.test(l))).toBe(true);
    expect(cite(source({ kind: 'thesis' })).ris.startsWith('TY  - THES\r\n')).toBe(true);
  });
});

describe('Đọc bảng tính', () => {
  it('CSV: tự nhận dấu ; , tab; ngoặc kép, xuống dòng trong ô, BOM', () => {
    expect(readCsv(Buffer.from('\ufeffnhan_de;nam\r\n"A; B";2024\r\nC;""\r\n'), 10)).toEqual([['nhan_de', 'nam'], ['A; B', '2024'], ['C', '']]);
    expect(readCsv(Buffer.from('a,b\n"x ""y""\nz",1'), 10)).toEqual([['a', 'b'], ['x "y"\nz', '1']]);
    expect(readCsv(Buffer.from('a\tb\n1\t2\n'), 10)).toEqual([['a', 'b'], ['1', '2']]);
    expect(() => readCsv(Buffer.from([0x6e, 0xe0, 0x0a]), 10)).toThrow(/UTF-8/);
    expect(() => readCsv(Buffer.from('a\n1\n2\n3\n'), 2)).toThrow(/2 dòng/);
    expect(readCsv(writeCsv([['x;y', 'z"'], ['1', '2']]), 10)).toEqual([['x;y', 'z"'], ['1', '2']]);
  });

  it('XLSX: chuỗi dùng chung, ô bỏ trống, số, chữ in sẵn; đúng trang đầu theo workbook', () => {
    const xml = (body: string) => Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
    const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    // Như Excel, LibreOffice lưu: nén deflate, trang đầu tên sheet2.xml, có chuỗi dùng chung và chữ phiên âm.
    const file = zipDeflated([
      { name: 'xl/workbook.xml', data: xml(`<workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Đầu" sheetId="2" r:id="rId7"/><sheet name="Sau" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
      { name: 'xl/_rels/workbook.xml.rels', data: xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="x"/><Relationship Id="rId7" Target="worksheets/sheet2.xml" Type="x"/></Relationships>') },
      { name: 'xl/sharedStrings.xml', data: xml(`<sst ${ns}><si><t>nhan_de</t></si><si><r><t>Giáo </t></r><r><t>trình</t></r><rPh><t>x</t></rPh></si><si><t>nam</t></si></sst>`) },
      { name: 'xl/worksheets/sheet1.xml', data: xml(`<worksheet ${ns}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>sai trang</t></is></c></row></sheetData></worksheet>`) },
      { name: 'xl/worksheets/sheet2.xml', data: xml(`<worksheet ${ns}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>2</v></c></row><row r="3"><c r="A3" t="s"><v>1</v></c><c r="C3"><v>2024.0</v></c><c r="D3" t="str"><f>A1</f><v>kết quả</v></c></row></sheetData></worksheet>`) },
    ]);
    expect(readXlsx(file, 10)).toEqual([['nhan_de', '', 'nam'], [], ['Giáo trình', '', '2024', 'kết quả']]);
    expect(readXlsx(writeXlsx([['a', 'Ư & <b>'], ['1']]), 10)).toEqual([['a', 'Ư & <b>'], ['1']]);
  });

  it('XLSX: từ chối DOCTYPE, tệp có mật khẩu, bom nén', () => {
    const doctype = writeZip([{ name: 'xl/workbook.xml', data: Buffer.from('<!DOCTYPE x [<!ENTITY a "b">]><workbook/>') }]);
    expect(() => readXlsx(doctype, 10)).toThrow(SheetError);
    const encrypted = writeZip([{ name: 'xl/workbook.xml', data: Buffer.from('<workbook/>') }]);
    encrypted.writeUInt16LE(1, encrypted.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 8);
    expect(() => readXlsx(encrypted, 10)).toThrow(/mật khẩu/);
    const bomb = zipDeflated([{ name: 'xl/workbook.xml', data: Buffer.alloc(60 * 1024 * 1024, 0x20) }]);
    expect(bomb.length).toBeLessThan(200_000);
    expect(() => readXlsx(bomb, 10)).toThrow(/quá lớn/);
  });
});

/** ZIP nén deflate, như tệp Excel thật. */
function zipDeflated(files: { name: string; data: Buffer }[]): Buffer {
  const stored = writeZip(files.map(({ name, data }) => ({ name, data: deflateRawSync(data) })));
  // Sửa lại kiểu nén và kích thước gốc ở cả phần đầu tệp lẫn mục lục.
  let at = 0;
  for (const { data } of files) {
    at = stored.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), at);
    stored.writeUInt16LE(8, at + 8);
    stored.writeUInt32LE(data.length, at + 22);
    at += 30;
  }
  at = 0;
  for (const { data } of files) {
    at = stored.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), at);
    stored.writeUInt16LE(8, at + 10);
    stored.writeUInt32LE(data.length, at + 24);
    at += 46;
  }
  return stored;
}

describe('Độ tương phản', () => {
  it('Giống công thức của CSDL', async () => {
    const pool = new pg.Pool({ connectionString: inject('adminUrl'), max: 1 });
    const { rows } = await pool.query(`SELECT platform.contrast('#6b1426', '#ffffff') AS a, platform.contrast('#e8c987', '#23181a') AS b, platform.contrast('#ffcc00', '#ffffff') AS c`);
    await pool.end();
    expect(contrast('#6b1426', '#ffffff')).toBeCloseTo(rows[0].a, 6);
    expect(contrast('#e8c987', '#23181a')).toBeCloseTo(rows[0].b, 6);
    expect(contrast('#ffcc00', '#ffffff')).toBeCloseTo(rows[0].c, 6);
  });
});

// ---------------------------------------------------------------- Qua API

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
interface User {
  readonly school: School;
  readonly token: string;
  readonly personId: string;
}

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let worker: Pool;
let runner: TenantRunner;
let indexer: Indexer;
let a: School;
let b: School;
let lib: User; // biên mục toàn trường A
let branch: User; // biên mục một cơ sở của trường A
let boss: User; // quản trị trường A
let bossB: User; // quản trị trường B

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

async function call(user: User, method: Method, path: string, body?: object | Buffer) {
  const reply = await app.inject({
    method,
    url: `/v1/${path}`,
    headers: {
      host: user.school.host,
      authorization: `Bearer ${user.token}`,
      ...(Buffer.isBuffer(body) && { 'content-type': 'application/octet-stream' }),
    },
    ...(body && method !== 'GET' && { payload: body }),
  });
  const json = /json/.test(String(reply.headers['content-type'])) ? reply.json() : null;
  return { status: reply.statusCode, body: json, text: reply.body, raw: reply.rawPayload, headers: reply.headers };
}
const open = async (school: School, path: string) => {
  const reply = await app.inject({ url: `/v1/${path}`, headers: { host: school.host } });
  return { status: reply.statusCode, body: /json/.test(String(reply.headers['content-type'])) ? reply.json() : null };
};
const opensearch = (method: string, path: string) => fetch(OPENSEARCH + path, { method });
async function sync(...schools: School[]) {
  for (const school of schools) {
    await runner.runFor(school.id, async () => {
      while ((await indexer.drain()) > 0);
    });
    await opensearch('POST', `/${school.slug}-instance/_refresh`);
  }
}
async function addPublic(school: School, title: string, more: { unit?: string; isbn?: string; authors?: string[]; year?: number } = {}) {
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, published_year, visibility, first_public_at, org_unit)
     VALUES ($1, 'book', $2, $3, 'public', now(), $4) RETURNING id`,
    [school.id, title, more.year ?? 2020, more.unit ?? null],
  );
  for (const [i, name] of (more.authors ?? []).entries()) {
    await admin.query('INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name) VALUES ($1, $2, $3, $4)', [school.id, rows[0].id, i, name]);
  }
  if (more.isbn) await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'isbn', $3)`, [school.id, rows[0].id, more.isbn]);
  return rows[0].id as string;
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  a = await createSchool(admin, 'tia');
  b = await createSchool(admin, 'tib');
  idp = await TestIdp.start({});
  for (const [school, prefix] of [[a, 'a'], [b, 'b']] as const) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id,
      { issuer: idp.issuer, web_client_id: `${prefix}-web`, admin_client_id: `${prefix}-admin`, code_claim: 'student_code' },
    ]);
  }
  const second = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`, [a.id])).rows[0].id;
  lib = await makeUser(a, 'a-admin', [{ role: 'cataloger' }]);
  branch = await makeUser(a, 'a-admin', [{ role: 'cataloger', library: second }]);
  boss = await makeUser(a, 'a-admin', [{ role: 'tenant_admin' }]);
  bossB = await makeUser(b, 'b-admin', [{ role: 'tenant_admin' }]);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4', ALLOW_HTTP: '1', OPENSEARCH_URL: OPENSEARCH });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  indexer = app.get(Indexer);
  worker = createPool({ url: inject('workerUrl'), max: 1 });
  runner = new TenantRunner(new TenantDirectory(worker), app.get(TenantContext));
}, 60_000);
afterAll(async () => {
  for (const { slug } of [a, b]) {
    const names = Object.keys(await (await opensearch('GET', `/${slug}-instance-v*/_alias`)).json());
    for (const name of names) await opensearch('DELETE', `/${name}`);
  }
  await app?.close();
  await worker?.end();
  await Promise.all([idp?.stop(), admin?.end()]);
  delete process.env.OPENSEARCH_URL;
});

describe('Ai được vào', () => {
  it('Cấu hình chỉ cho quản trị trường; quản trị không mở được biểu ghi; biên mục không đổi được nhận diện', async () => {
    const paths: [Method, string][] = [
      ['GET', 'settings/brand'], ['PUT', 'settings/brand/draft'], ['DELETE', 'settings/brand/draft'],
      ['POST', 'settings/brand/publish'], ['POST', 'settings/brand/restore'], ['GET', 'settings/org-units'],
      ['POST', 'settings/org-units'], ['PUT', 'settings/org-units/X'],
    ];
    for (const user of [lib, await makeUser(a, 'a-admin', [{ role: 'admin' }]), await makeUser(a, 'a-admin', [{ role: 'support' }])]) {
      for (const [method, path] of paths) expect((await call(user, method, path, {})).status, `${method} ${path}`).toBe(403);
    }
    // Đúng vai trò nhưng đăng nhập ở cổng bạn đọc: không được.
    const sub = (await admin.query('SELECT idp_subject FROM iam.person WHERE id = $1', [boss.personId])).rows[0].idp_subject;
    expect((await call({ ...boss, token: await idp.accessToken(sub, 'a-web') }, 'GET', 'settings/brand')).status).toBe(403);
    expect((await call({ ...bossB, school: a }, 'GET', 'settings/brand')).status).toBe(401);
    for (const path of ['cataloging/records', 'cataloging/collections', 'cataloging/sheet-imports/template?format=csv']) {
      expect((await call(boss, 'GET', path)).status, path).toBe(403);
    }
    expect((await call(boss, 'GET', 'settings/brand')).status).toBe(200);
  });
});

describe('Nhận diện', () => {
  const look = {
    schoolName: { vi: 'Trường Đại học Mẫu', en: 'Sample University' }, libraryName: { vi: 'Thư viện số' },
    primaryColor: '#1F4E79', accentColor: '#f2c14e', headingFont: 'sans', corner: 'soft',
    contact: { email: 'ThuVien@Mau.edu.vn', phone: '+84 24 1234 5678', website: 'https://mau.edu.vn' },
  };

  it('Lưu nháp, công bố, cổng thấy bản mới; dùng lại bản cũ; bỏ nháp', async () => {
    let view = (await call(boss, 'GET', 'settings/brand')).body;
    expect(view.published.version).toBe(1);
    expect(view.draft).toBeNull();
    const saved = await call(boss, 'PUT', 'settings/brand/draft', { basedOn: null, ...look });
    expect(saved.status, saved.text).toBe(200);
    view = saved.body;
    expect(view.draft).toMatchObject({ version: 2, primaryColor: '#1f4e79', contact: { email: 'thuvien@mau.edu.vn' }, problems: {} });
    expect((await open(a, 'brand')).body.primaryColor).toBe('#6b1426'); // nháp chưa ai thấy

    // Lưu tiếp trên đúng bản đã xem thì được; dựa trên bản cũ thì báo người khác vừa sửa.
    const again = await call(boss, 'PUT', 'settings/brand/draft', { basedOn: view.draft.token, ...look, corner: 'round' });
    expect(again.status).toBe(200);
    expect((await call(boss, 'PUT', 'settings/brand/draft', { basedOn: view.draft.token, ...look })).status).toBe(409);
    expect((await call(boss, 'PUT', 'settings/brand/draft', { basedOn: null, ...look })).status).toBe(409);

    const published = await call(boss, 'POST', 'settings/brand/publish', { version: 2 });
    expect(published.status, published.text).toBe(200);
    expect(published.body.published).toMatchObject({ version: 2, corner: 'round' });
    expect(published.body.history.map((h: { version: number; status: string }) => [h.version, h.status])).toEqual([[2, 'published'], [1, 'archived']]);
    expect((await open(a, 'brand')).body).toMatchObject({ primaryColor: '#1f4e79', headingFont: 'sans', libraryName: { vi: 'Thư viện số' } });
    expect((await open(b, 'brand')).body.primaryColor).toBe('#6b1426'); // trường khác không đổi

    const restored = await call(boss, 'POST', 'settings/brand/restore', { version: 1 });
    expect(restored.body.published.version).toBe(1);
    expect((await open(a, 'brand')).body.primaryColor).toBe('#6b1426');
    expect((await call(boss, 'POST', 'settings/brand/restore', { version: 99 })).status).toBe(422);

    await call(boss, 'PUT', 'settings/brand/draft', { basedOn: null, ...look });
    const discarded = await call(boss, 'DELETE', 'settings/brand/draft');
    expect(discarded.body.draft).toBeNull();
    expect((await call(boss, 'DELETE', 'settings/brand/draft')).status).toBe(404);
    const log = await admin.query(`SELECT action FROM platform.audit_log WHERE tenant_id = $1 AND resource = 'brand' ORDER BY at, id`, [a.id]);
    expect(log.rows.map(({ action }) => action)).toEqual([
      'platform.brand.save_draft', 'platform.brand.save_draft', 'platform.brand.publish', 'platform.brand.restore',
      'platform.brand.save_draft', 'platform.brand.discard_draft',
    ]);
  });

  it('Màu kém tương phản lưu nháp được nhưng không công bố được; dữ liệu sai bị từ chối', async () => {
    const view = (await call(boss, 'PUT', 'settings/brand/draft', { basedOn: null, ...look, primaryColor: '#ffcc00' })).body;
    expect(view.draft.problems.primaryColor).toMatch(/cần từ 4,5 : 1/);
    const refused = await call(boss, 'POST', 'settings/brand/publish', { version: view.draft.version });
    expect(refused.status).toBe(422);
    expect(refused.body.fields.primaryColor).toBeTruthy();
    // CSDL cũng chặn, kể cả khi ai đó bỏ qua API.
    await expect(admin.query(`UPDATE platform.brand SET status = 'published', published_at = now() WHERE tenant_id = $1 AND status = 'draft'`, [a.id]))
      .rejects.toThrow();
    for (const bad of [
      { primaryColor: 'red' }, { primaryColor: '#123456;color:red' }, { schoolName: { en: 'X' } }, { schoolName: { vi: '<script>' } },
      { headingFont: 'comic' }, { contact: { email: 'x' } }, { contact: { website: 'javascript:alert(1)' } },
    ]) {
      const reply = await call(boss, 'PUT', 'settings/brand/draft', { basedOn: view.draft.token, ...look, ...bad });
      expect(reply.status, JSON.stringify(bad)).toBe(422);
    }
    await call(boss, 'DELETE', 'settings/brand/draft');
  });
});

describe('Khoa và bộ sưu tập', () => {
  it('Quản trị thêm, đổi tên, ngừng dùng khoa; trùng mã báo lỗi; mỗi trường danh mục riêng', async () => {
    expect((await call(boss, 'POST', 'settings/org-units', { code: 'CNTT', name: { vi: 'Khoa Công nghệ thông tin' }, position: 1 })).status).toBe(201);
    expect((await call(boss, 'POST', 'settings/org-units', { code: 'KT', name: { vi: 'Khoa Kinh tế', en: 'Economics' }, position: 2 })).status).toBe(201);
    expect((await call(boss, 'POST', 'settings/org-units', { code: 'CNTT', name: { vi: 'Lặp' } })).status).toBe(409);
    expect((await call(boss, 'POST', 'settings/org-units', { code: 'Công nghệ', name: { vi: 'x' } })).status).toBe(422);
    expect((await call(bossB, 'POST', 'settings/org-units', { code: 'CNTT', name: { vi: 'CNTT của B' } })).status).toBe(201);
    const list = (await call(boss, 'GET', 'settings/org-units')).body;
    expect(list.map((u: { code: string }) => u.code)).toEqual(['CNTT', 'KT']);
    expect((await call(boss, 'PUT', 'settings/org-units/LS', { name: { vi: 'x' }, active: true })).status).toBe(404);
    expect((await call(boss, 'PUT', 'settings/org-units/KT', { name: { vi: 'Khoa Kinh tế' }, position: 2, active: false })).status).toBe(200);
    expect((await call(lib, 'GET', 'cataloging/org-units')).body.map((u: { code: string }) => u.code)).toEqual(['CNTT']);
  });

  it('Bộ sưu tập: tạo, chuyển cha, không lặp vòng, không xoá khi còn tài liệu; xếp biểu ghi vào', async () => {
    const made = await call(lib, 'POST', 'cataloging/collections', { code: 'luan-van', name: { vi: 'Luận văn' } });
    expect(made.status, made.text).toBe(201);
    const parent = made.body.find((c: { code: string }) => c.code === 'luan-van').id;
    const child = (await call(lib, 'POST', 'cataloging/collections', { code: 'lv-cntt', name: { vi: 'Luận văn CNTT' }, parentId: parent })).body
      .find((c: { code: string }) => c.code === 'lv-cntt').id;
    expect((await call(lib, 'POST', 'cataloging/collections', { code: 'luan-van', name: { vi: 'x' } })).status).toBe(409);
    expect((await call(lib, 'PUT', `cataloging/collections/${parent}`, { name: { vi: 'Luận văn' }, parentId: child })).status).toBe(422);
    expect((await call(branch, 'POST', 'cataloging/collections', { code: 'x', name: { vi: 'x' } })).status).toBe(403);
    expect((await call(branch, 'GET', 'cataloging/collections')).status).toBe(200);

    const record = await addPublic(a, 'Tài liệu xếp chỗ');
    const before = (await admin.query('SELECT version FROM catalog.instance WHERE id = $1', [record])).rows[0].version;
    const placed = await call(lib, 'PUT', `cataloging/records/${record}/placement`, { orgUnit: 'CNTT', collections: [child] });
    expect(placed.status, placed.text).toBe(200);
    expect(placed.body).toEqual({ orgUnit: 'CNTT', collections: [child] });
    expect((await admin.query('SELECT version FROM catalog.instance WHERE id = $1', [record])).rows[0].version).toBe(before);
    expect((await call(lib, 'PUT', `cataloging/records/${record}/placement`, { orgUnit: 'KT', collections: [] })).body.fields.orgUnit).toMatch(/ngừng/);
    expect((await call(lib, 'PUT', `cataloging/records/${record}/placement`, { orgUnit: 'LS', collections: [] })).status).toBe(422);
    expect((await call(branch, 'PUT', `cataloging/records/${record}/placement`, { orgUnit: null, collections: [] })).status).toBe(403);

    const busy = await call(lib, 'DELETE', `cataloging/collections/${child}`);
    expect(busy.status).toBe(409);
    expect((await call(lib, 'DELETE', `cataloging/collections/${parent}`)).status).toBe(409); // còn bộ con
    await call(lib, 'PUT', `cataloging/records/${record}/placement`, { orgUnit: 'CNTT', collections: [] });
    expect((await call(lib, 'DELETE', `cataloging/collections/${child}`)).status).toBe(200);

    // Trường B không thấy, không xếp được biểu ghi vào bộ của trường A.
    const otherCataloger = await makeUser(b, 'b-admin', [{ role: 'cataloger' }]);
    expect((await call(otherCataloger, 'GET', 'cataloging/collections')).body).toEqual([]);
    expect((await call(otherCataloger, 'PUT', `cataloging/records/${record}/placement`, { orgUnit: null, collections: [] })).status).toBe(404);
    expect((await call(otherCataloger, 'PUT', `cataloging/records/${b.instanceId}/placement`, { orgUnit: null, collections: [parent] })).status).toBe(422);
  });
});

describe('Tìm kiếm: lọc theo khoa, gợi ý khi gõ, trích dẫn', () => {
  let cs: string;
  beforeAll(async () => {
    await admin.query(`INSERT INTO iam.org_unit (tenant_id, code, name, position) VALUES ($1, 'NN', '{"vi":"Khoa Ngoại ngữ"}', 3)`, [a.id]);
    cs = await addPublic(a, 'Giáo trình Cơ sở dữ liệu', { unit: 'CNTT', isbn: '9780306406157', authors: ['Nguyễn, Văn An'], year: 2024 });
    await addPublic(a, 'Giáo trình Kinh tế vi mô', { unit: 'KT', authors: ['Trần Thị Bình'] });
    await addPublic(a, 'Giải tích 1', { unit: 'CNTT' });
    await addPublic(a, 'Tiếng Anh chuyên ngành', { unit: 'NN' });
    await admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility) VALUES ($1, 'book', 'Giáo trình nháp chưa công bố', 'staff')`, [a.id]);
    await addPublic(b, 'Giáo trình của trường B', { unit: 'CNTT' });
    await sync(a, b);
  }, 60_000);

  it('Lọc một hay nhiều khoa; số đếm theo khoa có tên; khoa đã ngừng vẫn lọc được', async () => {
    const all = (await open(a, 'search?q=')).body;
    expect(all.facets.units).toEqual([
      { key: 'CNTT', label: 'Khoa Công nghệ thông tin', count: 3 },
      { key: 'KT', label: 'Khoa Kinh tế', count: 1 },
      { key: 'NN', label: 'Khoa Ngoại ngữ', count: 1 },
    ]);
    const it = (await open(a, 'search?q=gi%C3%A1o+tr%C3%ACnh&unit=CNTT')).body;
    expect(it.results.map((r: { id: string }) => r.id)).toEqual([cs]);
    const both = (await open(a, 'search?q=gi%C3%A1o+tr%C3%ACnh&unit=CNTT&unit=KT')).body;
    expect(both.total).toBe(2);
    expect((await open(a, 'search?unit=x%20y')).status).toBe(400);
    expect((await open(b, 'search?q=')).body.facets.units).toEqual([{ key: 'CNTT', label: 'CNTT của B', count: 1 }]);
    const detail = (await open(a, `instances/${cs}`)).body;
    expect(detail.orgUnit).toEqual({ code: 'CNTT', name: { vi: 'Khoa Công nghệ thông tin' } });
  });

  it('Gợi ý: phần đầu từ cuối, không dấu, ISBN; không lộ nháp hay trường khác', async () => {
    const titles = async (school: School, q: string) =>
      (await open(school, `search/suggest?q=${encodeURIComponent(q)}`)).body.suggestions.map((s: { title: string }) => s.title);
    expect((await titles(a, 'giao tr'))).toEqual(expect.arrayContaining(['Giáo trình Cơ sở dữ liệu', 'Giáo trình Kinh tế vi mô']));
    expect(await titles(a, 'giao tr')).not.toContain('Giáo trình nháp chưa công bố');
    expect(await titles(a, 'giao tr')).not.toContain('Giáo trình của trường B');
    expect((await titles(a, 'Giáo trình c'))[0]).toBe('Giáo trình Cơ sở dữ liệu');
    expect((await titles(a, 'giai tic'))[0]).toBe('Giải tích 1');
    expect((await titles(a, '978-0-306-40615-7'))[0]).toBe('Giáo trình Cơ sở dữ liệu');
    expect(await titles(a, 'g')).toEqual([]);
    expect(await titles(a, 'x'.repeat(101))).toEqual([]);
    const one = (await open(a, 'search/suggest?q=giao+trinh+co')).body.suggestions[0];
    expect(one).toEqual({ id: cs, title: 'Giáo trình Cơ sở dữ liệu', authors: ['Nguyễn, Văn An'], year: 2024, kind: 'book' });
  });

  it('Gợi ý vẫn chạy khi OpenSearch hỏng: tìm theo đầu nhan đề trong PostgreSQL', async () => {
    process.env.OPENSEARCH_URL = 'http://127.0.0.1:9';
    const broken = await createApp();
    await broken.init();
    try {
      const ask = async (q: string) =>
        (await broken.inject({ url: `/v1/search/suggest?q=${encodeURIComponent(q)}`, headers: { host: a.host } })).json().suggestions
          .map((s: { title: string }) => s.title);
      expect(await ask('giao trinh co')).toEqual(['Giáo trình Cơ sở dữ liệu']);
      expect(await ask('9780306406157')).toEqual(['Giáo trình Cơ sở dữ liệu']);
      expect(await ask('giao trinh nhap')).toEqual([]);
      expect(await ask('100% _')).toEqual([]);
    } finally {
      await broken.close();
      process.env.OPENSEARCH_URL = OPENSEARCH;
    }
  });

  it('Trích dẫn qua API: chỉ tài liệu đã công bố, đúng trường', async () => {
    const reply = await open(a, `instances/${cs}/cite`);
    expect(reply.status).toBe(200);
    expect(apaText(reply.body.apa)).toBe(`Nguyễn, V. A. (2024). Giáo trình Cơ sở dữ liệu. http://${a.host}/vi/tai-lieu/${cs}`);
    expect(reply.body.bibtex).toMatch(/^@book\{nguyen2024giao,/);
    expect(reply.body.ris).toContain('SN  - 9780306406157');
    expect((await open(b, `instances/${cs}/cite`)).status).toBe(404);
    const draft = (await admin.query(`SELECT id FROM catalog.instance WHERE tenant_id = $1 AND visibility = 'staff' LIMIT 1`, [a.id])).rows[0].id;
    expect((await open(a, `instances/${draft}/cite`)).status).toBe(404);
  });
});

describe('Nhập bảng tính', () => {
  const header = 'nhan_de;loai;tac_gia;nguoi_huong_dan;nam;ngon_ngu;isbn;chu_de;khoa;bo_suu_tap;tep;ten_ban_doc\n';
  let sheet: Buffer;
  beforeAll(async () => {
    await call(lib, 'POST', 'cataloging/collections', { code: 'kho-mo', name: { vi: 'Kho mở' } });
    sheet = Buffer.from(
      `\ufeff${header}` +
      'Dữ liệu lớn cho người mới;sách;Lê, Văn C;;2023;Tiếng Việt;0-306-40615-2;Dữ liệu lớn;CNTT;kho-mo;a/du-lieu-lon.pdf;Bản đầy đủ\n' +
      'Học máy dự báo lũ;luận văn;Phạm Thị D;Ngô, Văn E;2022;vi;;;Khoa Công nghệ thông tin;;b.pdf;\n' +
      ';sách;;;;;;;;;;\n' +
      'Sai đủ chỗ;tiểu thuyết;;;20x;klingon;978-0-306-40615-8;;LS;khong-co;bia.jpg;\n' +
      'Kinh tế học;sách;;;2020;en;;;KT;;;\n' +
      'Không tệp;sách;;;2021;;;;;;;Thừa nhãn\n' +
      ';;;;;;;;;;;\n',
    );
  });
  const preview = async (user: User, data: Buffer) => call(user, 'POST', 'cataloging/sheet-imports/preview', data);

  it('Tệp mẫu .xlsx và .csv đọc lại được đúng cột', async () => {
    for (const format of ['xlsx', 'csv'] as const) {
      const reply = await call(lib, 'GET', `cataloging/sheet-imports/template?format=${format}`);
      expect(reply.status).toBe(200);
      expect(String(reply.headers['content-disposition'])).toContain(`mau-nhap-tai-lieu.${format}`);
      const rows = format === 'xlsx' ? readXlsx(reply.raw, 10) : readCsv(reply.raw, 10);
      expect(rows[0]).toContain('nhan_de');
      expect(rows[0]).toContain('tep');
      const check = await preview(lib, reply.raw);
      expect(check.status, check.text).toBe(200);
      // Dòng ví dụ đầu trùng nhan đề với một giáo trình đã có, nên bị nghi trùng; không dòng nào lỗi.
      expect(check.body.entries.map((e: { errors: string[] }) => e.errors)).toEqual([[], []]);
    }
  });

  it('Xem trước: báo từng dòng bằng tên cột, bỏ dòng trống, nghi trùng với danh mục', async () => {
    const reply = await preview(lib, sheet);
    expect(reply.status, reply.text).toBe(200);
    const entries = reply.body.entries;
    expect(entries.map((e: { number: number; status: string }) => [e.number, e.status])).toEqual([
      [2, 'duplicate'], [3, 'new'], [4, 'error'], [5, 'error'], [6, 'error'], [7, 'new'],
    ]);
    expect(entries[0]).toMatchObject({
      title: 'Dữ liệu lớn cho người mới', isbn: ['9780306406157'], unit: 'CNTT', collections: ['kho-mo'],
      file: 'a/du-lieu-lon.pdf', label: 'Bản đầy đủ', duplicateOf: { title: 'Giáo trình Cơ sở dữ liệu' },
    });
    expect(entries[1]).toMatchObject({ unit: 'CNTT', file: 'b.pdf', label: 'Toàn văn', authors: ['Phạm Thị D'] });
    expect(entries[2].errors).toEqual(['nhan_de: Hãy nhập nhan đề']);
    expect(entries[3].errors).toEqual(expect.arrayContaining([
      expect.stringMatching(/^loai: “tiểu thuyết”/), expect.stringMatching(/^nam: “20x”/), expect.stringMatching(/^ngon_ngu:/),
      expect.stringMatching(/^isbn:/), expect.stringMatching(/^khoa: không có khoa “LS”/), expect.stringMatching(/^bo_suu_tap:/),
      expect.stringMatching(/^tep: “bia.jpg” không phải tệp PDF/),
    ]));
    expect(entries[4].errors).toEqual(['khoa: khoa “Khoa Kinh tế” đã ngừng dùng']);
    expect(entries[5].warnings).toEqual(['Có ten_ban_doc nhưng không có tep, nên bỏ qua']);
  });

  it('Nhập dòng đã chọn: nháp, có khoa và bộ sưu tập; gửi lại không trùng; tệp đổi thì từ chối', async () => {
    const { digest } = (await preview(lib, sheet)).body;
    const run = (numbers: string, data = sheet, d = digest) =>
      call(lib, 'POST', `cataloging/sheet-imports?digest=${d}&name=lo-1.csv&numbers=${numbers}`, data);
    expect((await run('2,4')).status).toBe(422); // dòng 4 lỗi
    const first = await run('2,3,7');
    expect(first.status, first.text).toBe(201);
    expect(first.body).toMatchObject({ created: 3, skipped: 0 });
    expect(first.body.records.map((r: { number: number; file: string | null; hasFile: boolean }) => [r.number, r.file, r.hasFile]))
      .toEqual([[2, 'a/du-lieu-lon.pdf', false], [3, 'b.pdf', false], [7, null, false]]);
    const [row2] = first.body.records;
    const stored = (await admin.query(
      `SELECT i.visibility, i.org_unit, i.language, (SELECT array_agg(c.code) FROM catalog.instance_collection m JOIN catalog.collection c ON (c.tenant_id, c.id) = (m.tenant_id, m.collection_id) WHERE m.instance_id = i.id) AS codes,
              m.format FROM catalog.instance i JOIN catalog.marc_import m ON (m.tenant_id, m.id) = (i.tenant_id, i.import_id) WHERE i.id = $1`, [row2.id])).rows[0];
    expect(stored).toEqual({ visibility: 'staff', org_unit: 'CNTT', language: 'vi', codes: ['kho-mo'], format: 'sheet' });

    // Gửi lại: không sinh bản mới, trả lại đúng mã để trình duyệt tải nốt tệp.
    const second = await run('2,3');
    expect(second.body).toMatchObject({ created: 0, skipped: 2 });
    expect(second.body.records.map((r: { id: string }) => r.id)).toEqual(first.body.records.slice(0, 2).map((r: { id: string }) => r.id));
    expect((await preview(lib, sheet)).body.entries.find((e: { number: number }) => e.number === 2).status).toBe('imported');

    // Có tệp số rồi thì báo hasFile, và hoàn tác giữ lại biểu ghi đó.
    await admin.query(`INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, 'Toàn văn')`, [a.id, row2.id]);
    expect((await run('2')).body.records[0].hasFile).toBe(true);
    const undone = await call(lib, 'POST', `cataloging/imports/${first.body.importId}/undo`);
    expect(undone.status, undone.text).toBe(200);
    expect(undone.body).toEqual({ removed: 2, kept: 1 });

    const changed = Buffer.concat([sheet, Buffer.from('Thêm dòng;sách\n')]);
    expect((await run('2', changed)).body.fields.file).toMatch(/thay đổi/);
  });

  it('Biên mục một cơ sở và trường khác không nhập được; tệp lạ bị từ chối cả tệp', async () => {
    expect((await preview(branch, sheet)).status).toBe(403);
    const otherCataloger = await makeUser(b, 'b-admin', [{ role: 'cataloger' }]);
    const theirs = await preview(otherCataloger, sheet);
    expect(theirs.status).toBe(200);
    // Khoa CNTT của trường B có tên khác: tên "Khoa Công nghệ thông tin" không khớp ở trường B.
    expect(theirs.body.entries[1].errors).toEqual(['khoa: không có khoa “Khoa Công nghệ thông tin” trong danh mục']);
    // Không thấy bộ sưu tập hay sách trùng ISBN của trường A.
    expect(theirs.body.entries[0]).toMatchObject({ errors: ['bo_suu_tap: không có bộ sưu tập mã “kho-mo”'], duplicateOf: null });
    for (const [data, problem] of [
      [Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]), /\.xls kiểu cũ/],
      [Buffer.from('ten;nam\nA;2020\n'), /nhan_de/],
      [Buffer.from('nhan_de;nhan_de\nA;B\n'), /hai lần/],
      [Buffer.from('nhan_de;nam\n\n;\n'), /chưa có dòng/],
      [Buffer.from(`nhan_de\n${'A\n'.repeat(1001)}`), /1\.000 dòng/],
    ] as const) {
      const reply = await preview(lib, data);
      expect(reply.status, String(problem)).toBe(422);
      expect(reply.body.fields.file).toMatch(problem);
    }
  });
});
