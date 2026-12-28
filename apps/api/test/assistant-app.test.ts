// Trợ lý AI: ứng dụng (docs/dac-ta/assistant-ung-dung.md): endpoint cho bạn đọc và biên mục, công tắc học phần, cờ allow_ai.
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { Throttle } from '../src/modules/assistant/metered.js';
import { Indexer } from '../src/modules/discovery/public.js';
import { opensearch, type Recorder, startApp, World } from './assistant-world.js';
import { createSchool, type School } from './schools.js';

describe('Phần không cần dịch vụ', () => {
  it('Giới hạn nhịp hỏi: 10 lượt một phút, mỗi người riêng', () => {
    const throttle = new Throttle();
    for (let n = 0; n < 10; n++) throttle.take('a', 1_000 + n);
    expect(() => throttle.take('a', 2_000)).toThrow('hỏi hơi nhanh');
    throttle.take('b', 2_000);
    throttle.take('a', 61_001); // lượt đầu đã quá một phút
  });
});

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let world: World;
let provider: Recorder;
let school: School;
let other: School;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [school, other] = [await createSchool(admin, 'ua'), await createSchool(admin, 'ub')];
  for (const { id } of [school, other]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`,
      [id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  }
  ({ app, provider } = await startApp());
  world = new World(admin, app);
  await world.turn(school, true);
}, 60_000);
afterAll(async () => {
  await world?.cleanUp(...[school, other].filter(Boolean));
  for (const { slug } of [school, other].filter(Boolean)) await opensearch('DELETE', `/${slug}-instance-v1?ignore_unavailable=true`);
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});
beforeEach(() => provider.forget());

type Person = Awaited<ReturnType<World['person']>>;
async function call(who: Person | null, method: 'GET' | 'PUT' | 'POST', path: string, payload?: object, to: School = school, client: 'web' | 'admin' = 'web') {
  const reply = await app.inject({
    method, url: path, headers: { host: to.host, ...(who && { authorization: `Bearer ${await idp.accessToken(who.sub, client)}` }) },
    ...(payload && { payload }),
  });
  return { status: reply.statusCode, body: reply.json() };
}
const grant = async (who: Person, role: string) => {
  await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, who.person.id, role]);
  return who;
};
const teach = (who: Person, sectionId: string) =>
  admin.query(`INSERT INTO course.enrolment (tenant_id, section_id, person_id, role) VALUES ($1, $2, $3, 'teacher')`, [school.id, sectionId, who.person.id]);
const usage = () => world.one<number>(`SELECT coalesce(sum(count), 0)::int FROM analytics.usage_daily WHERE tenant_id = $1 AND name = 'assistant.question'`, school.id);

const QUESTION = 'Khoá chính xác định duy nhất mỗi bộ dữ liệu';
const PAGE = `${QUESTION} trong bảng.`;

describe('Hỏi đáp và công tắc học phần', () => {
  it('Trả lời kèm trang, đếm lượt ẩn danh; giảng viên tắt thì hết hỏi được ngay', async () => {
    const { courseId, sectionId } = await world.course(school);
    const student = await world.person(school, [sectionId]);
    const teacher = await world.person(school, [], 'lecturer');
    await teach(teacher, sectionId);
    await world.doc(school, [courseId], 'Cơ sở dữ liệu', ['Lời nói đầu.', PAGE]);
    await world.index(school);

    const me = await call(student, 'GET', '/v1/assistant/me');
    expect(me.body).toMatchObject({ enabled: true, budget: { ok: true }, courses: [{ id: courseId, teaching: false, off: false }] });
    const before = await usage();
    const answered = await call(student, 'POST', '/v1/assistant/ask', { question: QUESTION, courseId });
    expect(answered).toMatchObject({ status: 200, body: { status: 'answered', claims: [{ citations: [{ page: 2, title: 'Cơ sở dữ liệu' }] }] } });
    expect(await usage()).toBe(before + 1);

    // Sinh viên không tắt được, giảng viên tắt được.
    expect((await call(student, 'PUT', `/v1/assistant/courses/${courseId}`, { enabled: false })).status).toBe(403);
    expect((await call(teacher, 'PUT', `/v1/assistant/courses/${courseId}`, { enabled: false })).body).toEqual({ id: courseId, off: true });
    expect((await call(teacher, 'PUT', `/v1/assistant/courses/${courseId}`, { enabled: false })).status).toBe(200); // bấm hai lần không sao
    expect((await call(student, 'GET', '/v1/assistant/me')).body.courses[0].off).toBe(true);
    provider.forget();
    expect((await call(student, 'POST', '/v1/assistant/ask', { question: QUESTION, courseId })).body).toEqual({ status: 'refused', reason: 'course_off' });
    expect((await call(student, 'POST', '/v1/assistant/ask', { question: QUESTION })).body).toEqual({ status: 'unknown' });
    expect([...provider.questions, ...provider.requests]).toEqual([]); // không gửi gì đi
    expect(await world.one(`SELECT count(*)::int FROM platform.audit_log WHERE tenant_id = $1 AND action = 'assistant.course.toggled'`, school.id)).toBe(1);

    await call(teacher, 'PUT', `/v1/assistant/courses/${courseId}`, { enabled: true });
    expect((await call(student, 'POST', '/v1/assistant/ask', { question: QUESTION, courseId })).body.status).toBe('answered');
  }, 60_000);

  it('Giảng viên học phần khác, quản lý trợ lý AI cũng không tắt được; khách không hỏi được', async () => {
    const [mine, theirs] = [await world.course(school), await world.course(school)];
    const teacher = await world.person(school, [], 'lecturer');
    await teach(teacher, theirs.sectionId);
    const manager = await grant(await world.person(school, []), 'assistant_admin');
    for (const who of [teacher, manager]) expect((await call(who, 'PUT', `/v1/assistant/courses/${mine.courseId}`, { enabled: false })).status).toBe(403);
    for (const path of ['/v1/assistant/ask', '/v1/assistant/find']) expect((await call(null, 'POST', path, { question: QUESTION })).status).toBe(401);
    expect((await call(teacher, 'POST', '/v1/assistant/ask', { question: 'a' })).status).toBe(400);
    expect((await call(teacher, 'POST', '/v1/assistant/ask', { question: QUESTION, courseId: 'x' })).status).toBe(400);
  });

  it('Trường chưa bật: báo tắt, không gửi gì', async () => {
    const id = await world.one(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, 'tat', 'tat', 'x') RETURNING id`, other.id);
    const who: Person = { sub: 'tat', app: 'web', person: { id, fullName: 'x' }, roles: [] };
    expect((await call(who, 'GET', '/v1/assistant/me', undefined, other)).body).toEqual({ enabled: false, budget: { ok: false, reason: null }, courses: [] });
    for (const path of ['/v1/assistant/ask', '/v1/assistant/find']) {
      expect((await call(who, 'POST', path, { question: QUESTION }, other)).body).toEqual({ status: 'refused', reason: 'off' });
    }
    expect([...provider.questions, ...provider.requests]).toEqual([]);
  });
});

