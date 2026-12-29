import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { type ReasonCode } from '../src/modules/access/decide.js';
import { type AccessState, COAR_ACCESS, EU_REPO_ACCESS, stateOf } from '../src/modules/access/public/rights.js';
import { createSchool, type School } from './schools.js';

// Trạng thái truy cập và giấy phép công bố (docs/dac-ta/repo-chuan.md, mục 3.1 và 3.5), với PostgreSQL thật.
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let lan: { token: string }; // biên mục toàn trường A
let branch: { token: string }; // chỉ ở một cơ sở
let reader: { token: string };

const ALL: Record<ReasonCode, AccessState> = {
  ok: 'open', embargo: 'embargoed',
  sign_in: 'restricted', not_member: 'restricted', affiliation: 'restricted', course: 'restricted', offsite: 'restricted',
  no_copies: 'restricted', no_download: 'restricted', licence_expired: 'restricted', licence_not_started: 'restricted',
  closed: 'metadata_only', withdrawn: 'metadata_only',
};

interface Setup { level?: string; embargo?: string; from?: string; until?: string; onsite?: boolean; file?: boolean; policy?: boolean; label?: string }
async function add(school: School, title: string, files: Setup[] = [], visibility = 'public'): Promise<string> {
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, 'book', $2, $3, now()) RETURNING id`, [school.id, title, visibility]);
  const instanceId: string = rows[0].id;
  for (const [i, { level = 'open', embargo, from = '2000-01-01', until, onsite = false, file = true, policy = true, label = `Tệp ${i + 1}` }] of files.entries()) {
    const object = (await admin.query(`INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, $3) RETURNING id`, [school.id, instanceId, label])).rows[0].id;
    if (policy) {
      const licence = (await admin.query(
        `INSERT INTO access.licence (tenant_id, name, basis, valid) VALUES ($1, $2, 'author_grant', daterange($3::date, $4::date)) RETURNING id`,
        [school.id, `Giấy phép ${label}`, from, until ?? null])).rows[0].id;
      await admin.query(
        `INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, embargo_until, onsite_only) VALUES ($1, $2, $3, $4, $5, $6)`,
        [school.id, object, licence, level, embargo ?? null, onsite]);
    }
    if (file) {
      await admin.query(
        `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
         VALUES ($1, $2::uuid, 1, 'reading', $2::text || '/1', 'application/pdf', 1, sha256('x'), 'clean')`, [school.id, object]);
    }
  }
  return instanceId;
}
const rights = (school: School, id: string) => app.inject({ url: `/v1/instances/${id}/rights`, headers: { host: school.host } });
const status = async (school: School, id: string) => {
  const reply = await rights(school, id);
  expect(reply.statusCode, reply.body).toBe(200);
  return reply.json();
};

async function person(school: School, client: string, role: string | null, libraryId: string | null = null) {
  const sub = randomUUID();
  const { rows } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người thử') RETURNING id`, [school.id, sub]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, rows[0].id, role, libraryId]);
  return { token: await idp.accessToken(sub, client) };
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  [a, b] = [await createSchool(admin, 'rta'), await createSchool(admin, 'rtb')];
  idp = await TestIdp.start({});
  for (const [school, prefix] of [[a, 'ra'], [b, 'rb']] as const) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `${prefix}-web`, admin_client_id: `${prefix}-admin`, code_claim: 'student_code' }]);
  }
  const library = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`, [a.id])).rows[0].id;
  lan = await person(a, 'ra-admin', 'cataloger');
  branch = await person(a, 'ra-admin', 'cataloger', library);
  reader = await person(a, 'ra-web', null);
  process.env.DATABASE_URL = inject('appUrl');
  process.env.DATABASE_POOL_MAX = '6';
  process.env.ALLOW_HTTP = '1';
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await Promise.all([admin?.end(), idp?.stop()]);
});

describe('Bảng trạng thái', () => {
  it('Mọi lý do của decide() có đúng một trạng thái, theo bảng 3.1', () => {
    for (const [reason, state] of Object.entries(ALL)) expect(stateOf(reason as ReasonCode), reason).toBe(state);
  });
  it('Mỗi trạng thái có mã COAR và info:eu-repo riêng', () => {
    expect(COAR_ACCESS).toEqual({
      open: 'http://purl.org/coar/access_right/c_abf2', embargoed: 'http://purl.org/coar/access_right/c_f1cf',
      restricted: 'http://purl.org/coar/access_right/c_16ec', metadata_only: 'http://purl.org/coar/access_right/c_14cb',
    });
    expect(Object.values(EU_REPO_ACCESS)).toEqual([
      'info:eu-repo/semantics/openAccess', 'info:eu-repo/semantics/embargoedAccess', 'info:eu-repo/semantics/restrictedAccess', 'info:eu-repo/semantics/closedAccess',
    ]);
  });
});

describe('GET /v1/instances/{id}/rights', () => {
  it('Mỗi lý do khách chạm tới cho đúng trạng thái', async () => {
    const cases: [string, Setup, AccessState][] = [
      ['ok', { level: 'open' }, 'open'],
      ['embargo', { level: 'open', embargo: '2999-01-01' }, 'embargoed'],
      ['sign_in', { level: 'read_online' }, 'restricted'],
      ['offsite', { level: 'open', onsite: true }, 'restricted'],
      ['licence_expired', { level: 'open', from: '2000-01-01', until: '2001-01-01' }, 'restricted'],
      ['licence_not_started', { level: 'open', from: '2999-01-01' }, 'restricted'],
      ['closed vì mức đóng', { level: 'closed' }, 'metadata_only'],
      ['closed vì chưa có chính sách', { policy: false }, 'metadata_only'],
      ['closed vì chưa có tệp sạch', { file: false }, 'metadata_only'],
    ];
    for (const [name, setup, expected] of cases) {
      const body = await status(a, await add(a, name, [setup]));
      expect(body.status, name).toBe(expected);
      expect(body.files, name).toHaveLength(1);
      expect(body.requestable).toBe(false);
    }
  });

  it('Giới hạn nhóm hay học phần thì khách chỉ thấy là hạn chế', async () => {
    const id = await add(a, 'Giới hạn nhóm', [{ level: 'open' }]);
    await admin.query(`UPDATE access.policy SET affiliations = ARRAY['lecturer'] WHERE digital_object_id IN (SELECT id FROM repository.digital_object WHERE instance_id = $1)`, [id]);
    expect((await status(a, id)).status).toBe('restricted');
  });

  it('Embargo: có ngày kết thúc, và hôm nay do máy chủ báo', async () => {
    const body = await status(a, await add(a, 'Chờ mở', [{ level: 'read_online', embargo: '2999-05-06' }]));
    expect(body).toMatchObject({ status: 'embargoed', embargoUntil: '2999-05-06', files: [{ status: 'embargoed', embargoUntil: '2999-05-06' }] });
    expect(body.today).toMatch(/^\d{4}-\d\d-\d\d$/);
    // Hết hạn embargo thì tự mở, không cần ai sửa gì.
    const over = await status(a, await add(a, 'Hết chờ', [{ level: 'open', embargo: '2000-05-06' }]));
    expect(over).toMatchObject({ status: 'open', embargoUntil: null });
  });

  it('Nhiều tệp: tài liệu lấy trạng thái mở nhất, từng tệp vẫn riêng', async () => {
    const body = await status(a, await add(a, 'Nhiều tệp', [
      { level: 'closed', label: 'Phụ lục' }, { level: 'read_online', label: 'Chương 1' }, { level: 'open', embargo: '2998-01-01', label: 'Chương 2' }, { level: 'open', embargo: '2999-01-01', label: 'Chương 3' },
    ]));
    expect(body.status).toBe('embargoed');
    expect(body.embargoUntil).toBe('2998-01-01'); // ngày mở sớm nhất
    expect(body.files.map((file: { label: string; status: string }) => [file.label, file.status])).toEqual([
      ['Phụ lục', 'metadata_only'], ['Chương 1', 'restricted'], ['Chương 2', 'embargoed'], ['Chương 3', 'embargoed'],
    ]);
    const open = await status(a, await add(a, 'Một tệp mở', [{ level: 'closed' }, { level: 'open' }]));
    expect(open.status).toBe('open');
  });

  it('Không có tệp nào thì chỉ có thông tin mô tả', async () => {
    expect(await status(a, await add(a, 'Sách in', []))).toMatchObject({ status: 'metadata_only', files: [], embargoUntil: null });
  });

  it('Giấy phép: tên, căn cứ, địa chỉ, câu bản quyền; chưa khai thì null chứ không đoán', async () => {
    const id = await add(a, 'Có giấy phép', [{ level: 'open', label: 'Toàn văn' }, { level: 'open', label: 'Phụ lục' }]);
    const [licence] = (await admin.query(
      `SELECT l.id FROM access.licence l JOIN access.policy p ON (p.tenant_id, p.licence_id) = (l.tenant_id, l.id)
         JOIN repository.digital_object o ON (o.tenant_id, o.id) = (p.tenant_id, p.digital_object_id) WHERE o.instance_id = $1 AND o.label = 'Toàn văn'`, [id])).rows;
    await admin.query(`INSERT INTO access.licence_rights (tenant_id, licence_id, rights_uri, statement, holder) VALUES ($1, $2, 'https://creativecommons.org/licenses/by-nc/4.0/', '{"vi":"Bản quyền thuộc tác giả."}', 'Tác giả')`, [a.id, licence.id]);
    const body = await status(a, id);
    const [full, annex] = body.files;
    expect(full.licence).toEqual({
      name: 'Giấy phép Toàn văn', basis: 'author_grant', rightsUri: 'https://creativecommons.org/licenses/by-nc/4.0/',
      statement: { vi: 'Bản quyền thuộc tác giả.' }, holder: 'Tác giả', allowDownload: false, allowPrint: false,
    });
    expect(annex.licence).toMatchObject({ name: 'Giấy phép Phụ lục', rightsUri: null, statement: null, holder: null });
    // Không lộ mã tài liệu số hay khoá lưu trữ.
    expect(JSON.stringify(body)).not.toMatch(/storage|objectId|storage_key/);
  });

  it('Không công khai, đã gỡ, không tồn tại hay của trường khác đều 404 như nhau', async () => {
    const draft = await add(a, 'Nháp', [{ level: 'open' }], 'staff');
    const gone = await add(a, 'Đã gỡ', [{ level: 'open' }], 'withdrawn');
    const mine = await add(a, 'Của trường A', [{ level: 'open' }]);
    const replies = [await rights(a, draft), await rights(a, gone), await rights(a, randomUUID()), await rights(b, mine)];
    // Thân lỗi có traceId riêng mỗi lần gọi: bỏ đi rồi mới so.
    const body = (reply: { body: string }) => reply.body.replace(/"traceId":"[0-9a-f]+"/, '"traceId":""');
    for (const reply of replies) expect([reply.statusCode, body(reply)]).toEqual([404, body(replies[0]!)]);
  });
});

describe('Nhập giấy phép của thủ thư', () => {
  const put = (token: string, object: string, body: object, school = a) =>
    app.inject({ method: 'PUT', url: `/v1/cataloging/digital-objects/${object}/licence-rights`, headers: { host: school.host, authorization: `Bearer ${token}` }, payload: body });
  const get = (token: string, object: string) => app.inject({ url: `/v1/cataloging/digital-objects/${object}/licence-rights`, headers: { host: a.host, authorization: `Bearer ${token}` } });
  const objectOf = async (instance: string) => (await admin.query('SELECT id FROM repository.digital_object WHERE instance_id = $1', [instance])).rows[0].id as string;

  it('Lưu rồi hiện ra ở trang tài liệu; xoá hết thì dòng thông tin biến mất', async () => {
    const id = await add(a, 'Khai giấy phép', [{ level: 'open' }]);
    const object = await objectOf(id);
    expect((await get(lan.token, object)).json()).toEqual({ rightsUri: '', statement: '', sharedWith: 0 });
    const saved = await put(lan.token, object, { rightsUri: ' https://creativecommons.org/licenses/by/4.0/ ', statement: 'Bản quyền thuộc tác giả.' });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({ rightsUri: 'https://creativecommons.org/licenses/by/4.0/', statement: 'Bản quyền thuộc tác giả.', sharedWith: 0 });
    expect((await status(a, id)).files[0].licence).toMatchObject({ rightsUri: 'https://creativecommons.org/licenses/by/4.0/', statement: { vi: 'Bản quyền thuộc tác giả.' } });
    expect((await admin.query(`SELECT detail FROM platform.audit_log WHERE action = 'access.licence_rights.update' AND resource = $1`, [id])).rows).toHaveLength(1);

    expect((await put(lan.token, object, { rightsUri: '', statement: '' })).statusCode).toBe(200);
    expect((await status(a, id)).files[0].licence).toMatchObject({ rightsUri: null, statement: null });
  });

  it('Địa chỉ sai bị từ chối và báo đúng ô', async () => {
    const object = await objectOf(await add(a, 'Địa chỉ sai', [{ level: 'open' }]));
    for (const bad of ['creativecommons.org', 'javascript:alert(1)', 'ftp://x.example/a', 'https://a b', `https://x.example/${'a'.repeat(600)}`]) {
      const reply = await put(lan.token, object, { rightsUri: bad, statement: '' });
      expect([reply.statusCode, Object.keys(reply.json().fields ?? {})], bad).toEqual([422, ['rightsUri']]);
    }
    expect((await put(lan.token, object, { rightsUri: '', statement: 'x'.repeat(2001) })).json().fields).toHaveProperty('statement');
  });

  it('Chưa đặt quyền đọc thì chưa khai được; tài liệu lạ thì 404', async () => {
    const object = await objectOf(await add(a, 'Chưa có chính sách', [{ policy: false }]));
    expect((await put(lan.token, object, { rightsUri: 'https://x.example/', statement: '' })).statusCode).toBe(422);
    expect((await put(lan.token, randomUUID(), {})).statusCode).toBe(404);
  });

  it('Chỉ biên mục toàn trường, và chỉ trong trường mình', async () => {
    const object = await objectOf(await add(a, 'Phân quyền', [{ level: 'open' }]));
    const body = { rightsUri: 'https://x.example/', statement: '' };
    expect((await put(branch.token, object, body)).statusCode).toBe(403); // chỉ một cơ sở
    expect((await put(reader.token, object, body)).statusCode).toBe(403); // bạn đọc
    expect((await app.inject({ method: 'PUT', url: `/v1/cataloging/digital-objects/${object}/licence-rights`, headers: { host: a.host }, payload: body })).statusCode).toBe(401);
    expect((await put(lan.token, object, body, b)).statusCode).toBeGreaterThanOrEqual(401); // token của trường A, tên miền trường B
    expect((await admin.query('SELECT 1 FROM access.licence_rights WHERE tenant_id = $1', [b.id])).rows).toHaveLength(0);
  });

  it('Câu bản quyền ngôn ngữ khác và chủ sở hữu đã khai không bị mất khi sửa tiếng Việt', async () => {
    const id = await add(a, 'Giữ phần khác', [{ level: 'open' }]);
    const object = await objectOf(id);
    await put(lan.token, object, { rightsUri: '', statement: 'Tiếng Việt' });
    await admin.query(`UPDATE access.licence_rights SET statement = statement || '{"en":"English"}', holder = 'Nhà xuất bản' WHERE tenant_id = $1`, [a.id]);
    await put(lan.token, object, { rightsUri: '', statement: 'Tiếng Việt mới' });
    expect((await status(a, id)).files[0].licence).toMatchObject({ statement: { vi: 'Tiếng Việt mới', en: 'English' }, holder: 'Nhà xuất bản' });
    await put(lan.token, object, { rightsUri: '', statement: '' });
    expect((await status(a, id)).files[0].licence).toMatchObject({ statement: { en: 'English' }, holder: 'Nhà xuất bản' });
  });

  it('Giấy phép dùng chung bị tách khi đổi quyền đọc thì bản sao vẫn giữ địa chỉ và câu bản quyền', async () => {
    const id = await add(a, 'Dùng chung', [{ level: 'open', label: 'Một' }, { level: 'open', label: 'Hai' }]);
    const [one, two] = (await admin.query('SELECT id FROM repository.digital_object WHERE instance_id = $1 ORDER BY label DESC', [id])).rows.map((row) => row.id as string);
    await admin.query(
      `UPDATE access.policy SET licence_id = (SELECT licence_id FROM access.policy WHERE digital_object_id = $1) WHERE digital_object_id = $2`, [one, two]);
    expect((await put(lan.token, one!, { rightsUri: 'https://creativecommons.org/licenses/by/4.0/', statement: 'Của tác giả' })).json().sharedWith).toBe(1);
    const policy = (await admin.query('SELECT version FROM access.policy WHERE digital_object_id = $1', [one])).rows[0];
    const changed = await app.inject({
      method: 'PUT', url: `/v1/cataloging/digital-objects/${one}/policy`, headers: { host: a.host, authorization: `Bearer ${lan.token}` },
      payload: { version: policy.version, oldLabel: 'Một', label: 'Một', policy: { level: 'open', licenceName: 'Giấy phép mới', basis: 'open_licence', validFrom: '2000-01-01' } },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const licences = (await admin.query(
      `SELECT p.licence_id, r.rights_uri, r.statement ->> 'vi' AS statement FROM access.policy p
         LEFT JOIN access.licence_rights r ON (r.tenant_id, r.licence_id) = (p.tenant_id, p.licence_id)
        WHERE p.digital_object_id = ANY ($1::uuid[])`, [[one, two]])).rows;
    expect(new Set(licences.map((row) => row.licence_id)).size).toBe(2);
    for (const row of licences) expect(row).toMatchObject({ rights_uri: 'https://creativecommons.org/licenses/by/4.0/', statement: 'Của tác giả' });
  });
});
