// Đặt phòng (docs/dac-ta/phong-ghi-chu.md): cờ, quy tắc giờ, hai người cùng giành, huỷ, việc của thủ thư, phạm vi cơ sở.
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
let main: string;
let other: string;
let manager: string;
let branchManager: string;

interface Reader { id: string; token: string }
async function person(school: School, role?: string, library: string | null = null): Promise<Reader> {
  const code = `sp${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, $3) RETURNING id`, [school.id, code, `Người ${code}`]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, id, role, library]);
  return { id, token: await idp.accessToken(code, role ? 'admin' : 'web') };
}
async function call(token: string, method: 'GET' | 'PUT' | 'POST', path: string, payload?: object, school = a) {
  const reply = await app.inject({
    method, url: `/v1/rooms${path}`, ...(payload && { payload }),
    headers: { host: school.host, authorization: `Bearer ${token}` },
  });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}
/** Ngày sau hôm nay `days` ngày, theo giờ Việt Nam. */
const inDays = (days: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(Date.now() + days * 86_400_000);
const room = async (name: string, libraryId = main, more: object = {}) => {
  const made = await call(manager, 'POST', '/manage', { libraryId, name, capacity: 4, ...more });
  expect(made.status).toBe(201);
  return made.body.id as string;
};
const book = (reader: Reader, id: string, from: string, to: string, date = inDays(2)) => call(reader.token, 'POST', `/${id}/bookings`, { date, from, to });

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'spa'), await createSchool(admin, 'spb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '8', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  main = (await admin.query(`SELECT id FROM iam.library WHERE tenant_id = $1`, [a.id])).rows[0].id;
  other = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`, [a.id])).rows[0].id;
  manager = (await person(a, 'space_manager')).token;
  branchManager = (await person(a, 'space_manager', other)).token;
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Đặt phòng', () => {
  it('Trường chưa bật thì bạn đọc không thấy và không đặt được', async () => {
    const reader = await person(a);
    const id = await room('Chưa bật');
    expect((await call(reader.token, 'GET', '')).body).toMatchObject({ enabled: false, rooms: [] });
    expect((await book(reader, id, '08:00', '09:00')).status).toBe(404);
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'rooms', true)`, [a.id]);
    expect((await call(reader.token, 'GET', '')).body.enabled).toBe(true);
  });

  it('Kiểm giờ: tròn 15 phút, trong giờ mở, không quá dài, không đã qua, không quá xa', async () => {
    const reader = await person(a);
    const id = await room('Quy tắc', main, { openFrom: '08:00', openTo: '17:00', maxMinutes: 60 });
    for (const [from, to, date] of [['08:10', '09:00'], ['09:00', '08:00'], ['07:00', '08:00'], ['16:30', '17:30'], ['08:00', '09:15'],
      ['08:00', '09:00', inDays(-1)], ['08:00', '09:00', inDays(15)], ['08:00', '09:00', '2027-02-30']] as const) {
      expect((await book(reader, id, from, to, date)).status, `${from}-${to} ${date}`).toBe(422);
    }
    expect((await book(reader, randomUUID(), '08:00', '09:00')).status).toBe(404);
  });

  it('Hai người cùng giành một giờ: chỉ một người được', async () => {
    const [x, y] = [await person(a), await person(a)];
    const id = await room('Tranh chấp');
    const results = await Promise.all([book(x, id, '08:00', '09:00'), book(y, id, '08:30', '09:30')]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const seen = (await call(x.token, 'GET', `?date=${inDays(2)}`)).body.rooms.find((r: { id: string }) => r.id === id);
    expect(seen.busy).toHaveLength(1);
    expect(Object.keys(seen.busy[0]).sort()).toEqual(['from', 'to']); // không cho biết ai đặt
  });

  it('Không trùng giờ của chính mình, tối đa 3 lượt, kể cả bấm cùng lúc', async () => {
    const reader = await person(a);
    const [one, two] = [await room('Hạn mức 1'), await room('Hạn mức 2')];
    expect((await book(reader, one, '08:00', '09:00')).status).toBe(201);
    expect((await book(reader, two, '08:30', '09:30')).status).toBe(409);
    const rest = await Promise.all(['10:00', '12:00', '14:00', '16:00'].map((from) => book(reader, one, from, `${Number(from.slice(0, 2)) + 1}:00`)));
    expect(rest.map((r) => r.status).sort()).toEqual([201, 201, 409, 409]);
  });

  it('Huỷ: chỉ lượt của mình; huỷ rồi người khác đặt được; phát sự kiện', async () => {
    const [x, y] = [await person(a), await person(a)];
    const id = await room('Huỷ');
    const made = await book(x, id, '13:00', '14:00');
    expect((await call(y.token, 'POST', `/bookings/${made.body.id}/cancel`)).status).toBe(404);
    expect((await call(x.token, 'GET', '/mine')).body.bookings.map((b: { id: string }) => b.id)).toContain(made.body.id);
    expect((await call(x.token, 'POST', `/bookings/${made.body.id}/cancel`)).status).toBe(200);
    expect((await book(y, id, '13:00', '14:00')).status).toBe(201);
    const { rows } = await admin.query(`SELECT type, data FROM platform.outbox WHERE subject = $1 ORDER BY type`, [`bookings/${made.body.id}`]);
    expect(rows.map((r) => r.type)).toEqual(['vn.edu.unilib.booking.cancelled.v1', 'vn.edu.unilib.booking.created.v1']);
    expect(rows[0].data).toMatchObject({ personId: x.id, roomId: id, by: 'member' });
  });

  it('Thủ thư thấy người đặt, ghi nhận nhận phòng, chỉ trong cơ sở mình, chỉ trong trường mình', async () => {
    const reader = await person(a);
    const id = await room('Quầy');
    const made = await book(reader, id, '18:00', '19:00');
    const day = (await call(manager, 'GET', `/manage?date=${inDays(2)}`)).body;
    expect(day.bookings.find((x: { id: string }) => x.id === made.body.id)).toMatchObject({ from: '18:00', canCheckIn: false, canCancel: true });
    const mark = (token: string, state: string) => call(token, 'POST', `/manage/bookings/${made.body.id}`, { state });
    expect((await mark(manager, 'checked_in')).status).toBe(409); // chưa tới giờ
    expect((await mark(manager, 'no_show')).status).toBe(409);
    expect((await mark(branchManager, 'cancelled')).status).toBe(409);
    expect((await call(branchManager, 'GET', `/manage?date=${inDays(2)}`)).body.bookings).toEqual([]);
    expect((await call(branchManager, 'POST', '/manage', { libraryId: main, name: 'Lạ', capacity: 1 })).status).toBe(403);
    expect((await call(branchManager, 'PUT', `/manage/${id}`, { libraryId: other, name: 'Cướp', capacity: 1 })).status).toBe(404);
    expect((await call(reader.token, 'GET', '/manage')).status).toBe(403);
    await admin.query(`UPDATE space.booking SET slot = tstzrange(now() - interval '5 minutes', now() + interval '1 hour') WHERE id = $1`, [made.body.id]);
    expect((await mark(manager, 'checked_in')).status).toBe(200);
    expect((await mark(manager, 'cancelled')).status).toBe(409);

    const stranger = (await person(b, 'space_manager')).token;
    expect((await call(stranger, 'GET', '/manage', undefined, b)).body.rooms).toEqual([]);
    expect((await call(stranger, 'PUT', `/manage/${id}`, { libraryId: main, name: 'x', capacity: 1 }, b)).status).toBe(422);
    const { rows } = await admin.query(`SELECT action FROM platform.audit_log WHERE tenant_id = $1 AND resource = 'space.booking'`, [a.id]);
    expect(rows.map((r) => r.action)).toContain('space.booking.checked_in');
  });

  it('Phòng trùng tên bị từ chối; ngừng dùng thì bạn đọc không thấy', async () => {
    const reader = await person(a);
    const id = await room('Một tên');
    expect((await call(manager, 'POST', '/manage', { libraryId: main, name: 'Một tên', capacity: 2 })).body.fields.name).toBeDefined();
    expect((await call(manager, 'PUT', `/manage/${id}`, { libraryId: main, name: 'Một tên', capacity: 2, active: false })).status).toBe(200);
    expect((await call(reader.token, 'GET', '')).body.rooms.map((r: { id: string }) => r.id)).not.toContain(id);
    expect((await book(reader, id, '08:00', '09:00')).status).toBe(404);
  });
});