describe('Tìm bằng câu hỏi', () => {
  /** Đưa biểu ghi vào chỉ mục tìm kiếm chung, như worker vẫn làm. */
  const publish = async (title: string, abstract: string, visibility = 'public') => {
    const id = await world.one(`INSERT INTO catalog.instance (tenant_id, kind, title, abstract, visibility, first_public_at)
      VALUES ($1, 'book', $2, jsonb_build_object('en', $3::text), $4, now()) RETURNING id`, school.id, title, abstract, visibility);
    return id;
  };

  it('Hỏi tiếng Việt ra tài liệu tiếng Anh, kèm lý do có câu trích đúng; chỉ biểu ghi công khai được gửi đi', async () => {
    const english = await publish('Database System Concepts', 'A textbook about database design and transaction processing.');
    const draft = await publish('Database draft BANNHAP', 'Unpublished database notes BANNHAP.', 'staff');
    const indexer = app.get(Indexer, { strict: false });
    await world.in(school, async () => {
      while (await indexer.drain());
    });
    await opensearch('POST', `/${school.slug}-instance/_refresh`);
    const student = await world.person(school, []);
    const found = await call(student, 'POST', '/v1/assistant/find', { question: 'Tài liệu nào nói về cơ sở dữ liệu?' });
    expect(found.status).toBe(200);
    expect(found.body.queries).toContain('database');
    const hit = found.body.results.find((r: { id: string }) => r.id === english);
    expect(hit).toMatchObject({ reason: expect.stringContaining('database'), quote: expect.stringContaining('Database') });
    expect(found.body.results.map((r: { id: string }) => r.id)).not.toContain(draft);
    expect(provider.context()).not.toContain('BANNHAP');
  }, 60_000);
});

