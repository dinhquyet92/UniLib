import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { readToken, tokenOf } from '../src/modules/integration/oai.js';
import { createSchool, type School } from './schools.js';
import { xmllint } from './xmllint.js';

/**
 * OAI-PMH oai_openaire (docs/dac-ta/repo-chuan.md, mục 3.6 và 8), với PostgreSQL thật. Mọi phản hồi được kiểm bằng xmllint
 * với XSD ở test/xsd. Các XSD đó do nhóm tự viết (mạng bị chặn lúc viết, chưa kiểm với XSD chính thức của OpenAIRE).
 */
const PREFIX = '20.500.77777';
const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const OPEN = id(1);
const EMBARGO = id(2);
const AUTH = id(3);
const CLOSED = id(4);
const PRINT = id(5);
const GONE = id(6);
const DATA = id(7);
const NOAUTHOR = id(8);
const COAR_OPEN = 'http://purl.org/coar/access_right/c_abf2';

let admin: pg.Pool;
let app: NestFastifyApplication;
let school: School;
let other: School;

const kho = () => `kho.${school.host}`;
const ask = async (query: string, host = kho()) => (await app.inject({ url: `/server/oai/request?${query}`, headers: { host } })).body;
const GET = (n: string, prefix = 'oai_openaire') => `verb=GetRecord&metadataPrefix=${prefix}&identifier=oai:${school.host}:${PREFIX}/${n}`;
const valid = (text: string) => expect(xmllint(text), text.slice(0, 600)).toEqual([]);
const record = (text: string) => /<record>.*<\/record>/s.exec(text)?.[0] ?? '';

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  [school, other] = [await createSchool(admin, 'oao'), await createSchool(admin, 'oap')];
  const run = (text: string, ...values: unknown[]) => admin.query(text, [school.id, ...values]);
  await run('UPDATE tenancy.tenant SET handle_prefix = $2 WHERE id = $1', PREFIX);
  await run(`INSERT INTO tenancy.domain VALUES ($2, $1, 'repo', true, now())`, kho());
  await admin.query(`INSERT INTO tenancy.domain VALUES ($2, $1, 'repo', true, now())`, [other.id, `kho.${other.host}`]);
  await admin.query('UPDATE tenancy.tenant SET handle_prefix = $2 WHERE id = $1', [other.id, '20.500.77778']);
  await run('DELETE FROM catalog.item WHERE tenant_id = $1');
  await run('DELETE FROM catalog.instance WHERE tenant_id = $1');
  const instance = (n: number, kind: string, title: string, minute: number, year: number | null, visibility = 'public', publisher: string | null = null) =>
    run(
      `INSERT INTO catalog.instance (tenant_id, id, kind, title, language, publisher, published_year, abstract, visibility, first_public_at, updated_at)
       VALUES ($1, $2, $3, $4, 'vi', $5, $6, '{"vi":"Tóm tắt <b>& thử</b>","en":"Summary"}', $7, timestamptz '2026-01-01' + make_interval(mins => $8), timestamptz '2026-01-01' + make_interval(mins => $8))`,
      id(n), kind, title, publisher, year, visibility, minute);
  await instance(1, 'book', 'Giải tích 1', 1, 2024, 'public', 'Nhà xuất bản Đại học');
  await instance(2, 'thesis', 'Luận văn đang embargo', 2, 2025);
  await instance(3, 'article', 'Bài báo cần đăng nhập', 3, 2023);
  await instance(4, 'book', 'Sách đóng', 4, 2022);
  await instance(5, 'learning_object', 'Chỉ có bản in', 5, null);
  await instance(6, 'book', 'Sách đã gỡ', 6, 2020, 'withdrawn');
  await instance(7, 'dataset', 'Bộ dữ liệu', 7, 2021);
  await instance(8, 'journal', 'Không ghi tác giả', 8, null);
  for (let n = 1; n <= 8; n++) await run(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'handle', $3)`, id(n), `${PREFIX}/${n}`);
  await run(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'doi', '10.1234/gt1'), ($1, $2, 'isbn', '9786040000012')`, OPEN);
  for (const [n, name] of [[1, 'Nguyễn Văn A'], [1, 'Trần Thị B & C'], [2, 'Lê Văn D'], [3, 'Phạm E'], [4, 'Hoàng G'], [5, 'Vũ H'], [7, 'Đỗ K']] as const) {
    await run(`INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name) VALUES ($1, $2, $3, $4)`, id(n), n === 1 && name.startsWith('Trần') ? 1 : 0, name);
  }
  const subject = id(901);
  await run(`INSERT INTO catalog.authority (tenant_id, id, kind, label) VALUES ($1, $2, 'subject', 'Giải tích')`, subject);
  await run(`INSERT INTO catalog.instance_subject (tenant_id, instance_id, authority_id) VALUES ($1, $2, $3)`, OPEN, subject);

  const file = async (instanceId: string, n: number, level: string, embargo: string | null, mime = 'application/pdf') => {
    const [object, licence] = [id(100 + n), id(200 + n)];
    await run(`INSERT INTO access.licence (tenant_id, id, name, basis, valid, allow_download) VALUES ($1, $2, 'CC BY 4.0', 'open_licence', daterange('2000-01-01', NULL), true)`, licence);
    await run(`INSERT INTO repository.digital_object (tenant_id, id, instance_id, label) VALUES ($1, $2, $3, 'Toàn văn')`, object, instanceId);
    await run(`INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, embargo_until) VALUES ($1, $2, $3, $4, $5)`, object, licence, level, embargo);
    await run(
      `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
       VALUES ($1, $2::uuid, 1, 'reading', $2::text || '/1', $3, 100, sha256('x'), 'clean')`, object, mime);
    return licence;
  };
  const cc = await file(OPEN, 1, 'open', null);
  await run(`INSERT INTO access.licence_rights (tenant_id, licence_id, rights_uri, statement) VALUES ($1, $2, 'https://creativecommons.org/licenses/by/4.0/', '{"vi":"Bản quyền thuộc tác giả."}')`, cc);
  const embargoLicence = await file(EMBARGO, 2, 'read_online', '2999-01-01');
  await run(`INSERT INTO access.licence_rights (tenant_id, licence_id, rights_uri) VALUES ($1, $2, 'https://creativecommons.org/licenses/by-nc/4.0/')`, embargoLicence);
  await file(AUTH, 3, 'authenticated', null);
  await file(CLOSED, 4, 'closed', null);
  await file(DATA, 7, 'open', null, 'text/csv');
  // Trigger đã chạm updated_at khi thêm tệp: đặt lại để thứ tự và token đoán trước được.
  await run(`UPDATE catalog.instance SET updated_at = timestamptz '2026-01-01' + make_interval(mins => right(id::text, 12)::int) WHERE tenant_id = $1`);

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

