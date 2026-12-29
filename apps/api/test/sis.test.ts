// Đồng bộ Quản lý đào tạo, clearance.changed và readinglist.updated (docs/dac-ta/sis.md).
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/database.js';
import { CourseSync } from '../src/modules/course/sync.js';
import { Relay } from '../src/modules/events/relay.js';
import { ClearanceWatch } from '../src/modules/sis/clearance.js';
import { FolderFeed } from '../src/modules/sis/folder-feed.js';
import { PeopleSync } from '../src/modules/sis/people.js';
import { readPeople } from '../src/modules/sis/people-csv.js';
import { SisSync } from '../src/modules/sis/sync.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

const drop = mkdtempSync(join(tmpdir(), 'unilib-sis-'));
const never = new AbortController().signal;
const HEADER = 'ma_so,ho_ten,loai,khoa,email,trang_thai,tu_ngay,den_ngay';
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let schools = 0;
let s: School; // mỗi bài thử một trường mới, vì cầu dao và danh sách đầy đủ tính trên cả trường
let token: string;
let today: string;

const csv = (...rows: string[]) => Buffer.from([HEADER, ...rows].join('\r\n'));
const as = <T>(job: () => Promise<T>, school = s) => app.get(TenantContext).run(school, job);
const day = (offset: number) => new Date(Date.parse(today) + offset * 86_400_000).toISOString().slice(0, 10);
const many = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `SV${1000 + from + i},Người ${from + i},dai_hoc,CNTT,,,,`);

async function call(method: 'GET' | 'POST', path: string, payload?: object, bearer = token) {
  const reply = await app.inject({
    method, url: `/v1/sis/${path}`, ...(payload && { payload }),
    headers: { host: s.host, authorization: `Bearer ${bearer}`, ...(Buffer.isBuffer(payload) && { 'content-type': 'application/octet-stream' }) },
  });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null, text: reply.body };
}
/** Xem trước rồi nhập đúng tệp đó. */
async function load(file: Buffer, { complete = false, confirm = false } = {}) {
  const full = complete ? '&complete=1' : '';
  const preview = await call('POST', `people/preview?x=1${full}`, file);
  expect(preview.status, preview.text).toBe(200);
  const run = await call('POST', `people?digest=${preview.body.digest}&name=nguoi.csv${full}${confirm ? '&confirm=1' : ''}`, file);
  return { preview: preview.body, run };
}
const person = async (code: string) =>
  (await admin.query('SELECT id, full_name, email, status, source FROM iam.person WHERE tenant_id = $1 AND external_id = $2', [s.id, code])).rows[0];
const ranges = async (code: string) =>
  (await admin.query(
    `SELECT a.kind, a.org_unit AS unit, lower(a.valid)::text AS from, upper(a.valid)::text AS until FROM iam.affiliation a JOIN iam.person p ON p.id = a.person_id
      WHERE p.tenant_id = $1 AND p.external_id = $2 ORDER BY a.kind, a.org_unit, a.valid`, [s.id, code])).rows;
const runs = async () => (await admin.query('SELECT * FROM sis.run WHERE tenant_id = $1 ORDER BY id', [s.id])).rows;
const outbox = async (type: string) =>
  (await admin.query('SELECT subject, data FROM platform.outbox WHERE tenant_id = $1 AND type = $2 ORDER BY id', [s.id, `vn.edu.unilib.${type}.v1`])).rows;
const relay = () => as(async () => {
  while (await app.get(Relay, { strict: false }).run(never));
});