describe('Gợi ý biên mục', () => {
  const suggest = (who: Person, payload: object) => call(who, 'POST', '/v1/assistant/cataloging/suggest', payload, school, 'admin');

  it('Chỉ biên mục viên; toàn văn chỉ được gửi khi giấy phép cho AI; không ghi gì vào biểu ghi', async () => {
    const cataloger = await grant(await world.person(school, []), 'cataloger');
    const student = await world.person(school, []);
    const text = ['Tưới nhỏ giọt tiết kiệm nước. Tưới nhỏ giọt phù hợp đất dốc TOANVAN. Liên hệ tacgia@example.com.'];
    const doc = await world.doc(school, [], 'Thuỷ lợi', text, { visibility: 'staff' });
    await admin.query(`INSERT INTO catalog.authority (tenant_id, kind, label) VALUES ($1, 'subject', 'Tưới nhỏ')`, [school.id]);
    const form = { instanceId: doc.instanceId, title: 'Kỹ thuật tưới' };
    expect((await suggest(student, form)).status).toBe(403);

    const found = await suggest(cataloger, form);
    expect(found).toMatchObject({ status: 200, body: { status: 'suggested', basedOn: 'fulltext', pages: 1, subjects: ['Tưới nhỏ'] } });
    expect(found.body.keywords).toContain('Kỹ thuật tưới');
    expect(provider.suggested).toContain('TOANVAN');
    expect(provider.suggested).not.toContain('tacgia@example.com');
    expect(await world.one('SELECT count(*)::int FROM catalog.instance_subject WHERE instance_id = $1', doc.instanceId)).toBe(0);

    for (const change of [
      'UPDATE access.licence SET allow_ai = false WHERE id = $1',
      `UPDATE access.licence SET allow_ai = true, valid = '[2020-01-01,2021-01-01)' WHERE id = $1`,
    ]) {
      await admin.query(change, [doc.licenceId]);
      provider.forget();
      const plain = await suggest(cataloger, { ...form, abstractVi: 'Tóm tắt do biên mục viên nhập.' });
      expect(plain.body, change).toMatchObject({ basedOn: 'metadata', pages: 0 });
      expect(provider.suggested).not.toContain('TOANVAN');
    }
    expect((await suggest(cataloger, { title: '' })).status).toBe(400);
    expect((await suggest(cataloger, { title: 'x', instanceId: 'khong-phai-ma' })).status).toBe(400);
    expect((await suggest(cataloger, { title: 'x', instanceId: school.instanceId.replace(/.$/, (c) => (c === '0' ? '1' : '0')) })).status).toBe(404);
  }, 30_000);
});

describe('Cờ cho phép AI trên giấy phép', () => {
  it('Biên mục viên đặt ở màn hình quyền đọc; không gửi thì là không', async () => {
    const cataloger = await grant(await world.person(school, []), 'cataloger');
    const doc = await world.doc(school, [], 'Đặt quyền', ['Nội dung.'], { allowAi: false });
    const policy = { level: 'read_online', licenceName: 'HĐ 01', basis: 'publisher_contract', validFrom: '2020-01-01' };
    const save = async (extra: object) => {
      const [{ version }] = (await admin.query('SELECT version FROM access.policy WHERE digital_object_id = $1', [doc.objectId])).rows;
      return call(cataloger, 'PUT', `/v1/cataloging/digital-objects/${doc.objectId}/policy`, { version, label: 'Toàn văn', policy: { ...policy, ...extra } }, school, 'admin');
    };
    const allowed = () => world.one<boolean>(`SELECT l.allow_ai FROM access.policy p JOIN access.licence l ON l.id = p.licence_id WHERE p.digital_object_id = $1`, doc.objectId);

    const on = await save({ allowAi: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.documents[0].policy.settings.allowAi).toBe(true);
    expect(await allowed()).toBe(true);
    await save({});
    expect(await allowed()).toBe(false);
    expect((await save({ allowAi: 'co' })).status).toBe(422);
  }, 30_000);

  it('Cờ đọc offline: không gửi thì là không, lưu được, gửi sai thì báo lỗi', async () => {
    const cataloger = await grant(await world.person(school, []), 'cataloger');
    const doc = await world.doc(school, [], 'Đặt đọc offline', ['Nội dung.'], { allowAi: false });
    const policy = { level: 'read_online', licenceName: 'HĐ 02', basis: 'publisher_contract', validFrom: '2020-01-01' };
    const save = async (extra: object) => {
      const [{ version }] = (await admin.query('SELECT version FROM access.policy WHERE digital_object_id = $1', [doc.objectId])).rows;
      return call(cataloger, 'PUT', `/v1/cataloging/digital-objects/${doc.objectId}/policy`, { version, label: 'Toàn văn', policy: { ...policy, ...extra } }, school, 'admin');
    };
    const stored = () => world.one<boolean>(`SELECT offline_allowed FROM access.policy WHERE digital_object_id = $1`, doc.objectId);

    const on = await save({ offlineAllowed: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.documents[0].policy.settings.offlineAllowed).toBe(true);
    expect(await stored()).toBe(true);
    await save({});
    expect(await stored()).toBe(false);
    expect((await save({ offlineAllowed: 'co' })).status).toBe(422);
  }, 30_000);
});
