import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSchool, type School } from './schools.js';

/**
 * Hợp đồng với LMS (docs/08-tuong-thich-dspace.md, docs/dac-ta/repo-chuan.md mục 6): bốn địa chỉ REST và một
 * ListRecords oai_dc, so với bản ghi mẫu ở test/golden. Bản ghi mẫu là đúng những gì LMS nhận được TRƯỚC khi thêm
 * dc:rights; từ nay chỉ được thêm phần tử cuối, không đổi hay bỏ gì ở trước. Có lý do chính đáng để đổi hợp đồng
 * thì chạy lại với UPDATE_GOLDEN=1 và nói rõ trong pull request.
 */
const GOLDEN = join(dirname(fileURLToPath(import.meta.url)), 'golden', 'hop-dong-lms');
const PREFIX = '20.500.99999';
const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const FIRST = id(1);
const SECOND = id(2);
const THIRD = id(3);
const OBJECT = id(101);
const EMBARGOED = id(102);
const EU = (state: string) => `info:eu-repo/semantics/${state}`;

let admin: pg.Pool;
let app: NestFastifyApplication;
let school: School;

const kho = () => `kho.${school.host}`;
const get = async (path: string) => {
  const reply = await app.inject({ url: path, headers: { host: kho() } });
  expect(reply.statusCode, `${path}: ${reply.body}`).toBe(200);
  return reply;
};
/** Bỏ phần thay đổi theo từng lần chạy (tên miền, tiền tố handle) để so được với bản ghi mẫu. */
const plain = (text: string) => text.replaceAll(kho(), '{KHO}').replaceAll(school.host, '{WEB}').replaceAll(school.slug, '{SLUG}').replaceAll(PREFIX, '{PREFIX}');

function golden(name: string, actual: string) {
  const file = join(GOLDEN, name);
  if (process.env.UPDATE_GOLDEN === '1' || !existsSync(file)) {
    mkdirSync(GOLDEN, { recursive: true });
    writeFileSync(file, actual);
  }
  expect(actual).toBe(readFileSync(file, 'utf8'));
}
const pretty = (value: unknown) => `${JSON.stringify(JSON.parse(plain(JSON.stringify(value))), null, 2)}\n`;

/** Phần dc.rights thêm vào sau này; bản ghi mẫu không có chúng. */
function withoutRights<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (key, item) => (key === 'dc.rights' ? undefined : item)));
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  school = await createSchool(admin, 'hdl');
  const run = (text: string, ...values: unknown[]) => admin.query(text, [school.id, ...values]);
  await run('UPDATE tenancy.tenant SET handle_prefix = $2 WHERE id = $1', PREFIX);
  await run(`INSERT INTO tenancy.domain VALUES ($2, $1, 'repo', true, now())`, kho());
  await run('DELETE FROM catalog.item WHERE tenant_id = $1');
  await run('DELETE FROM catalog.instance WHERE tenant_id = $1');
  const instance = (n: number, kind: string, title: string, minute: number, extra: Record<string, unknown> = {}) =>
    run(
      `INSERT INTO catalog.instance (tenant_id, id, kind, title, subtitle, language, publisher, published_year, abstract, visibility, first_public_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'vi', $6, $7, $8, 'public', timestamptz '2026-01-01' + make_interval(mins => $9), timestamptz '2026-01-01' + make_interval(mins => $9))`,
      id(n), kind, title, extra.subtitle ?? null, extra.publisher ?? null, extra.year ?? null, extra.abstract ?? null, minute);
  await instance(1, 'book', 'Giải tích 1', 1, { subtitle: 'Hàm một biến', publisher: 'Nhà xuất bản Đại học', year: 2024, abstract: '{"vi":"Giáo trình giải tích.","en":"A calculus text."}' });
  await instance(2, 'thesis', 'Luận văn chưa được mở', 2, { year: 2025 });
  await instance(3, 'book', 'Sách chỉ có bản in', 3);
  for (const [n, handle] of [[1, 1], [2, 2], [3, 3]]) {
    await run(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'handle', $3)`, id(n!), `${PREFIX}/${handle}`);
  }
  await run(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'isbn', '9786040000012'), ($1, $2, 'doi', '10.1234/gt1')`, FIRST);
  for (const [i, name] of ['Nguyễn Văn A', 'Trần Thị B'].entries()) {
    await run(`INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name) VALUES ($1, $2, $3, $4)`, FIRST, i, name);
  }
  await run(`INSERT INTO catalog.contribution (tenant_id, instance_id, position, role, display_name) VALUES ($1, $2, 5, 'advisor', 'Lê Văn Hướng Dẫn')`, SECOND);
  const subject = id(201);
  await run(`INSERT INTO catalog.authority (tenant_id, id, kind, label) VALUES ($1, $2, 'subject', 'Giải tích')`, subject);
  await run(`INSERT INTO catalog.instance_subject (tenant_id, instance_id, authority_id) VALUES ($1, $2, $3)`, FIRST, subject);

  const file = async (instanceId: string, objectId: string, licenceId: string, level: string, embargo: string | null) => {
    await run(`INSERT INTO access.licence (tenant_id, id, name, basis, valid, allow_download) VALUES ($1, $2, 'CC BY 4.0', 'open_licence', daterange('2000-01-01', NULL), true)`, licenceId);
    await run(`INSERT INTO repository.digital_object (tenant_id, id, instance_id, label) VALUES ($1, $2, $3, 'Toàn văn')`, objectId, instanceId);
    await run(`INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, embargo_until) VALUES ($1, $2, $3, $4, $5)`, objectId, licenceId, level, embargo);
    await run(
      `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
       VALUES ($1, $2::uuid, 1, 'reading', $2::text || '/1', 'application/pdf', 100, sha256('x'), 'clean')`, objectId);
  };
  await file(FIRST, OBJECT, id(301), 'open', null);
  await file(SECOND, EMBARGOED, id(302), 'read_online', '2999-01-01');
  await run(`INSERT INTO access.licence_rights (tenant_id, licence_id, rights_uri, statement) VALUES ($1, $2, 'https://creativecommons.org/licenses/by/4.0/', '{"vi":"Bản quyền thuộc tác giả.","en":"Copyright belongs to the author."}')`, id(301));
  await run(`UPDATE catalog.instance SET updated_at = timestamptz '2026-03-01 10:00:00.654321+00' WHERE tenant_id = $1`);

  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4' });
  process.env.ALLOW_HTTP = '1';
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