async function staff(...roles: string[]): Promise<string> {
  const sub = randomUUID();
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name, source) VALUES ($1, $2, $3, 'Người quản lý', 'local') RETURNING id`,
    [s.id, `CB${randomBytes(4).toString('hex')}`, sub]);
  for (const role of roles) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [s.id, id, role]);
  return idp.accessToken(sub, 'admin');
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  today = (await admin.query(`SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS d`)).rows[0].d;
  idp = await TestIdp.start({});
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '8', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
beforeEach(async () => {
  s = await createSchool(admin, `sis${schools++}`);
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
    s.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  token = await staff('sis_admin');
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  rmSync(drop, { recursive: true });
});

describe('Tệp người học, cán bộ', () => {
  it('Người đã xoá danh tính không được tạo lại hồ sơ từ tệp (docs/dac-ta/phap-ly-vn.md, mục 3.3)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'unilib-privacy-'));
    writeFileSync(join(dir, 'privacy-key'), 'khoa-thu-nghiem-rat-dai-khong-xoay-0123456789');
    const before = process.env.SECRETS_DIR;
    process.env.SECRETS_DIR = dir;
    try {
      const { identityHash } = await import('../src/modules/privacy/public/erased.js');
      await admin.query(`INSERT INTO privacy.erased_identity (tenant_id, code_hash) VALUES ($1, $2)`, [s.id, await identityHash('code', 'SV88')]);
      const { preview } = await load(csv('SV88,Đã xoá,dai_hoc,CNTT,,,,', 'SV89,Còn học,dai_hoc,CNTT,,,,'));
      expect(preview.lines.map((l: { status: string }) => l.status)).toEqual(['skip', 'new']);
      expect(await person('SV88')).toBeUndefined();
      expect(await person('SV89')).toBeDefined();
    } finally {
      if (before === undefined) delete process.env.SECRETS_DIR; else process.env.SECRETS_DIR = before;
      rmSync(dir, { recursive: true });
    }
  });

  it('Xem trước không ghi gì; lỗi gắn với dòng; nhập lại cùng tệp không đổi gì', async () => {
    const file = csv(
      'SV10,Lê Thị Mười,dai_hoc,CNTT,MUOI@truong.example,,07/09/2025,30/06/2029',
      'CB20,Trần Văn Hai,Giảng viên,CNTT,,dang_lam_viec,,',
      'SV30,Phạm Ba,khong_ro,,sai-email,la,2026-13-01,',
      'SV40,Đỗ Bốn,cuu_sinh_vien,,,tot_nghiep,,',
    );
    const preview = await call('POST', 'people/preview', file);
    expect(preview.body.summary).toMatchObject({ new: 2, error: 1, skip: 1, stopped: 0 });
    expect(preview.body.lines[0]).toMatchObject({ line: 4, status: 'error' });
    expect(preview.body.lines[0].errors).toHaveLength(4);
    expect(await person('SV10')).toBeUndefined();

    const { run } = await load(file);
    expect(run.status, run.text).toBe(201);
    expect(await person('SV10')).toMatchObject({ full_name: 'Lê Thị Mười', email: 'muoi@truong.example', status: 'active', source: 'sis' });
    expect(await ranges('SV10')).toEqual([{ kind: 'undergraduate', unit: 'CNTT', from: '2025-09-07', until: '2029-07-01' }]);
    expect(await ranges('CB20')).toEqual([{ kind: 'lecturer', unit: 'CNTT', from: today, until: null }]);
    expect(await person('SV40')).toBeUndefined(); // đã nghỉ, chưa từng có hồ sơ
    const again = await load(file);
    expect(again.preview.summary).toMatchObject({ new: 0, update: 0, same: 2 });
    expect(await ranges('SV10')).toHaveLength(1);
    expect((await call('GET', 'runs')).body.runs).toMatchObject([
      { kind: 'people', source: 'upload', name: 'nguoi.csv', status: 'done', by: 'Người quản lý', problems: [expect.stringContaining('Dòng 4')] }, { status: 'done' }]);
  });

  it('Từ chối cả tệp khi thiếu cột, trống, đổi sau khi xem trước, hay đổi lựa chọn danh sách đầy đủ', async () => {
    expect((await call('POST', 'people/preview', Buffer.from('ma_so,ho_ten\nA,B'))).body.fields.file).toContain('loai');
    expect((await call('POST', 'people/preview', Buffer.from(HEADER))).body.fields.file).toBeTruthy();
    const { body: { digest } } = await call('POST', 'people/preview', csv('SV10,A,dai_hoc,,,,,'));
    expect((await call('POST', `people?digest=${digest}&name=x`, csv('SV10,B,dai_hoc,,,,,'))).status).toBe(422);
    expect((await call('POST', `people?digest=${digest}&name=x&complete=1`, csv('SV10,A,dai_hoc,,,,,'))).status).toBe(422);
    expect(await person('SV10')).toBeUndefined();
  });

  it('Chỉ vai trò sis_admin; trường khác không thấy lần đồng bộ của trường này', async () => {
    await load(csv('SV10,A,dai_hoc,,,,,'));
    expect((await call('GET', 'runs', undefined, await staff('tenant_admin', 'course_reserves', 'patron_records'))).status).toBe(403);
    s = await createSchool(admin, `sis${schools++}`);
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [s.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
    expect((await call('GET', 'runs', undefined, await staff('sis_admin'))).body.runs).toEqual([]);
  });

  it('Nghỉ học: khoá hồ sơ, kết thúc tư cách hôm nay, giữ tư cách khách; quay lại thì mở khoảng mới, không đè lịch sử', async () => {
    await load(csv('SV10,Mười,dai_hoc,CNTT,,,2022-09-05,'));
    const { id } = await person('SV10');
    await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, 'guest', '[2020-01-01,)')`, [s.id, id]);
    const { preview } = await load(csv('SV10,Mười,dai_hoc,CNTT,,thoi_hoc,,'));
    expect(preview.summary).toMatchObject({ update: 1, stopped: 1 });
    expect(preview.lines[0].warnings).toContain('Sẽ ngừng hoạt động');
    expect((await person('SV10')).status).toBe('departed');
    expect(await ranges('SV10')).toEqual([
      { kind: 'guest', unit: null, from: '2020-01-01', until: null }, { kind: 'undergraduate', unit: 'CNTT', from: '2022-09-05', until: today }]);

    // Cùng ngày bắt đầu như cũ: khoảng mới nối tiếp khoảng cũ thay vì chồng lên nó. Nhập hai lần vẫn vậy.
    for (let i = 0; i < 2; i++) expect((await load(csv('SV10,Mười,dai_hoc,CNTT,,,2022-09-05,'))).run.status).toBe(201);
    expect((await person('SV10')).status).toBe('active');
    expect((await ranges('SV10')).slice(1)).toEqual([
      { kind: 'undergraduate', unit: 'CNTT', from: '2022-09-05', until: today }, { kind: 'undergraduate', unit: 'CNTT', from: today, until: null }]);
  });

  it('Nhiều tư cách: học tiếp cao học thì vẫn hoạt động; chuyển khoa; bảo lưu giữ tư cách; tư cách chưa bắt đầu bị rút thì xoá', async () => {
    await load(csv('SV10,Mười,dai_hoc,CNTT,,,2022-09-05,', 'SV10,Mười,sau_dai_hoc,CNTT,,,' + `${day(30)},`));
    await load(csv('SV10,Mười,dai_hoc,CNTT,,tot_nghiep,,', 'SV10,Mười,sau_dai_hoc,TOAN,,,,'));
    expect((await person('SV10')).status).toBe('active');
    expect(await ranges('SV10')).toEqual([
      { kind: 'postgraduate', unit: 'TOAN', from: today, until: null }, { kind: 'undergraduate', unit: 'CNTT', from: '2022-09-05', until: today }]);
    await load(csv('SV10,Mười,sau_dai_hoc,TOAN,,bao_luu,,'));
    expect((await person('SV10')).status).toBe('suspended');
    // Dòng còn học bị lỗi, chỉ dòng đã tốt nghiệp đọc được: không suy ra là người này đã nghỉ.
    const { preview } = await load(csv('SV10,Mười,dai_hoc,CNTT,,tot_nghiep,,', 'SV10,Mười,khong_ro,TOAN,,,,'));
    expect(preview.summary).toMatchObject({ skip: 1, error: 1, stopped: 0 });
    expect((await person('SV10')).status).toBe('suspended');
    expect((await ranges('SV10'))[0]).toMatchObject({ unit: 'TOAN', until: null });
  });

  it('Không đụng hồ sơ thư viện, nhân sự hay đã xoá danh tính; email của người khác không bị lấy', async () => {
    for (const [code, source] of [['L1', 'local'], ['H1', 'hr']]) {
      await admin.query(`INSERT INTO iam.person (tenant_id, external_id, full_name, source, email) VALUES ($1, $2, 'Gốc', $3, lower($2) || '@truong.example')`, [s.id, code, source]);
    }
    const { preview, run } = await load(csv('L1,Đổi,dai_hoc,,,thoi_hoc,,', 'H1,Đổi,can_bo,,,,,', 'SV10,Mười,dai_hoc,,l1@truong.example,,,', 'SV11,Một,dai_hoc,,m@truong.example,,,', 'SV12,Hai,dai_hoc,,m@truong.example,,,'));
    expect(run.status, run.text).toBe(201);
    expect(preview.summary).toMatchObject({ skip: 2, new: 3, stopped: 0 });
    expect(await person('L1')).toMatchObject({ full_name: 'Gốc', status: 'active' });
    expect(await ranges('H1')).toEqual([]);
    expect((await person('SV10')).email).toBeNull();
    expect([(await person('SV11')).email, (await person('SV12')).email]).toEqual(['m@truong.example', null]);
    await load(csv('SV11,Một,dai_hoc,,,,,')); // ô email trống: giữ email đang có
    expect((await person('SV11')).email).toBe('m@truong.example');
  });

  it('Danh sách đầy đủ không khoá hồ sơ Quản lý đào tạo chưa từng gửi, ví dụ người quản trị thêm tay', async () => {
    expect((await load(csv('SV10,A,dai_hoc,,,,,'), { complete: true })).preview.summary).toMatchObject({ new: 1, absent: 0 });
    expect((await person('SV1')).status).toBe('active');
    // Đã có trong một lần gửi thì từ đó theo Quản lý đào tạo.
    await load(csv('SV1,Bạn đọc,dai_hoc,,,,,'));
    expect((await load(csv('SV10,A,dai_hoc,,,,,'), { complete: true })).run.status).toBe(201);
    expect((await person('SV1')).status).toBe('departed');
  });

  it('Danh sách đầy đủ: người vắng mặt ngừng hoạt động, trừ người có mặt ở dòng lỗi; quá 5% thì phải xác nhận', async () => {
    await load(csv(...many(40), 'SV1,Bạn đọc,dai_hoc,,,,,'));
    const ok = await load(csv(...many(39), 'SV1,Bạn đọc,loai_la,,,,,'), { complete: true });
    expect(ok.preview.summary).toMatchObject({ absent: 1, stopped: 1, active: 41, error: 1 });
    expect(ok.run.status, ok.run.text).toBe(201);
    expect((await person('SV1040')).status).toBe('departed');
    expect((await person('SV1')).status).toBe('active');

    const half = csv(...many(20), 'SV1,Bạn đọc,dai_hoc,,,,,');
    const blocked = await load(half, { complete: true });
    expect(blocked.preview).toMatchObject({ needsConfirm: true, stopped: expect.arrayContaining(['SV1021 Người 21']) });
    expect(blocked.run).toMatchObject({ status: 409, body: { code: 'confirm' } });
    expect((await person('SV1021')).status).toBe('active');
    // Cùng tệp nhưng không phải danh sách đầy đủ: không ai bị khoá.
    expect((await load(half)).preview.summary.stopped).toBe(0);
    expect((await load(half, { complete: true, confirm: true })).run.status).toBe(201);
    expect((await person('SV1021')).status).toBe('departed');
    expect((await person('SV1020')).status).toBe('active');
  });
});