describe('Mọi phản hồi hợp lệ với XSD', () => {
  it('Identify, ListMetadataFormats, ListSets', async () => {
    for (const query of ['verb=Identify', 'verb=ListMetadataFormats', `verb=ListMetadataFormats&identifier=oai:${school.host}:${PREFIX}/1`, 'verb=ListSets']) valid(await ask(query));
  });

  it('ListIdentifiers và ListRecords ở cả hai định dạng, kể cả bản đã gỡ', async () => {
    for (const prefix of ['oai_dc', 'oai_openaire']) {
      valid(await ask(`verb=ListIdentifiers&metadataPrefix=${prefix}`));
      const list = await ask(`verb=ListRecords&metadataPrefix=${prefix}`);
      valid(list);
      expect(list.match(/<record>/g)).toHaveLength(8);
      expect(list).toContain(`<header status="deleted"><identifier>oai:${school.host}:${PREFIX}/6</identifier>`);
    }
  });

  it('GetRecord: có tệp mở, embargo, hạn chế, chỉ mô tả, không tác giả, đã gỡ', async () => {
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) valid(await ask(GET(String(n))));
  });

  it('Từng mã lỗi', async () => {
    for (const [query, code] of [
      ['', 'badVerb'], ['verb=Identify&x=1', 'badArgument'], ['verb=ListRecords', 'badArgument'],
      ['verb=ListRecords&metadataPrefix=marc21', 'cannotDisseminateFormat'], ['verb=ListRecords&metadataPrefix=oai_openaire&from=2090-01-01', 'noRecordsMatch'],
      ['verb=ListRecords&resumptionToken=x', 'badResumptionToken'], [`verb=GetRecord&metadataPrefix=oai_openaire&identifier=oai:x:1/2`, 'idDoesNotExist'],
    ] as const) {
      const body = await ask(query);
      valid(body);
      expect(body, query).toContain(`<error code="${code}">`);
    }
  });

  it('Bản thiếu trường bắt buộc bị XSD bắt (bài thử có hiệu lực)', async () => {
    const body = await ask(GET('1'));
    expect(xmllint(body.replace(/<datacite:rights [^>]*>[^<]*<\/datacite:rights>/, ''))).not.toEqual([]);
    expect(xmllint(body.replace(/<datacite:creators>.*<\/datacite:creators>/, ''))).not.toEqual([]);
  });
});

