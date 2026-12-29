import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/database.js';
import { findJobs } from '../src/jobs/background-job.js';
import { CopyAccess } from '../src/modules/access/public/copy.js';
import { CopyRequests } from '../src/modules/copy-request/copy-requests.js';
import { Notifier } from '../src/modules/notification/public/notify.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

// Yêu cầu bản sao (docs/dac-ta/repo-chuan-yeu-cau-ban-sao.md), với PostgreSQL thật. Phát tệp thật ở media-gateway/test/copy.test.ts.
const KEY = randomBytes(24).toString('hex');
interface Person { id: string; token: string }
interface Doc { instance: string; object: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let manager: Person;
let second: Person;

async function person(school: School, role: string | null = null, kinds = ['undergraduate']): Promise<Person> {
  const sub = randomUUID();
  const { rows } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người thử') RETURNING id`, [school.id, sub]);
  for (const kind of kinds) await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, $3, '[2020-01-01,)')`, [school.id, rows[0].id, kind]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, rows[0].id, role]);
  return { id: rows[0].id, token: await idp.accessToken(sub, `${role ? 'admin' : 'web'}-${school.slug}`) };
}

interface Setup { level?: string; embargo?: string | null; download?: boolean; valid?: string; affiliations?: string[]; courses?: string[]; onsite?: boolean; role?: string; visibility?: string }
async function doc(school: School, { level = 'authenticated', embargo = '2999-01-01', download = true, valid = '[2020-01-01,)', affiliations, courses, onsite = false, role = 'reading', visibility = 'public' }: Setup = {}): Promise<Doc> {
  const instance = randomUUID();
  const object = randomUUID();
  await admin.query(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES ($1, $2, 'thesis', 'Nhan đề bí mật', $3, now())`, [school.id, instance, visibility]);
  await admin.query(`INSERT INTO repository.digital_object (tenant_id, id, instance_id, label) VALUES ($1, $2, $3, 'Toàn văn')`, [school.id, object, instance]);
  await admin.query(
    `WITH l AS (INSERT INTO access.licence (tenant_id, name, basis, valid, allow_download) VALUES ($1, 'x', 'author_grant', $3, $4) RETURNING id)
     INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, embargo_until, affiliations, course_ids, onsite_only)
     SELECT $1, $2, id, $5, $6, $7, $8::uuid[], $9 FROM l`,
    [school.id, object, valid, download, level, embargo, affiliations ?? null, courses ?? null, onsite]);
  await admin.query(
    `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
     VALUES ($1, $2::uuid, 1, $3, $2::text || '/1', 'application/pdf', 10, sha256('x'), 'clean')`, [school.id, object, role]);
  return { instance, object };
}

const replies: string[] = [];
async function call(school: School, method: 'GET' | 'POST', url: string, who?: Person | null, payload?: object) {
  const reply = await app.inject({ method, url, headers: { host: school.host, ...(who && { authorization: `Bearer ${who.token}` }) }, ...(payload && { payload }) });
  replies.push(reply.body);
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}
const ask = (who: Person, object: string, reason: unknown = 'Tôi cần cho luận văn', school = a) => call(school, 'POST', '/v1/copy-requests', who, { objectId: object, reason });
const decide = (who: Person, id: string, action: 'approve' | 'decline' | 'revoke', body: object = {}, school = a) => call(school, 'POST', `/v1/admin/copy-requests/${id}/${action}`, who, body);
const options = async (instance: string, who: Person | null, school = a) => (await call(school, 'GET', `/v1/copy-requests/options/${instance}`, who)).body.files;
const newDevice = () => {
  const cookie = randomBytes(32).toString('base64url');
  return { cookie, hash: createHash('sha256').update(cookie).digest('hex') };
};
const start = (who: Person, id: string, device: string, school = a) => call(school, 'POST', `/v1/copy-requests/${id}/start`, who, { device });
const redeem = async (ticket: string, device: string, school = a) => {
  const reply = await app.inject({ method: 'POST', url: '/v1/media/copy-grant', headers: { host: school.host, authorization: `Bearer ${KEY}` }, payload: { ticket, device } });
  replies.push(reply.body);
  return reply.json();
};
/** Yêu cầu đã duyệt cho một người mới. */
async function approved(setup: Setup = {}, terms: object = {}) {
  const [who, target] = [await person(a), await doc(a, setup)];
  const { id } = (await ask(who, target.object)).body;
  const done = await decide(manager, id, 'approve', terms);
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return { who, id: id as string, ...target };
}
const audits = async (id: string) => (await admin.query(`SELECT action, actor_id AS actor, detail FROM platform.audit_log WHERE resource = $1 ORDER BY at, id`, [`copy-requests/${id}`])).rows;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  [a, b] = [await createSchool(admin, 'cra'), await createSchool(admin, 'crb')];
  idp = await TestIdp.start({});
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' }]);
    await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'media', true, now())`, [`media.${school.host}`, school.id]);
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'request_copy', true), ($1, 'notification', true)`, [school.id]);
  }
  [manager, second] = [await person(a, 'repository_manager'), await person(a, 'repository_manager')];
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: KEY });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await Promise.all([admin?.end(), idp?.stop()]);
});