describe('Thư mục nhận tệp', () => {
  const put = (name: string, data: string | Buffer) => {
    mkdirSync(join(drop, s.slug), { recursive: true });
    writeFileSync(join(drop, s.slug, name), data);
  };
  /** settleMs âm: không chờ tệp nguội. */
  const poll = (settleMs = -1000) => as(() =>
    new SisSync(app.get(Database), new FolderFeed(drop, app.get(TenantContext), settleMs), app.get(PeopleSync, { strict: false }), app.get(CourseSync, { strict: false })).poll(never));
  const SECTIONS = 'ma_hoc_phan,ten_hoc_phan,ma_lop_hoc_phan,hoc_ky,tu_ngay,den_ngay\nMAT101,Giải tích,MAT101.1,2026-1,2026-09-01,2027-01-15';
  const ENROL = 'ma_lop_hoc_phan,ma_so,ho_ten\nMAT101.1,SV50,Năm Mươi';

  it('Áp người, lớp, danh sách lớp theo thứ tự; tệp không đổi thì không làm lại; tệp đang tải dở thì chờ', async () => {
    put('people.csv', csv('SV50,Năm Mươi,dai_hoc,CNTT,,,,'));
    put('sections.csv', SECTIONS);
    put('enrolments.csv', ENROL);
    await poll(60_000);
    expect(await runs()).toEqual([]);
    await poll();
    await poll();
    expect((await runs()).map(({ kind, status, source, created_by }) => [kind, status, source, created_by])).toEqual([
      ['people', 'done', 'folder', null], ['sections', 'done', 'folder', null], ['enrolments', 'done', 'folder', null]]);
    const { rows } = await admin.query(`SELECT p.external_id FROM course.enrolment e JOIN iam.person p ON p.id = e.person_id WHERE e.tenant_id = $1`, [s.id]);
    expect(rows).toEqual([{ external_id: 'SV50' }]);
    put('people.csv', csv('SV50,Tên Mới,dai_hoc,CNTT,,,,'));
    await poll();
    expect((await person('SV50')).full_name).toBe('Tên Mới');
  });

  it('Danh sách lớp tới trước tệp lớp: có tệp lớp rồi thì tự làm lại, đúng một lần', async () => {
    put('enrolments.csv', ENROL);
    await poll();
    expect((await runs())[0]).toMatchObject({ kind: 'enrolments', status: 'done', problems: [expect.stringContaining('Chưa có lớp')] });
    put('sections.csv', SECTIONS);
    await poll();
    await poll();
    expect((await runs()).map(({ kind, summary }) => [kind, summary.new])).toEqual([['enrolments', 0], ['sections', 1], ['enrolments', 1]]);
  });

  it('Cầu dao chặn: không ghi gì, chờ duyệt đúng bản đó; duyệt lại hay duyệt bản cũ thì bị từ chối', async () => {
    put('people-full.csv', csv(...many(40), 'SV1,Bạn đọc,dai_hoc,,,,,'));
    await poll();
    put('people-full.csv', csv(...many(10)));
    await poll();
    await poll();
    const { body: { runs: [blocked, ...rest] } } = await call('GET', 'runs');
    expect(rest).toHaveLength(1);
    expect(blocked).toMatchObject({ status: 'blocked', waiting: true, summary: { stopped: 31 } });
    expect(blocked.problems).toHaveLength(20);
    expect((await person('SV1030')).status).toBe('active');

    expect((await call('POST', `runs/${rest[0].id}/approve`)).status).toBe(404);
    expect((await call('POST', `runs/${blocked.id}/approve`)).status).toBe(200);
    expect((await call('POST', `runs/${blocked.id}/approve`)).status).toBe(409);
    await poll();
    await poll();
    expect((await person('SV1030')).status).toBe('departed');
    expect((await call('GET', 'runs')).body.runs.map((run: { status: string; waiting: boolean; approvedBy: string | null }) => [run.status, run.waiting, run.approvedBy]))
      .toEqual([['done', false, null], ['blocked', false, 'Người quản lý'], ['done', false, null]]);

    put('people-full.csv', csv('SV1001,Người 1,dai_hoc,CNTT,,,,'));
    await admin.query(`UPDATE iam.person SET status = 'active' WHERE tenant_id = $1 AND external_id LIKE 'SV1%'`, [s.id]);
    await poll();
    const old = (await runs()).at(-1);
    expect(old.status).toBe('blocked');
    put('people-full.csv', csv(...many(41)));
    await poll();
    expect((await call('POST', `runs/${old.id}/approve`)).status).toBe(409);
  });

  it('Tệp hỏng được ghi lại một lần rồi chờ bản mới; liên kết tới tệp khác không được đọc', async () => {
    put('people.csv', 'ma_so;ho_ten\nA;B');
    await poll();
    await poll();
    expect(await runs()).toMatchObject([{ status: 'failed', problems: [expect.stringContaining('Thiếu cột: loai')] }]);
    writeFileSync(join(drop, 'bi-mat'), 'x');
    symlinkSync(join(drop, 'bi-mat'), join(drop, s.slug, 'sections.csv'));
    await expect(poll()).rejects.toThrow('liên kết');
  });

  it('Hai worker cùng chạy thì mỗi bản chỉ áp một lần; xoá nhật ký cũ vẫn giữ dòng mới nhất', async () => {
    put('people.csv', csv(...many(300)));
    await Promise.all([poll(), poll(), poll()]);
    await poll();
    expect(await runs()).toHaveLength(1);
    put('people.csv', csv(...many(301)));
    await poll();
    await admin.query(`UPDATE sis.run SET created_at = now() - interval '100 days' WHERE tenant_id = $1`, [s.id]);
    await as(() => app.get(SisSync, { strict: false }).purge());
    expect(await runs()).toHaveLength(1);
    await poll();
    expect(await runs()).toHaveLength(1);
  });

  it('Chưa đặt SIS_DROP_DIR hay trường chưa có thư mục thì không làm gì', async () => {
    await poll();
    await as(() => app.get(SisSync, { strict: false }).poll(never));
    expect(await runs()).toEqual([]);
  });
});