describe('Định dạng', () => {
  it('oai_dc luôn đứng đầu, oai_openaire có schema và namespace', async () => {
    const body = await ask('verb=ListMetadataFormats');
    expect(body.indexOf('<metadataPrefix>oai_dc</metadataPrefix>')).toBeGreaterThan(0);
    expect(body.indexOf('oai_dc')).toBeLessThan(body.indexOf('oai_openaire'));
    expect(body).toContain('<metadataFormat><metadataPrefix>oai_openaire</metadataPrefix><schema>https://www.openaire.eu/schema/repo-lit/4.0/openaire.xsd</schema><metadataNamespace>http://namespace.openaire.eu/schema/oaire/</metadataNamespace></metadataFormat>');
  });

  it('Tài liệu mở: quyền COAR, loại COAR, giấy phép, định danh, tệp', async () => {
    const xml = record(await ask(GET('1')));
    expect(xml).toContain(`<datacite:rights rightsURI="${COAR_OPEN}">open access</datacite:rights>`);
    expect(xml).toContain('<oaire:resourceType resourceTypeGeneral="literature" uri="http://purl.org/coar/resource_type/c_2f33">book</oaire:resourceType>');
    expect(xml).toContain('<oaire:licenseCondition uri="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</oaire:licenseCondition>');
    expect(xml).toContain(`<datacite:identifier identifierType="Handle">http://${school.host}/handle/${PREFIX}/1</datacite:identifier>`);
    expect(xml).toContain('<datacite:alternateIdentifier alternateIdentifierType="DOI">10.1234/gt1</datacite:alternateIdentifier>');
    expect(xml).toContain('<datacite:alternateIdentifier alternateIdentifierType="ISBN">9786040000012</datacite:alternateIdentifier>');
    expect(xml).toContain('<datacite:subject>Giải tích</datacite:subject>');
    expect(xml).toContain('<dc:language>vie</dc:language>');
    expect(xml).toContain('<datacite:date dateType="Issued">2024</datacite:date>');
    expect(xml.match(/<datacite:creatorName>/g)).toHaveLength(2);
    expect(xml).toContain(`<oaire:file accessRightsURI="${COAR_OPEN}" mimeType="application/pdf" objectType="fulltext">http://${kho()}/server/api/core/bitstreams/${id(101)}/content</oaire:file>`);
    // Chữ có ký tự đặc biệt được thoát.
    expect(xml).toContain('Trần Thị B &amp; C');
    expect(xml).toContain('Tóm tắt &lt;b&gt;&amp; thử&lt;/b&gt;');
  });

  it('Embargo: COAR embargoed, hai ngày Accepted và Available, không có tệp', async () => {
    const xml = record(await ask(GET('2')));
    expect(xml).toContain('<datacite:rights rightsURI="http://purl.org/coar/access_right/c_f1cf">embargoed access</datacite:rights>');
    expect(xml).toContain('<datacite:date dateType="Accepted">2026-01-01</datacite:date><datacite:date dateType="Available">2999-01-01</datacite:date>');
    expect(xml).toContain('<oaire:resourceType resourceTypeGeneral="literature" uri="http://purl.org/coar/resource_type/c_bdcc">master thesis</oaire:resourceType>');
    expect(xml).toContain('startDate="2999-01-01"');
    expect(xml).not.toContain('oaire:file');
  });

  it('Hạn chế, đóng, chỉ bản in: đúng mã COAR và KHÔNG BAO GIỜ có địa chỉ tệp', async () => {
    for (const [n, code, label] of [[3, 'c_16ec', 'restricted access'], [4, 'c_14cb', 'metadata only access'], [5, 'c_14cb', 'metadata only access']] as const) {
      const xml = record(await ask(GET(String(n))));
      expect(xml, String(n)).toContain(`<datacite:rights rightsURI="http://purl.org/coar/access_right/${code}">${label}</datacite:rights>`);
      expect(xml).not.toContain('oaire:file');
      expect(xml).not.toContain('bitstreams');
    }
    expect(await ask('verb=ListRecords&metadataPrefix=oai_openaire')).not.toContain(`bitstreams/${id(103)}`);
  });

  it('Loại COAR theo kiểu tài liệu, tập dữ liệu là dataset, mặc định other', async () => {
    expect(record(await ask(GET('7')))).toContain('<oaire:resourceType resourceTypeGeneral="dataset" uri="http://purl.org/coar/resource_type/c_ddb1">dataset</oaire:resourceType>');
    expect(record(await ask(GET('3')))).toContain('uri="http://purl.org/coar/resource_type/c_6501">journal article<');
    expect(record(await ask(GET('5')))).toContain('uri="http://purl.org/coar/resource_type/c_e059">learning object<');
    expect(record(await ask(GET('8')))).toContain('uri="http://purl.org/coar/resource_type/c_1843">other<');
  });

  it('Không có tác giả hay năm: vẫn đủ trường bắt buộc', async () => {
    const xml = record(await ask(GET('8')));
    expect(xml).toContain('<datacite:creatorName>Không rõ tác giả</datacite:creatorName>');
    expect(xml).toContain('<datacite:date dateType="Issued">2026-01-01</datacite:date>');
  });

  it('Bản đã gỡ: status deleted, không có metadata', async () => {
    const xml = record(await ask(GET('6')));
    expect(xml).toContain('<header status="deleted">');
    expect(xml).not.toContain('<metadata>');
  });

  it('oai_dc không đổi: không có phần tử COAR, loại vẫn là chữ cũ', async () => {
    const xml = record(await ask(GET('1', 'oai_dc')));
    expect(xml).toContain('<dc:type>Book</dc:type>');
    expect(xml).not.toContain('coar');
  });

  it('Trường khác không thấy tài liệu', async () => {
    expect(await ask(GET('1'), `kho.${other.host}`)).toContain('<error code="idDoesNotExist">');
  });
});

