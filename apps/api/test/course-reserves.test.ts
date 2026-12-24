import { randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { readCsv } from '../src/modules/course/csv.js';
import { needed } from '../src/modules/course/reserves.js';
import { createSchool, type School } from './schools.js';

type Method = 'GET' | 'POST' | 'PUT';
interface User {
  readonly school: School;
  readonly token: string;
  readonly personId: string;
  readonly code: string;
}

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let thu: User; // thủ thư học liệu trường A
let other: User; // thủ thư học liệu trường B

const csv = (...rows: string[]) => Buffer.from(rows.join('\r\n'));
const tag = () => randomBytes(3).toString('hex').toUpperCase();
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function makeUser(school: School, client: string, roles: string[], code = `CB${tag()}`): Promise<User> {
  const sub = randomUUID();
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, external_id) DO UPDATE SET idp_subject = EXCLUDED.idp_subject RETURNING id`,
    [school.id, code, sub, `Người ${code}`],
  );
  for (const role of roles) {
    await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, rows[0].id, role]);
  }
  return { school, token: await idp.accessToken(sub, client), personId: rows[0].id, code };
}

async function call(user: User, method: Method, path: string, body?: object, base = '/v1/course-reserves/') {
  const reply = await app.inject({
    method,
    url: `${base}${path}`,
    headers: {
      host: user.school.host,
      authorization: `Bearer ${user.token}`,
      ...(Buffer.isBuffer(body) && { 'content-type': 'application/octet-stream' }),
    },
    ...(body && { payload: body }),
  });
  const json = /json/.test(String(reply.headers['content-type'])) ? reply.json() : null;
  return { status: reply.statusCode, body: json, text: reply.body, headers: reply.headers };
}

/** Xem trước rồi nhập đúng tệp đó. */
async function load(user: User, kind: string, file: Buffer, confirm = false) {
  const preview = await call(user, 'POST', `imports/preview?kind=${kind}`, file);
  expect(preview.status, preview.text).toBe(200);
  const run = await call(user, 'POST', `imports?kind=${kind}&digest=${preview.body.digest}&name=thu.csv${confirm ? '&confirm=1' : ''}`, file);
  return { preview: preview.body, run };
}

async function record(school: School, title: string, options: { isbn?: string; visibility?: string; copies?: number; author?: string } = {}) {
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at)
     VALUES ($1, 'textbook', $2, $3, CASE WHEN $3 = 'public' THEN now() END) RETURNING id`,
    [school.id, title, options.visibility ?? 'public'],
  );
  const id: string = rows[0].id;
  if (options.isbn) await admin.query(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'isbn', $3)`, [school.id, id, options.isbn]);
  if (options.author) {
    await admin.query(`INSERT INTO catalog.contribution (tenant_id, instance_id, display_name, position) VALUES ($1, $2, $3, 0)`, [school.id, id, options.author]);
  }
  for (let i = 0; i < (options.copies ?? 0); i++) {
    await admin.query(
      `INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode) SELECT $1, $2, id, $3 FROM iam.library WHERE tenant_id = $1 AND code = 'MAIN'`,
      [school.id, id, `HL${tag()}${i}`],
    );
  }
  return id;
}

async function online(school: School, instanceId: string, limit: number | null) {
  const { rows } = await admin.query(`INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, 'Toàn văn') RETURNING id`, [school.id, instanceId]);
  await admin.query(
    `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
     VALUES ($1, $2, 1, 'reading', $3, 'application/pdf', 10, $4, 'clean')`,
    [school.id, rows[0].id, `k/${randomUUID()}`, randomBytes(32)],
  );
  const licence = await admin.query(
    `INSERT INTO access.licence (tenant_id, name, basis, concurrent_limit, valid) VALUES ($1, 'HĐ', 'publisher_contract', $2, '[2020-01-01,2099-01-01)') RETURNING id`,
    [school.id, limit],
  );
  await admin.query(`INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level) VALUES ($1, $2, $3, 'read_online')`, [school.id, rows[0].id, licence.rows[0].id]);
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  a = await createSchool(admin, 'hla');
  b = await createSchool(admin, 'hlb');
  idp = await TestIdp.start({});
  for (const [school, prefix] of [[a, 'a'], [b, 'b']] as const) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id,
      { issuer: idp.issuer, web_client_id: `${prefix}-web`, admin_client_id: `${prefix}-admin`, code_claim: 'student_code' },
    ]);
  }
  thu = await makeUser(a, 'a-admin', ['course_reserves']);
  other = await makeUser(b, 'b-admin', ['course_reserves']);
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

describe('Đọc tệp CSV', () => {
  it('Nhận chấm phẩy, BOM, tiêu đề có dấu, ô trong ngoặc kép có xuống dòng', () => {
    const table = readCsv(
      Buffer.from('\ufeffMã học phần;Nhan đề;Cột lạ\r\nMAT101;"Giải tích; tập 1\r\n(bản mới)";x\r\n\r\n'),
      ['ma_hoc_phan', 'nhan_de'],
      ['ma_hoc_phan'],
    );
    expect(table.unknown).toEqual(['cot_la']);
    expect(table.rows).toEqual([{ line: 2, cells: { ma_hoc_phan: 'MAT101', nhan_de: 'Giải tích; tập 1 (bản mới)' } }]);
  });

  it('Từ chối tệp không phải UTF-8 và tệp thiếu cột bắt buộc', () => {
    expect(() => readCsv(Buffer.from([0x4d, 0xe3, 0x20, 0x68, 0x0a]), [], [])).toThrow(/UTF-8/);
    expect(() => readCsv(Buffer.from('a,b\n1,2'), ['ma_hoc_phan'], ['ma_hoc_phan'])).toThrow(/Thiếu cột: ma_hoc_phan/);
  });

  it('Số bản cần: 50 trên 1.000 người học cho giáo trình, tối thiểu 1, không xét tài liệu tham khảo', () => {
    expect(needed('textbook', 200)).toBe(10);
    expect(needed('textbook', 3)).toBe(1);
    expect(needed('required', 200)).toBe(4);
    expect(needed('recommended', 200)).toBeNull();
    expect(needed('textbook', 0)).toBeNull();
  });
});

describe('Ai được vào', () => {
  it('Chỉ vai trò course_reserves ở ứng dụng quản trị; biên mục, quản trị trường, ứng dụng bạn đọc đều bị chặn', async () => {
    const id = randomUUID();
    const routes: [Method, string][] = [
      ['POST', 'imports/preview?kind=sections'], ['POST', 'imports?kind=sections'], ['GET', 'imports'], ['GET', 'courses'],
      ['GET', `courses/${id}`], ['POST', `courses/${id}/rematch`], ['PUT', `items/${id}/match`], ['GET', 'records?q=x'], ['GET', 'missing'],
    ];
    const blocked = [
      await makeUser(a, 'a-admin', []),
      await makeUser(a, 'a-admin', ['cataloger']),
      await makeUser(a, 'a-admin', ['tenant_admin']),
      { ...thu, token: await idp.accessToken((await admin.query('SELECT idp_subject FROM iam.person WHERE id = $1', [thu.personId])).rows[0].idp_subject, 'a-web') },
    ];
    for (const [method, path] of routes) {
      for (const user of blocked) expect((await call(user, method, path)).status, `${method} ${path}`).toBe(403);
      expect((await call({ ...thu, token: 'a.b.c' }, method, path)).status).toBe(401);
      expect((await call({ ...other, school: a }, method, path)).status, `token trường B: ${path}`).toBe(401);
    }
    expect((await call(thu, 'GET', 'courses')).status).toBe(200);
  });
});

describe('Nhập học phần, lớp, danh sách lớp', () => {
  it('Xem trước không ghi gì; lỗi gắn với từng dòng; nhập lại cùng tệp không đổi gì', async () => {
    const code = `HP${tag()}`;
    const file = csv(
      'ma_hoc_phan,ten_hoc_phan,khoa,ma_lop_hoc_phan,hoc_ky,tu_ngay,den_ngay,si_so',
      `${code},Giải tích 1,TOAN,${code}-01,2026-2027.1,${day(-10)},${day(100)},80`,
      `${code},Giải tích 1,TOAN,${code}-02,2026-2027.1,${day(-10)},${day(100)},`,
      `${code},Giải tích 1,TOAN,${code}-03,2026-2027.1,31/02/2026,${day(100)},`,
      `${code},Giải tích 1,TOAN,${code}-01,2026-2027.1,${day(-10)},${day(100)},99`,
      `BAD CODE,Tên,,L,2026,${day(1)},${day(2)},`,
    );
    const preview = await call(thu, 'POST', 'imports/preview?kind=sections', file);
    expect(preview.status, preview.text).toBe(200);
    expect(preview.body.lines.map(({ status }: { status: string }) => status)).toEqual(['new', 'new', 'error', 'error', 'error']);
    expect(preview.body.lines[2].errors[0]).toMatch(/Ngày/);
    expect(preview.body.lines[3].errors[0]).toMatch(/đã có ở dòng 2/);
    expect((await admin.query('SELECT count(*)::int AS n FROM course.course WHERE code = $1', [code])).rows[0].n).toBe(0);

    const run = (data: Buffer, digest = preview.body.digest) => call(thu, 'POST', `imports?kind=sections&digest=${digest}&name=lop.csv`, data);
    expect((await run(csv('ma_hoc_phan'))).status).toBe(422); // không phải tệp đã xem
    const done = await run(file);
    expect(done.status, done.text).toBe(201);
    expect(done.body.summary).toMatchObject({ new: 2, error: 3, newCourses: 1 });
    const again = await call(thu, 'POST', 'imports/preview?kind=sections', file);
    expect(again.body.lines.slice(0, 2).map(({ status }: { status: string }) => status)).toEqual(['same', 'same']);
    const { rows } = await admin.query(
      `SELECT s.external_id, s.planned_size, lower(s.valid)::text AS f FROM course.section s JOIN course.course c ON c.id = s.course_id
        WHERE c.code = $1 ORDER BY 1`, [code]);
    expect(rows).toEqual([{ external_id: `${code}-01`, planned_size: 80, f: day(-10) }, { external_id: `${code}-02`, planned_size: null, f: day(-10) }]);
    expect((await call(thu, 'GET', 'imports')).body[0]).toMatchObject({ kind: 'sections', fileName: 'lop.csv' });
  });

  it('Tệp thiếu cột hay sai bảng mã bị từ chối cả tệp, nói rõ vì sao', async () => {
    const missing = await call(thu, 'POST', 'imports/preview?kind=sections', csv('ma_hoc_phan,ten_hoc_phan', 'A,B'));
    expect(missing.status).toBe(422);
    expect(missing.body.fields.file).toMatch(/Thiếu cột: ma_lop_hoc_phan/);
    const latin = await call(thu, 'POST', 'imports/preview?kind=readings', Buffer.from([0x6d, 0x61, 0xe3]));
    expect(latin.body.fields.file).toMatch(/UTF-8/);
    expect((await call(thu, 'POST', 'imports/preview?kind=khac', csv('a'))).status).toBe(400);
  });

  it('Danh sách lớp tạo hồ sơ còn thiếu, không sửa hồ sơ có sẵn, và dừng khi định bỏ quá nhiều người', async () => {
    const code = `DS${tag()}`;
    await load(thu, 'sections', csv(
      'ma_hoc_phan,ten_hoc_phan,ma_lop_hoc_phan,hoc_ky,tu_ngay,den_ngay',
      `${code},Vật lý,${code}-01,HK1,${day(-5)},${day(90)}`,
    ));
    const existing = await makeUser(a, 'a-web', [], `SV${tag()}`);
    const students = Array.from({ length: 12 }, (_, i) => `SV${code}${i}`);
    const header = 'ma_lop_hoc_phan,ma_so,ho_ten,email,vai_tro';
    const first = await load(thu, 'enrolments', csv(
      header,
      ...students.map((s) => `${code}-01,${s},Sinh viên ${s},${s.toLowerCase()}@sv.example,`),
      `${code}-01,${existing.code},Tên Khác Hẳn,,sinh_vien`,
      `${code}-01,GV${code},Thầy Giáo,,giang_vien`,
      `LOP-KHONG-CO,${existing.code},X,,`,
      `${code}-01,${students[0]},Sinh viên lặp,,`,
    ));
    expect(first.run.status, first.run.text).toBe(201);
    expect(first.preview.lines.at(-2).errors[0]).toMatch(/Chưa có lớp/);
    expect(first.preview.lines.at(-1).status).toBe('skip');
    expect(first.preview.lines[12].warnings[0]).toMatch(/Hệ thống ghi tên là/);
    expect(first.preview.summary).toMatchObject({ people: 13, new: 14 });
    const { rows: people } = await admin.query(`SELECT full_name, source FROM iam.person WHERE tenant_id = $1 AND external_id = ANY ($2)`, [a.id, [existing.code, students[3]]]);
    expect(people.map(({ full_name }) => full_name).sort()).toEqual([`Người ${existing.code}`, `Sinh viên ${students[3]}`].sort());

    // Tệp lần sau chỉ còn 8 trên 14 người: bỏ hơn 20% của một lớp đông thì phải xác nhận.
    const cut = csv(header, ...students.slice(0, 8).map((s) => `${code}-01,${s},Sinh viên ${s},,`));
    const guarded = await load(thu, 'enrolments', cut);
    expect(guarded.preview.needsConfirm).toBe(true);
    expect(guarded.preview.sections[0]).toMatchObject({ code: `${code}-01`, before: 14, add: 0, remove: 6, guarded: true });
    expect(guarded.run.status).toBe(409);
    const count = async () => (await admin.query(
      'SELECT count(*)::int AS n FROM course.enrolment e JOIN course.section s ON s.id = e.section_id WHERE s.external_id = $1', [`${code}-01`])).rows[0].n;
    expect(await count()).toBe(14);
    expect((await load(thu, 'enrolments', cut, true)).run.status).toBe(201);
    expect(await count()).toBe(8);
  });
});

describe('Đối chiếu danh mục tài liệu với kho', () => {
  let code: string;
  let course: string;
  let byIsbn: string;
  let near: string;
  let other1: string;
  const header = 'ma_hoc_phan,loai,tuan,nhan_de,tac_gia,nam,isbn,vi_tri';

  beforeAll(async () => {
    code = `DC${tag()}`;
    byIsbn = await record(a, `Kinh tế vi mô ${code}`, { isbn: '9780306406157', copies: 3 });
    near = await record(a, `Nguyên lý kế toán ${code}`, { visibility: 'staff' });
    other1 = await record(a, `Thống kê ứng dụng ${code}`, { author: 'Trần Văn Bình' });
    await load(thu, 'sections', csv(
      'ma_hoc_phan,ten_hoc_phan,ma_lop_hoc_phan,hoc_ky,tu_ngay,den_ngay,si_so',
      `${code},Kinh tế học,${code}-01,HK1,${day(-5)},${day(90)},200`,
    ));
    course = (await admin.query('SELECT id FROM course.course WHERE tenant_id = $1 AND code = $2', [a.id, code])).rows[0].id;
  });

  const file = () => csv(
    header,
    `${code},giao_trinh,1,Kinh tế vi mô (bản đề cương),Nguyễn A,2020,978-0-306-40615-7,Chương 1`,
    `${code},bat_buoc,2,Nguyen ly ke toan ${code},,,,`,
    `${code},tham_khao,,Sách chưa ai mua ${code},Lê C,2019,0-306-40615-X,`,
    `${code},tham_khao,3,Thong ke ung dung tap 2 ${code},,,,`,
    `KHONG${code},,,Sai học phần,,,,`,
  );

  it('ISBN trùng thì đã có, nhan đề gần giống thì gợi ý, còn lại chưa có; tập 1 tập 2 không lẫn', async () => {
    const { preview, run } = await load(thu, 'readings', file());
    expect(run.status, run.text).toBe(201);
    expect(preview.lines.map(({ status }: { status: string }) => status)).toEqual(['new', 'new', 'new', 'new', 'error']);
    expect(preview.lines.slice(0, 4).map(({ match }: { match: { kind: string } }) => match.kind)).toEqual(['found', 'suggested', 'missing', 'missing']);
    expect(preview.lines[2].warnings[0]).toMatch(/ISBN .* sai/);
    expect(preview.summary).toMatchObject({ found: 1, suggested: 1, missing: 2 });
    const detail = (await call(thu, 'GET', `courses/${course}`)).body;
    expect(detail.learners).toBe(200);
    expect(detail.items.map(({ state }: { state: string }) => state)).toEqual(['found', 'suggested', 'missing', 'missing']);
    expect(detail.items[0]).toMatchObject({ instance: { id: byIsbn }, matchedBy: 'isbn', holdings: { copies: 3, seats: 0, unlimited: false }, need: 10, short: true });
    expect(detail.items[1].suggestion).toMatchObject({ id: near, visibility: 'staff' });
  });

  it('Nhập lại cùng tệp không sinh dòng mới; dòng bị bỏ khỏi tệp được giữ và được báo', async () => {
    const again = await load(thu, 'readings', file());
    expect(again.preview.lines.slice(0, 4).map(({ status }: { status: string }) => status)).toEqual(['same', 'same', 'same', 'same']);
    const shorter = csv(header, `${code},giao_trinh,1,Kinh tế vi mô (bản đề cương),Nguyễn A,2020,978-0-306-40615-7,Chương 1`);
    const preview = (await call(thu, 'POST', 'imports/preview?kind=readings', shorter)).body;
    expect(preview.absent).toHaveLength(3);
    expect((await admin.query('SELECT count(*)::int AS n FROM course.reading_item WHERE course_id = $1', [course])).rows[0].n).toBe(4);
  });

  it('Thủ thư xác nhận, từ chối, chọn tay; đối chiếu lại không đè lên và không gợi ý lại cái đã bị từ chối', async () => {
    const items = (await call(thu, 'GET', `courses/${course}`)).body.items;
    const [, suggested, missing, volume] = items;
    const reject = await call(thu, 'PUT', `items/${suggested.id}/match`, { reject: near });
    expect(reject.status, reject.text).toBe(200);
    expect(reject.body.state).toBe('missing');
    expect((await call(thu, 'PUT', `items/${volume.id}/match`, { instanceId: other1 })).body).toMatchObject({ state: 'found', matchedBy: 'librarian' });
    expect((await call(thu, 'PUT', `items/${missing.id}/match`, { instanceId: other1 })).status).toBe(409); // đã ở dòng khác
    expect((await call(thu, 'PUT', `items/${missing.id}/match`, { instanceId: randomUUID() })).status).toBe(422);
    expect((await call(thu, 'PUT', `items/${missing.id}/match`, { reject: near })).status).toBe(409); // không phải gợi ý của dòng này

    const rematch = await call(thu, 'POST', `courses/${course}/rematch`);
    expect(rematch.body).toMatchObject({ checked: 2, found: 0, suggested: 0 });
    const after = (await call(thu, 'GET', `courses/${course}`)).body.items;
    expect(after.map(({ state }: { state: string }) => state)).toEqual(['found', 'missing', 'missing', 'found']);

    // Biên mục thêm sách đúng ISBN của dòng chưa có, rồi đối chiếu lại.
    const bought = await record(a, `Sách mới mua ${code}`, { isbn: '9781861972712' });
    await admin.query(`UPDATE course.reading_item SET citation = jsonb_set(citation, '{isbn}', '["9781861972712"]') WHERE id = $1`, [missing.id]);
    expect((await call(thu, 'POST', `courses/${course}/rematch`)).body).toMatchObject({ checked: 2, found: 1 });
    expect((await call(thu, 'GET', `courses/${course}`)).body.items[2]).toMatchObject({ state: 'found', instance: { id: bought } });
    const history = await admin.query(`SELECT action FROM platform.audit_log WHERE tenant_id = $1 AND resource = $2 ORDER BY at`, [a.id, suggested.id]);
    expect(history.rows.map(({ action }) => action)).toEqual(['course.reading.reject']);
  });

  it('Thiếu bản: 200 người học cần 10 bản; thêm bản số không giới hạn thì hết thiếu', async () => {
    let list = (await call(thu, 'GET', `courses?q=${code}`)).body.courses;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ code, learners: 200, short: 1 });
    expect((await call(thu, 'GET', `courses?q=${code}&status=short`)).body.courses).toHaveLength(1);
    await online(a, byIsbn, 5);
    expect((await call(thu, 'GET', `courses/${course}`)).body.items[0]).toMatchObject({ holdings: { copies: 3, seats: 5 }, short: true });
    await online(a, byIsbn, null);
    expect((await call(thu, 'GET', `courses/${course}`)).body.items[0]).toMatchObject({ holdings: { unlimited: true }, short: false });
    list = (await call(thu, 'GET', `courses?q=${code}&status=short`)).body.courses;
    expect(list).toHaveLength(0);
  });

  it('Tìm biểu ghi để chọn tay, kể cả bản nháp; tải danh sách chưa có mở được bằng Excel', async () => {
    const found = (await call(thu, 'GET', `records?q=${encodeURIComponent(`nguyen ly ke toan ${code.toLowerCase()}`)}`)).body;
    expect(found.map(({ id }: { id: string }) => id)).toEqual([near]);
    expect((await call(thu, 'GET', 'records?q=978-0-306-40615-7')).body.map(({ id }: { id: string }) => id)).toContain(byIsbn);
    const missing = await call(thu, 'GET', `missing?course=${course}`);
    expect(missing.headers['content-type']).toMatch(/text\/csv/);
    expect(missing.text.startsWith('\ufeffMã học phần,')).toBe(true);
    expect(missing.text).toContain(`Nguyen ly ke toan ${code}`);
    expect(missing.text).not.toContain('Kinh tế vi mô (bản đề cương)');
  });

  it('Trường B không thấy, không sửa được học phần của trường A', async () => {
    expect((await call(other, 'GET', `courses/${course}`)).status).toBe(404);
    const item = (await admin.query('SELECT id FROM course.reading_item WHERE course_id = $1 LIMIT 1', [course])).rows[0].id;
    expect((await call(other, 'PUT', `items/${item}/match`, { instanceId: b.instanceId })).status).toBe(404);
    expect((await call(other, 'GET', `courses?q=${code}`)).body.courses).toHaveLength(0);
    expect((await call(other, 'POST', 'imports/preview?kind=readings', csv(header, `${code},,,X,,,,`))).body.lines[0].errors[0]).toMatch(/Chưa có học phần/);
  });
});

describe('Học liệu của tôi', () => {
  it('Sinh viên thấy tài liệu đã công bố của lớp mình theo tuần; bản nháp chỉ hiện nguyên văn; người ngoài không thấy gì', async () => {
    const code = `MY${tag()}`;
    const student = await makeUser(a, 'a-web', [], `SV${code}`);
    const outsider = await makeUser(a, 'a-web', [], `SVX${code}`);
    const shown = await record(a, `Đại số tuyến tính ${code}`, { isbn: '9780262033848', copies: 1 });
    const draft = await record(a, `Hình học giải tích ${code}`, { isbn: '9780201633610', visibility: 'staff' });
    await online(a, shown, null);
    await load(thu, 'sections', csv(
      'ma_hoc_phan,ten_hoc_phan,ma_lop_hoc_phan,hoc_ky,tu_ngay,den_ngay',
      `${code},Toán cao cấp,${code}-01,HK1,${day(-3)},${day(60)}`,
      `${code}C,Môn đã học xong,${code}C-01,HK0,${day(-200)},${day(-100)}`,
    ));
    await load(thu, 'enrolments', csv('ma_lop_hoc_phan,ma_so,ho_ten', `${code}-01,${student.code},A`, `${code}C-01,${student.code},A`));
    await load(thu, 'readings', csv(
      'ma_hoc_phan,loai,tuan,nhan_de,isbn',
      `${code},tham_khao,2,Hình học giải tích (đề cương),9780201633610`,
      `${code},giao_trinh,1,Đại số tuyến tính,9780262033848`,
      `${code},bat_buoc,,Sách thư viện chưa có ${code},`,
      `${code}C,giao_trinh,1,Môn cũ,`,
    ));
    const mine = await call(student, 'GET', '', undefined, '/v1/me/courses');
    expect(mine.status, mine.text).toBe(200);
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0]).toMatchObject({ code, term: 'HK1', teaching: false });
    expect(mine.body[0].items.map(({ title, instanceId, online: o, week }: { title: string; instanceId: string | null; online: boolean; week: number | null }) => [title, instanceId, o, week])).toEqual([
      [`Đại số tuyến tính ${code}`, shown, true, 1],
      ['Hình học giải tích (đề cương)', null, false, 2],
      [`Sách thư viện chưa có ${code}`, null, false, null],
    ]);
    expect(JSON.stringify(mine.body)).not.toContain(draft);
    expect((await call(outsider, 'GET', '', undefined, '/v1/me/courses')).body).toEqual([]);
    expect((await call({ ...student, token: 'x.y.z' }, 'GET', '', undefined, '/v1/me/courses')).status).toBe(401);
  });
});
