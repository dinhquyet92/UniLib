// Ghi chú và tủ sách (docs/dac-ta/phong-ghi-chu.md): riêng tư, chia sẻ cho lớp, không lộ cho người khác và trường khác.
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSchool, type School } from './schools.js';

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let objectId: string;
let section: string;

interface Reader { id: string; token: string; school: School }
async function person(school: School, inSection?: string, role?: string): Promise<Reader> {
  const code = `gc${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, $3) RETURNING id`, [school.id, code, `Người ${code}`]);
  if (inSection) await admin.query(`INSERT INTO course.enrolment (tenant_id, section_id, person_id, role) VALUES ($1, $2, $3, 'student')`, [school.id, inSection, id]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return { id, school, token: await idp.accessToken(code, role ? 'admin' : 'web') };
}
async function call(who: Reader, method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, payload?: object) {
  const reply = await app.inject({
    method, url: `/v1/${path}`, ...(payload && { payload }),
    headers: { host: who.school.host, authorization: `Bearer ${who.token}` },
  });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}
const note = (who: Reader, more: object = {}) => call(who, 'POST', 'notes', { objectId, page: 3, quote: 'đoạn trích', body: 'ghi nhớ', ...more });
const seen = async (who: Reader) => (await call(who, 'GET', `notes?objectId=${objectId}`)).body.notes as { id: string; mine: boolean; quote: string | null; author: string | null }[];

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'gca'), await createSchool(admin, 'gcb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '8', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  objectId = (await admin.query(`INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, 'Toàn văn') RETURNING id`, [a.id, a.instanceId])).rows[0].id;
  const course = (await admin.query(`INSERT INTO course.course (tenant_id, code, title) VALUES ($1, 'GC101', '{"vi":"x"}') RETURNING id`, [a.id])).rows[0].id;
  section = (await admin.query(
    `INSERT INTO course.section (tenant_id, course_id, external_id, term, valid) VALUES ($1, $2, 'GC101-1', 'HK1', daterange(current_date - 10, current_date + 90)) RETURNING id`,
    [a.id, course])).rows[0].id;
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Ghi chú', () => {
  it('Riêng tư: người khác, kể cả cùng lớp và quản trị, không đọc, sửa hay xoá được', async () => {
    const owner = await person(a, section);
    const [mate, boss] = [await person(a, section), await person(a, undefined, 'tenant_admin')];
    const made = await note(owner);
    expect(made.status).toBe(201);
    expect((await seen(owner)).map((n) => n.id)).toContain(made.body.id);
    for (const who of [mate, boss]) {
      expect((await seen(who)).map((n) => n.id)).not.toContain(made.body.id);
      expect((await call(who, 'PUT', `notes/${made.body.id}`, { body: 'sửa trộm', sectionId: null })).status).toBe(404);
      expect((await call(who, 'DELETE', `notes/${made.body.id}`)).status).toBe(404);
    }
  });

  it('Chia sẻ cho lớp: bạn cùng lớp đọc được, không kèm đoạn trích; người ngoài lớp không', async () => {
    const owner = await person(a, section);
    const [mate, outsider] = [await person(a, section), await person(a)];
    const made = await note(owner, { sectionId: section });
    const shared = (await seen(mate)).find((n) => n.id === made.body.id);
    expect(shared).toMatchObject({ mine: false, quote: null });
    expect(shared!.author).toMatch(/^Người /);
    expect((await seen(owner)).find((n) => n.id === made.body.id)).toMatchObject({ mine: true, quote: 'đoạn trích', author: null });
    expect((await seen(outsider)).map((n) => n.id)).not.toContain(made.body.id);
    // danh sách chung (không hỏi theo tài liệu) chỉ có của mình
    expect((await call(mate, 'GET', 'notes')).body.notes).toEqual([]);
    expect((await call(mate, 'PUT', `notes/${made.body.id}`, { body: 'x', sectionId: section })).status).toBe(404);
    expect((await call(mate, 'DELETE', `notes/${made.body.id}`)).status).toBe(404);
    expect((await call(owner, 'PUT', `notes/${made.body.id}`, { body: 'mới', sectionId: null })).status).toBe(200);
    expect((await seen(mate)).map((n) => n.id)).not.toContain(made.body.id);
    expect((await note(outsider, { sectionId: section })).status).toBe(422);
  });

  it('Kiểm dữ liệu, và không ghi chú lên tài liệu của trường khác', async () => {
    const reader = await person(a);
    for (const bad of [{ page: 0 }, { page: 1.5 }, { body: '  ' }, { body: 'x'.repeat(4001) }, { quote: 'x'.repeat(501) }, { objectId: 'x' }]) {
      expect((await note(reader, bad)).status).toBe(422);
    }
    expect((await note(await person(b))).status).toBe(404);
  });
});

describe('Tủ sách', () => {
  it('Thêm, lưu, bỏ, xoá; chỉ chủ nhân thấy', async () => {
    const [owner, stranger] = [await person(a), await person(a)];
    const shelf = (await call(owner, 'POST', 'shelves', { name: 'Để đọc' })).body.id as string;
    expect((await call(owner, 'POST', 'shelves', { name: 'Để đọc' })).status).toBe(422);
    expect((await call(owner, 'POST', `shelves/${shelf}/items`, { instanceId: a.instanceId })).status).toBe(200);
    expect((await call(owner, 'POST', `shelves/${shelf}/items`, { instanceId: a.instanceId })).status).toBe(200); // bấm hai lần
    expect((await call(owner, 'POST', `shelves/${shelf}/items`, { instanceId: b.instanceId })).status).toBe(404);
    expect((await call(owner, 'GET', 'shelves')).body).toEqual([{ id: shelf, name: 'Để đọc', items: [{ instanceId: a.instanceId, title: `Sách của ${a.slug}` }] }]);
    expect((await call(stranger, 'GET', 'shelves')).body).toEqual([]);
    expect((await call(stranger, 'POST', `shelves/${shelf}/items`, { instanceId: a.instanceId })).status).toBe(404);
    expect((await call(stranger, 'DELETE', `shelves/${shelf}/items/${a.instanceId}`)).status).toBe(404);
    expect((await call(stranger, 'DELETE', `shelves/${shelf}`)).status).toBe(404);
    expect((await call(owner, 'DELETE', `shelves/${shelf}/items/${a.instanceId}`)).status).toBe(200);
    expect((await call(owner, 'DELETE', `shelves/${shelf}`)).status).toBe(200);
  });
});