describe('Khi nào có nút', () => {
  it('Chỉ embargo, nhóm, học phần, nơi đọc; và giấy phép phải cho tải', async () => {
    const who = await person(a);
    const cases: [string, Setup, boolean][] = [
      ['embargo', {}, true],
      ['embargo ở tài liệu sẽ mở', { level: 'open' }, true],
      ['nhóm khác', { embargo: null, affiliations: ['lecturer'] }, true],
      ['học phần khác', { embargo: null, courses: [randomUUID()] }, true],
      ['chỉ đọc tại chỗ', { embargo: null, onsite: true }, true],
      ['đọc được rồi', { embargo: null }, false],
      ['giấy phép cấm tải', { download: false }, false],
      ['mức chỉ đọc trên trang, không vướng gì khác', { embargo: null, level: 'read_online' }, false],
      ['đang đóng', { level: 'closed' }, false],
      ['giấy phép hết hạn', { valid: '[2020-01-01,2021-01-01)' }, false],
      ['giấy phép chưa bắt đầu', { valid: '[2999-01-01,)' }, false],
      ['chỉ có video', { role: 'hls' }, false],
      ['chưa có bản đọc', { role: 'original' }, false],
      ['chưa công bố', { visibility: 'staff' }, false],
      ['đã gỡ', { visibility: 'withdrawn' }, false],
    ];
    for (const [name, setup, expected] of cases) {
      const { instance, object } = await doc(a, setup);
      expect((await options(instance, who)).map((file: { ask: string }) => file.ask), name).toEqual(expected ? ['request'] : []);
      const rights = await call(a, 'GET', `/v1/instances/${instance}/rights`, who);
      if (rights.status === 200) expect(rights.body.requestable, name).toBe(expected);
      if (!expected) {
        const hidden = setup.visibility === 'staff' || setup.visibility === 'withdrawn';
        const refused = await ask(who, object);
        expect([refused.status, refused.body.code], name).toEqual(hidden ? [404, undefined] : [409, 'not_requestable']);
      }
    }
  });

  it('Khách chưa đăng nhập được mời đăng nhập, không gửi được; tài khoản chưa có hồ sơ thì không có nút', async () => {
    const { instance, object } = await doc(a);
    expect((await options(instance, null)).map((file: { ask: string }) => file.ask)).toEqual(['sign_in']);
    const rights = (await call(a, 'GET', `/v1/instances/${instance}/rights`)).body;
    expect([rights.requestable, rights.requestableAfterSignIn, rights.status]).toEqual([false, true, 'embargoed']);
    expect((await call(a, 'POST', '/v1/copy-requests', null, { objectId: object, reason: 'x' })).status).toBe(401);
    const guest = { id: '', token: await idp.accessToken(randomUUID(), `web-${a.slug}`) };
    expect(await options(instance, guest)).toEqual([]);
    expect((await ask(guest, object)).status).toBe(403);
    const locked = await doc(a, { download: false });
    expect(await options(locked.instance, null)).toEqual([]);
  });

  it('Cờ của trường tắt: không nút, không gửi, không tải; hộp thư vẫn xem được', async () => {
    const { who, id, instance, object } = await approved();
    const waiting = await doc(a);
    const device = newDevice();
    const { ticket } = (await start(who, id, device.hash)).body;
    await admin.query(`UPDATE platform.feature SET enabled = false WHERE tenant_id = $1 AND key = 'request_copy'`, [a.id]);
    try {
      expect(await options(instance, who)).toEqual([]);
      expect((await call(a, 'GET', `/v1/instances/${waiting.instance}/rights`, who)).body.requestable).toBe(false);
      expect((await call(a, 'GET', '/v1/copy-requests', who)).body).toEqual({ enabled: false, mediaUrl: null, requests: [] });
      expect((await ask(who, waiting.object)).status).toBe(404);
      expect((await start(who, id, device.hash)).body.code).toBe('copy_ended');
      expect(await redeem(ticket, device.cookie)).toMatchObject({ ok: false, reason: 'copy_off' });
      expect((await call(a, 'GET', '/v1/admin/copy-requests', manager)).body.enabled).toBe(false);
    } finally {
      await admin.query(`UPDATE platform.feature SET enabled = true WHERE tenant_id = $1 AND key = 'request_copy'`, [a.id]);
    }
    expect((await admin.query('SELECT downloads_left AS n FROM access.copy_request WHERE id = $1', [id])).rows[0].n).toBe(3);
    expect(object).toBeTruthy();
  });
});