describe('Bốn địa chỉ REST LMS dùng', () => {
  it('/api', async () => golden('api.json', pretty((await get('/server/api')).json())));

  it('/api/discover/search/objects: tìm với ô trống', async () => {
    const found = (await get('/server/api/discover/search/objects?size=10&page=0')).json();
    golden('search.json', pretty(withoutRights(found)));
    const metadata = found._embedded.searchResult._embedded.objects.map((o: { _embedded: { indexableObject: { metadata: Record<string, unknown> } } }) => o._embedded.indexableObject.metadata);
    expect(Object.keys(metadata[2]).at(-1)).toBe('dc.rights'); // sách đầu tiên (cũ nhất) đã có giấy phép
  });

  it('/api/core/items/{uuid}?embed=bundles/bitstreams', async () => {
    const item = (await get(`/server/api/core/items/${FIRST}?embed=bundles/bitstreams`)).json();
    golden('item.json', pretty(withoutRights(item)));
    const keys = Object.keys(item.metadata);
    expect(keys.at(-1)).toBe('dc.rights');
    expect(keys.indexOf('dc.rights')).toBe(keys.length - 1);
    expect(item.metadata['dc.rights'].map((entry: { value: string }) => entry.value)).toEqual([
      'https://creativecommons.org/licenses/by/4.0/', 'Bản quyền thuộc tác giả.', EU('openAccess'),
    ]);
    // Tập khoá cũ giữ nguyên, kể cả các khoá LMS đọc.
    for (const key of ['dc.title', 'dc.contributor.author', 'dc.date.issued', 'dc.type', 'dc.publisher', 'dc.description.abstract', 'dc.subject', 'dc.language.iso']) {
      expect(keys, key).toContain(key);
    }
    expect(item.metadata['dc.type'][0].value).toBe('Book');
  });

  it('Tài liệu chưa mở và tài liệu chỉ có bản in: trạng thái đúng, không có địa chỉ giấy phép', async () => {
    const values = async (n: string) => ((await get(`/server/api/core/items/${n}`)).json().metadata['dc.rights'] ?? []).map((entry: { value: string }) => entry.value);
    expect(await values(SECOND)).toEqual([EU('embargoedAccess')]);
    expect(await values(THIRD)).toEqual([]); // sách chỉ có bản in: không có bản số nên không khai quyền truy cập
  });

  it('/api/authz/authorizations/search/object', async () => {
    const uri = `https://${kho()}/server/api/core/bitstreams/${OBJECT}`;
    const path = (target: string) => `/server/api/authz/authorizations/search/object?feature=canDownload&uri=${encodeURIComponent(target)}`;
    golden('authz-mo.json', pretty((await get(path(uri))).json()));
    golden('authz-han-che.json', pretty((await get(path(uri.replace(OBJECT, EMBARGOED)))).json()));
  });
});

describe('OAI-PMH oai_dc', () => {
  it('ListRecords: cấu trúc cũ giữ nguyên, dc:rights ở cuối', async () => {
    const body = plain((await get('/server/oai/request?verb=ListRecords&metadataPrefix=oai_dc')).body)
      .replace(/<responseDate>[^<]*/, '<responseDate>{NOW}');
    const stripped = body.replace(/<dc:rights>[^<]*<\/dc:rights>/g, '');
    golden('list-records.xml', stripped);

    const records = [...body.matchAll(/<oai_dc:dc [^>]*>(.*?)<\/oai_dc:dc>/g)].map(([, inner]) => [...inner!.matchAll(/<dc:(\w+)>/g)].map((m) => m[1]!));
    expect(records).toHaveLength(3);
    // Sách chỉ có bản in không có dc:rights; hai tài liệu có bản số thì dc:rights liền nhau ở cuối.
    expect(records.filter((names) => !names.includes('rights'))).toHaveLength(1);
    for (const names of records.filter((names) => names.includes('rights'))) {
      expect(names.at(-1)).toBe('rights');
      expect(names.slice(names.indexOf('rights')).every((name) => name === 'rights')).toBe(true);
    }
    // Sách đầu tiên: địa chỉ, câu bản quyền, trạng thái.
    expect(body).toContain('<dc:rights>https://creativecommons.org/licenses/by/4.0/</dc:rights><dc:rights>Bản quyền thuộc tác giả.</dc:rights><dc:rights>info:eu-repo/semantics/openAccess</dc:rights></oai_dc:dc>');
    // Tài liệu đầu tiên ở LMS đọc vẫn là trang tài liệu.
    expect(body).toMatch(/<dc:title>[^<]*<\/dc:title>.*?<dc:identifier>https?:\/\/{WEB}\/handle\/{PREFIX}\/\d<\/dc:identifier>/);
  });

  it('ListMetadataFormats chỉ có oai_dc', async () => {
    expect((await get('/server/oai/request?verb=ListMetadataFormats')).body).toContain('<metadataPrefix>oai_dc</metadataPrefix>');
  });
});