describe('resumptionToken', () => {
  it('Token cũ (sáu phần tử, không tiền tố) vẫn đọc được và là oai_dc', () => {
    const old = Buffer.from(JSON.stringify([null, null, null, '2026-03-01T10:00:00.654321Z', OPEN, 1])).toString('base64url');
    expect(readToken(old)).toMatchObject({ cursor: 1 });
    expect(readToken(old).prefix ?? 'oai_dc').toBe('oai_dc');
    // Token mới của oai_dc giữ nguyên định dạng cũ.
    expect(tokenOf({ from: null, until: null, set: null, after: { at: '2026-03-01T10:00:00.654321Z', id: OPEN }, cursor: 1, prefix: 'oai_dc' })).toBe(old);
  });

  it('Token oai_openaire mang tiền tố: trang sau cùng định dạng', async () => {
    const token = tokenOf({ from: null, until: null, set: null, after: { at: '2026-01-01T00:02:00.000000Z', id: EMBARGO }, cursor: 2, prefix: 'oai_openaire' });
    expect(readToken(token).prefix).toBe('oai_openaire');
    const body = await ask(`verb=ListRecords&resumptionToken=${token}`);
    valid(body);
    expect(body).toContain('<oaire:resource ');
    expect(body).not.toContain('<oai_dc:dc');
    expect(body.match(/<record>/g)).toHaveLength(6);
    const old = Buffer.from(JSON.stringify([null, null, null, '2026-01-01T00:02:00.000000Z', EMBARGO, 2])).toString('base64url');
    const dc = await ask(`verb=ListRecords&resumptionToken=${old}`);
    valid(dc);
    expect(dc).toContain('<oai_dc:dc ');
  });

  it('Token có tiền tố lạ hoặc sai kiểu bị từ chối', async () => {
    for (const bad of ['marc21', 5, ['x']]) {
      const token = Buffer.from(JSON.stringify([null, null, null, '2026-01-01T00:02:00.000000Z', EMBARGO, 2, bad])).toString('base64url');
      expect(await ask(`verb=ListRecords&resumptionToken=${token}`)).toContain('<error code="badResumptionToken">');
    }
  });
});