describe('Gửi yêu cầu', () => {
  it('Lý do bắt buộc, tối đa 1.000 ký tự', async () => {
    const [who, { object }] = [await person(a), await doc(a)];
    for (const bad of ['', '   ', 'x'.repeat(1001), 5, null]) {
      const reply = await ask(who, object, bad);
      expect([reply.status, Object.keys(reply.body.fields)]).toEqual([422, ['reason']]);
    }
    expect((await ask(who, 'khong-phai-uuid')).status).toBe(422);
    expect((await ask(who, object, 'x'.repeat(1000))).status).toBe(201);
  });

  it('Một yêu cầu đang chờ cho mỗi người và mỗi tệp, kể cả khi bấm hai lần cùng lúc', async () => {
    const [who, other, { instance, object }] = [await person(a), await person(a), await doc(a)];
    const both = await Promise.all([ask(who, object), ask(who, object)]);
    expect(both.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(both.find(({ status }) => status === 409)?.body.code).toBe('already_pending');
    expect((await ask(other, object)).status).toBe(201);
    const [file] = await options(instance, who);
    expect(file).toMatchObject({ ask: null, latest: { state: 'pending' } });
  });

  it('Tối đa 5 yêu cầu trong 24 giờ, đếm theo người', async () => {
    const who = await person(a);
    const docs = await Promise.all(Array.from({ length: 6 }, () => doc(a)));
    const sent = await Promise.all(docs.map(({ object }) => ask(who, object)));
    expect(sent.map(({ status }) => status).sort()).toEqual([201, 201, 201, 201, 201, 429]);
    expect(sent.find(({ status }) => status === 429)?.body.code).toBe('daily_limit');
    const left = docs[sent.findIndex(({ status }) => status === 429)]!;
    expect((await ask(await person(a), left.object)).status).toBe(201);
    await admin.query(`UPDATE access.copy_request SET created_at = now() - interval '25 hours' WHERE person_id = $1`, [who.id]);
    expect((await ask(who, left.object)).status).toBe(201);
  });

  it('Thủ thư kho số nhận thông báo; thông báo không có nhan đề hay lý do', async () => {
    const [who, { object }] = [await person(a), await doc(a)];
    const { id } = (await ask(who, object, 'Lý do riêng tư')).body;
    const messages = async () => (await admin.query('SELECT person_id AS who, template, data FROM notification.message WHERE ref = $1', [`copy-requests/${id}`])).rows;
    const first = await messages();
    expect(first.map((row) => row.who).sort()).toEqual([manager.id, second.id].sort());
    expect(first.every((row) => row.template === 'copy_request.received')).toBe(true);
    await decide(manager, id, 'approve', { days: 7, downloads: 2 });
    const [after, ...rest] = await messages(); // thư "có yêu cầu mới" chưa gửi thì bỏ
    expect(rest).toEqual([]);
    expect(after).toMatchObject({ who: who.id, template: 'copy_request.approved', data: { downloads: 2 } });
    expect(JSON.stringify([first, after])).not.toMatch(/Nhan đề|riêng tư/);
  });
});

describe('Duyệt', () => {
  it('Chỉ thủ thư kho số; bạn đọc và vai trò khác không xem được hộp thư', async () => {
    const [who, { object }] = [await person(a), await doc(a)];
    const { id } = (await ask(who, object)).body;
    for (const other of [who, await person(a, 'cataloger'), await person(a, 'tenant_admin')]) {
      expect((await call(a, 'GET', '/v1/admin/copy-requests', other)).status).toBe(403);
      expect((await decide(other, id, 'approve')).status).toBe(403);
    }
    const inbox = (await call(a, 'GET', '/v1/admin/copy-requests', manager)).body;
    expect(inbox.requests.find((row: { id: string }) => row.id === id)).toMatchObject({
      state: 'pending', title: 'Nhan đề bí mật', label: 'Toàn văn', reason: 'Tôi cần cho luận văn', embargoUntil: '2999-01-01', readOnly: false, person: { name: 'Người thử' },
    });
    expect(inbox.counts.pending).toBeGreaterThan(0);
  });

  it('Hai thủ thư cùng duyệt: một người được, người kia 409', async () => {
    const [who, { object }] = [await person(a), await doc(a)];
    const { id } = (await ask(who, object)).body;
    const both = await Promise.all([decide(manager, id, 'approve'), decide(second, id, 'decline', { reason: 'Không được' })]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(both.find(({ status }) => status === 409)?.body.code).toBe('already_decided');
    expect(await audits(id)).toHaveLength(1);
  });

  it('Từ chối phải có lý do; bạn đọc thấy lý do và gửi lại được; nhật ký không chép lý do', async () => {
    const [who, { instance, object }] = [await person(a), await doc(a)];
    const { id } = (await ask(who, object)).body;
    expect((await decide(manager, id, 'decline')).status).toBe(422);
    expect((await decide(manager, id, 'decline', { reason: 'Tác giả chưa đồng ý' })).status).toBe(200);
    expect(await options(instance, who)).toMatchObject([{ ask: 'request', latest: { state: 'declined', declineReason: 'Tác giả chưa đồng ý' } }]);
    expect((await start(who, id, newDevice().hash)).body.code).toBe('copy_ended');
    const [entry] = await audits(id);
    expect(entry).toMatchObject({ action: 'copy_request.decline', actor: manager.id });
    expect(JSON.stringify(entry.detail)).not.toContain('Tác giả');
    expect((await ask(who, object)).status).toBe(201);
  });

  it('Hạn và số lần: mặc định 14 ngày, 3 lần; ngoài khoảng thì 422', async () => {
    const { id } = await approved();
    const { rows: [row] } = await admin.query(`SELECT downloads_left AS n, (valid_until AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - access.today() AS days FROM access.copy_request WHERE id = $1`, [id]);
    expect(row).toEqual({ n: 3, days: 14 });
    const other = (await ask(await person(a), (await doc(a)).object)).body.id;
    for (const bad of [{ days: 0 }, { days: 91 }, { downloads: 0 }, { downloads: 11 }, { days: '3' }, { downloads: 1.5 }]) expect((await decide(manager, other, 'approve', bad)).status).toBe(422);
  });

  it('Quyền đã đổi khiến duyệt xong vẫn không tải được: không cho duyệt', async () => {
    const [who, { object }] = [await person(a), await doc(a)];
    const { id } = (await ask(who, object)).body;
    await admin.query(`UPDATE access.licence SET allow_download = false WHERE id = (SELECT licence_id FROM access.policy WHERE digital_object_id = $1)`, [object]);
    expect((await decide(manager, id, 'approve')).body).toMatchObject({ code: 'not_deliverable', reason: 'embargo' });
  });
});

describe('Vé tải', () => {
  it('Đúng người, đúng trình duyệt: một lần, trừ một lượt, có nhật ký', async () => {
    const { who, id, instance, object } = await approved();
    const device = newDevice();
    expect(await options(instance, who)).toMatchObject([{ ask: null, latest: { state: 'approved', downloadsLeft: 3 } }]);
    const opened = await start(who, id, device.hash);
    expect(opened.body).toEqual({ ticket: expect.stringMatching(/^[\w-]{43}$/), expiresInSeconds: 120, mediaUrl: expect.stringContaining(`media.${a.host}`) });
    const grant = await redeem(opened.body.ticket, device.cookie);
    expect(grant).toMatchObject({ ok: true, slug: a.slug, key: `${object}/1`, mediaType: 'application/pdf', fileName: 'Nhan đề bí mật - Toàn văn.pdf' });
    expect(await redeem(opened.body.ticket, device.cookie)).toMatchObject({ ok: false, status: 401, reason: 'ticket_used' });
    expect((await call(a, 'GET', '/v1/copy-requests', who)).body.requests[0]).toMatchObject({ id, state: 'approved', downloadsLeft: 2 });
    expect((await audits(id)).map(({ action, actor }) => [action, actor])).toEqual([['copy_request.approve', manager.id], ['copy_request.download', who.id]]);
    const { rows } = await admin.query('SELECT ticket_hash AS hash FROM access.copy_download WHERE request_id = $1', [id]);
    expect(rows.map(({ hash }) => hash.toString('hex'))).toEqual([createHash('sha256').update(opened.body.ticket).digest('hex')]); // chỉ lưu băm
  });

  it('Đổi cùng một vé nhiều lần cùng lúc: đúng một lần được', async () => {
    const { who, id } = await approved();
    const device = newDevice();
    const { ticket } = (await start(who, id, device.hash)).body;
    const all = await Promise.all(Array.from({ length: 5 }, () => redeem(ticket, device.cookie)));
    expect(all.filter(({ ok }) => ok)).toHaveLength(1);
    expect((await admin.query('SELECT downloads_left AS n FROM access.copy_request WHERE id = $1', [id])).rows[0].n).toBe(2);
  });

  it('Người khác: không xin được vé từ yêu cầu này, và vé chép sang trình duyệt khác bị từ chối mà không mất', async () => {
    const { who, id, object, instance } = await approved();
    const [stranger, device] = [await person(a), newDevice()];
    for (const other of [stranger, manager]) expect((await start(other, id, newDevice().hash)).status).toBe(404);
    expect((await call(a, 'GET', '/v1/copy-requests', stranger)).body.requests).toEqual([]);
    expect((await call(a, 'GET', '/v1/copy-requests', manager)).body.requests).toEqual([]); // thủ thư không thấy lẫn của người khác ở trang của mình
    expect(await options(instance, stranger)).toMatchObject([{ objectId: object, ask: 'request', latest: null }]);
    const { ticket } = (await start(who, id, device.hash)).body;
    expect(await redeem(ticket, newDevice().cookie)).toMatchObject({ ok: false, status: 403, reason: 'ticket_other_device' });
    expect(await redeem(ticket, device.cookie, b)).toMatchObject({ ok: false, reason: 'ticket_unknown' });
    expect(await redeem(ticket, device.cookie)).toMatchObject({ ok: true });
  });

  it('Vé quá 120 giây, vé cũ sau khi bấm lại, vé bịa: đều bị từ chối', async () => {
    const { who, id } = await approved();
    const device = newDevice();
    const { ticket: old } = (await start(who, id, device.hash)).body;
    const { ticket } = (await start(who, id, device.hash)).body;
    expect(await redeem(old, device.cookie)).toMatchObject({ reason: 'ticket_unknown' });
    const { rows } = await admin.query(`UPDATE access.copy_download SET expires_at = expires_at - interval '120 seconds' WHERE request_id = $1 RETURNING expires_at <= now() AS over`, [id]);
    expect(rows).toEqual([{ over: true }]);
    expect(await redeem(ticket, device.cookie)).toMatchObject({ reason: 'ticket_expired' });
    expect(await redeem(randomBytes(32).toString('base64url'), device.cookie)).toMatchObject({ reason: 'ticket_unknown' });
    expect((await start(who, id, 'khong-phai-bam')).status).toBe(422);
  });

  it('Hết lượt hoặc hết hạn: không có vé, thành "hết hạn", xin lại được', async () => {
    const used = await approved({}, { downloads: 1 });
    const device = newDevice();
    expect(await redeem((await start(used.who, used.id, device.hash)).body.ticket, device.cookie)).toMatchObject({ ok: true });
    const late = await approved();
    const { ticket } = (await start(late.who, late.id, device.hash)).body;
    await admin.query(`UPDATE access.copy_request SET valid_until = now() - interval '1 second' WHERE id = $1`, [late.id]);
    expect(await redeem(ticket, device.cookie)).toMatchObject({ ok: false, status: 403, reason: 'copy_ended' }); // vé cấp trước lúc hết hạn
    for (const { who, id, instance, object } of [used, late]) {
      expect((await start(who, id, device.hash)).body.code).toBe('copy_ended');
      expect(await options(instance, who)).toMatchObject([{ ask: 'request', latest: { state: 'expired' } }]);
      expect((await ask(who, object)).status).toBe(201);
    }
  });

  it('Thu hồi có hiệu lực ngay, kể cả với vé vừa cấp', async () => {
    const { who, id } = await approved();
    const device = newDevice();
    const { ticket } = (await start(who, id, device.hash)).body;
    expect((await decide(second, id, 'revoke')).status).toBe(200);
    expect((await decide(second, id, 'revoke')).body.code).toBe('already_decided');
    expect(await redeem(ticket, device.cookie)).toMatchObject({ ok: false, reason: 'copy_ended' });
    expect((await audits(id)).map(({ action }) => action)).toEqual(['copy_request.approve', 'copy_request.revoke']);
  });

  it('Quyền đổi sau khi duyệt thì dừng ngay: cấm tải, đóng, gỡ, giấy phép hết hạn, khoá tài khoản', async () => {
    const change = (table: string, set: string) => (object: string) => admin.query(
      table === 'licence' ? `UPDATE access.licence SET ${set} WHERE id = (SELECT licence_id FROM access.policy WHERE digital_object_id = $1)`
        : table === 'policy' ? `UPDATE access.policy SET ${set} WHERE digital_object_id = $1`
          : `UPDATE catalog.instance SET ${set} WHERE id = (SELECT instance_id FROM repository.digital_object WHERE id = $1)`, [object]);
    const cases: [string, (object: string) => Promise<unknown>][] = [
      ['embargo', change('licence', 'allow_download = false')], // giấy phép thành cấm tải: ngoại lệ hết tác dụng, lý do gốc trở lại
      ['closed', change('policy', `level = 'closed'`)],
      ['withdrawn', change('instance', `visibility = 'withdrawn'`)],
      ['licence_expired', change('licence', `valid = '[2020-01-01,2021-01-01)'`)],
    ];
    for (const [reason, apply] of cases) {
      const { who, id, object } = await approved();
      const device = newDevice();
      const { ticket } = (await start(who, id, device.hash)).body;
      await apply(object);
      expect(await redeem(ticket, device.cookie), reason).toMatchObject({ ok: false, status: 403, reason });
      expect((await start(who, id, device.hash)).body, reason).toMatchObject({ code: 'not_allowed', reason });
    }
    const { who, id } = await approved();
    const device = newDevice();
    const { ticket } = (await start(who, id, device.hash)).body;
    await admin.query(`UPDATE iam.person SET status = 'suspended' WHERE id = $1`, [who.id]);
    expect(await redeem(ticket, device.cookie)).toMatchObject({ ok: false, status: 403, reason: 'not_member' });
  });

  it('Duyệt bản sao không mở việc đọc, và không mở cho người khác', async () => {
    const { who, object, instance } = await approved();
    expect((await call(a, 'POST', '/v1/read-sessions', who, { objectId: object })).body).toMatchObject({ allow: false, reason: 'embargo' });
    const stranger = await person(a);
    expect((await call(a, 'GET', `/v1/instances/${instance}/rights`, stranger)).body).toMatchObject({ status: 'embargoed', requestable: true });
    expect((await call(a, 'GET', `/v1/instances/${instance}/rights`, who)).body).toMatchObject({ status: 'embargoed', requestable: false });
    const open = await app.inject({ method: 'POST', url: '/v1/media/public', headers: { host: a.host, authorization: `Bearer ${KEY}` }, payload: { objectId: object } });
    expect(open.json()).toMatchObject({ ok: false });
  });

  it('Chỉ media-gateway đổi được vé', async () => {
    const { who, id } = await approved();
    const device = newDevice();
    const { ticket } = (await start(who, id, device.hash)).body;
    for (const person of [null, who, manager]) expect((await call(a, 'POST', '/v1/media/copy-grant', person, { ticket, device: device.cookie })).status).toBe(403);
  });
});

describe('Giữa các trường và dọn dẹp', () => {
  it('Tài liệu, yêu cầu của trường khác: 404 như không tồn tại', async () => {
    const { id, object, instance } = await approved();
    const [reader, boss] = [await person(b), await person(b, 'repository_manager')];
    expect((await ask(reader, object, 'x', b)).status).toBe(404);
    expect(await options(instance, reader, b)).toEqual([]);
    expect((await start(reader, id, newDevice().hash, b)).status).toBe(404);
    const waiting = (await ask(await person(a), (await doc(a)).object)).body.id;
    for (const target of [id, waiting])
      for (const [action, body] of [['approve', {}], ['decline', { reason: 'x' }], ['revoke', {}]] as const) expect((await decide(boss, target, action, body, b)).status).toBe(404);
    expect((await call(b, 'GET', '/v1/admin/copy-requests?state=approved', boss)).body).toMatchObject({ requests: [], counts: { pending: 0, approved: 0 } });
  });

  it('Hộp thư: lọc theo trạng thái, cũ nhất trước, sang trang không lặp', async () => {
    const boss = await person(b, 'repository_manager');
    const target = await doc(b);
    for (let i = 0; i < 53; i++) {
      const who = await person(b);
      await admin.query(`INSERT INTO access.copy_request (tenant_id, instance_id, digital_object_id, person_id, reason) VALUES ($1, $2, $3, $4, 'x')`, [b.id, target.instance, target.object, who.id]);
    }
    const first = (await call(b, 'GET', '/v1/admin/copy-requests?state=pending', boss)).body;
    const rest = (await call(b, 'GET', `/v1/admin/copy-requests?state=pending&after=${first.next}`, boss)).body;
    expect([first.requests.length, rest.requests.length, rest.next, first.counts.pending]).toEqual([50, 3, null, 53]);
    const ids = [...first.requests, ...rest.requests].map(({ id }: { id: string }) => id);
    expect(ids).toEqual([...new Set(ids)].sort());
  });

  it('Việc nền chạy bằng tài khoản worker: đóng yêu cầu hết hạn, xoá lý do sau 12 tháng, chỉ trong trường đang chạy', async () => {
    const [ended, old] = [await approved(), await approved()];
    await admin.query(`UPDATE access.copy_request SET valid_until = now() - interval '1 minute' WHERE id = $1`, [ended.id]);
    await admin.query(`UPDATE access.copy_request SET decided_at = now() - interval '13 months', valid_until = now() - interval '12 months' WHERE id = $1`, [old.id]);
    const row = async (id: string) => (await admin.query('SELECT status, reason, reason_purged_at IS NOT NULL AS purged FROM access.copy_request WHERE id = $1', [id])).rows[0];
    const jobs = findJobs([app.get(CopyRequests, { strict: false })]);
    expect(jobs.map(({ scope }) => scope)).toEqual(['tenant']);
    const run = (school: School) => app.get(TenantContext).run(school, () => jobs[0]!.run(new AbortController().signal));
    await run(a); // tài khoản API, không có người dùng: RLS không cho thấy yêu cầu nào, nên không đổi gì
    expect((await row(ended.id)).status).toBe('approved');
    const pool = new pg.Pool({ connectionString: inject('workerUrl'), max: 1 });
    try {
      const tenants = app.get(TenantContext);
      const worker = new CopyRequests(new Database(pool, tenants), app.get(CopyAccess, { strict: false }), app.get(Notifier, { strict: false }));
      await tenants.run(b, () => worker.cleanUp());
      expect((await row(ended.id)).status).toBe('approved');
      await tenants.run(a, () => worker.cleanUp());
    } finally {
      await pool.end();
    }
    expect(await row(ended.id)).toMatchObject({ status: 'expired', reason: 'Tôi cần cho luận văn', purged: false });
    expect(await row(old.id)).toEqual({ status: 'expired', reason: null, purged: true });
  });

  it('Không câu trả lời nào của API có nội dung tệp; khoá lưu trữ chỉ có trong câu trả lời cho gateway', () => {
    expect(replies.length).toBeGreaterThan(100);
    expect(replies.filter((body) => body.includes('%PDF'))).toEqual([]);
    expect(replies.filter((body) => /"key":|storage/.test(body)).every((body) => body.startsWith('{"ok":true,"slug"'))).toBe(true);
  });
});