describe('clearance.changed', () => {
  const fee = (id: string, amount: number) => admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES ($1, $2, $3, $4)`, [s.id, id, amount > 0 ? 'fine' : 'payment', amount]);
  const event = (type: string, personId: string) => admin.query(
    `INSERT INTO platform.outbox (tenant_id, type, subject, data) VALUES ($1, $2, 'loans/x', $3)`, [s.id, `vn.edu.unilib.${type}.v1`, { personId, personCode: 'SV1' }]);

  it('Chỉ phát khi chuyển giữa còn nợ và không nợ; hai worker không phát trùng', async () => {
    const { id } = await person('SV1');
    await fee(id, 5000);
    for (let i = 0; i < 4; i++) await event('fee.assessed', id);
    await Promise.all([relay(), relay(), relay()]);
    expect(await outbox('clearance.changed')).toEqual([{ subject: `patrons/${id}`, data: { personId: id, personCode: 'SV1', clear: false } }]);
    await fee(id, -2000);
    await event('fee.settled', id);
    await relay();
    expect(await outbox('clearance.changed')).toHaveLength(1);
    await fee(id, -3000);
    await event('fee.settled', id);
    await relay();
    expect((await outbox('clearance.changed')).map(({ data }) => data.clear)).toEqual([false, true]);
  });

  it('Người chưa có mã hoặc không còn hồ sơ thì bỏ qua', async () => {
    const { rows: [{ id }] } = await admin.query(`INSERT INTO iam.person (tenant_id, full_name, source) VALUES ($1, 'Khách', 'local') RETURNING id`, [s.id]);
    await event('loan.returned', id);
    await event('loan.returned', randomUUID());
    await relay();
    expect(await outbox('clearance.changed')).toEqual([]);
    expect((await admin.query('SELECT 1 FROM platform.outbox WHERE tenant_id = $1 AND published_at IS NULL', [s.id])).rowCount).toBe(0);
  });

  it('Hết nợ mà không có sự kiện nào (báo mất không thu phí): việc nền rà lại thì phát, và dừng khi hết người', async () => {
    const { id } = await person('SV1');
    await admin.query(`INSERT INTO sis.clearance_state (tenant_id, person_id, clear, checked_at) VALUES ($1, $2, false, now() - interval '25 hours')`, [s.id, id]);
    const watch = app.get(ClearanceWatch, { strict: false });
    expect(await as(() => watch.recheck())).toBe(1);
    expect(await as(() => watch.recheck())).toBe(0);
    expect((await outbox('clearance.changed')).map(({ data }) => data.clear)).toEqual([true]);
  });
});

describe('readinglist.updated', () => {
  const reserves = async (method: 'GET' | 'POST' | 'PUT', path: string, bearer: string, payload?: object) => {
    const reply = await app.inject({
      method, url: `/v1/course-reserves/${path}`, ...(payload && { payload }),
      headers: { host: s.host, authorization: `Bearer ${bearer}`, ...(Buffer.isBuffer(payload) && { 'content-type': 'application/octet-stream' }) },
    });
    expect(reply.statusCode, reply.body).toBeLessThan(300);
    return reply.json();
  };

  it('Phát khi nhập đề cương có thay đổi và khi thủ thư gắn, gỡ biểu ghi; chỉ kể tài liệu đã công bố', async () => {
    const thu = await staff('course_reserves');
    const nhap = async (kind: string, text: string) => {
      const file = Buffer.from(text);
      const { digest } = await reserves('POST', `imports/preview?kind=${kind}`, thu, file);
      return reserves('POST', `imports?kind=${kind}&digest=${digest}&name=x.csv`, thu, file);
    };
    await nhap('sections', 'ma_hoc_phan,ten_hoc_phan,ma_lop_hoc_phan,hoc_ky,tu_ngay,den_ngay\nMAT101,Giải tích,MAT101.1,2026-1,2026-09-01,2027-01-15');
    const readings = 'ma_hoc_phan,nhan_de\nMAT101,Một cuốn chưa có trong kho';
    await nhap('readings', readings);
    const { rows: [{ id: course }] } = await admin.query('SELECT id FROM course.course WHERE tenant_id = $1', [s.id]);
    expect(await outbox('readinglist.updated')).toEqual([{ subject: `courses/${course}`, data: { courseCode: 'MAT101', instanceIds: [] } }]);
    await nhap('readings', readings);
    expect(await outbox('readinglist.updated')).toHaveLength(1); // không có gì đổi

    const { rows: [{ id: item }] } = await admin.query('SELECT id FROM course.reading_item WHERE tenant_id = $1', [s.id]);
    await reserves('PUT', `items/${item}/match`, thu, { instanceId: s.instanceId });
    expect((await outbox('readinglist.updated')).at(-1)!.data).toEqual({ courseCode: 'MAT101', instanceIds: [s.instanceId] });
    await reserves('PUT', `items/${item}/match`, thu, { reject: s.instanceId });
    expect((await outbox('readinglist.updated')).at(-1)!.data.instanceIds).toEqual([]);
  });
});

it('Đọc tệp người học: 60.000 dòng là trần', () => {
  const rows = (n: number) => csv(...Array.from({ length: n }, (_, i) => `S${i},A,dai_hoc,,,,,`));
  expect(readPeople(rows(60_000)).lines).toHaveLength(60_000);
  expect(() => readPeople(rows(60_001))).toThrow('60.000');
});
