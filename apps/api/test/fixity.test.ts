import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ObjectMissingError, ObjectStorage, provisionTenant } from '@unilib/storage';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/database.js';
import { findJobs } from '../src/jobs/background-job.js';
import { Features } from '../src/modules/events/public/features.js';
import { Notifier } from '../src/modules/notification/public/notify.js';
import { Fixity, STORAGE_ERRORS } from '../src/modules/preservation/fixity.js';
import { inWindow, vietnamHour, windowSeconds } from '../src/modules/preservation/settings.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

// PostgreSQL và SeaweedFS đều là bản thật (docs/dac-ta/bao-quan-thong-ke.md, mục 8).
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-fixity-'));
const quiet = new AbortController().signal;
const TITLE = 'Nhan đề bí mật không được lọt ra ngoài';

interface User { readonly school: School; readonly token: string; readonly id: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let kho: ObjectStorage;
let keeper: User; // vai trò preservation, trường A
let keeperB: User;
let reader: User;
let cataloger: User;

async function makeUser(school: School, role?: string): Promise<User> {
  const sub = randomUUID();
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, $3) RETURNING id`, [school.id, sub, `Người ${sub.slice(0, 4)}`]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, rows[0].id, role]);
  return { school, token: await idp.accessToken(sub, `admin-${school.slug}`), id: rows[0].id };
}
async function call(user: User | School, method: 'GET' | 'POST' | 'PUT', path: string, body?: object) {
  const [school, token] = 'token' in user ? [user.school, user.token] : [user, null];
  const reply = await app.inject({ method, url: path, headers: { host: school.host, ...(token && { authorization: `Bearer ${token}` }) }, ...(body && { payload: body }) });
  return { status: reply.statusCode, body: /json/.test(String(reply.headers['content-type'])) ? reply.json() : null, text: reply.body };
}
const sha = (content: Buffer) => createHash('sha256').update(content).digest();
const flag = (school: School, key: string, enabled = true) =>
  admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = $3`, [school.id, key, enabled]);
/** Cài đặt: cửa sổ mở cả ngày, trần tốc độ cao, trừ khi bài thử đổi. */
const settings = (school: School, values: Record<string, number> = {}) => {
  const v = { window_start_hour: 0, window_end_hour: 0, max_mbps: 1000, interval_days: 90, ...values };
  return admin.query(
    `INSERT INTO preservation.setting (tenant_id, window_start_hour, window_end_hour, max_mbps, interval_days) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id) DO UPDATE SET window_start_hour = $2, window_end_hour = $3, max_mbps = $4, interval_days = $5, consecutive_errors = 0, storage_alert_at = NULL, last_run_at = NULL`,
    [school.id, v.window_start_hour, v.window_end_hour, v.max_mbps, v.interval_days]);
};
const worker = (clock?: () => number, storage: Pick<ObjectStorage, 'get'> = kho) =>
  new Fixity(app.get(Database), app.get(TenantContext), storage as ObjectStorage, app.get(Features), app.get(Notifier, { strict: false }), clock);
const inSchool = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);
const check = (school: School, fixity = worker(), signal = quiet) => inSchool(school, () => fixity.run(signal));

interface Seeded { readonly id: string; readonly objectId: string; readonly key: string; readonly content: Buffer; readonly bucket: 'originals' | 'serving' }
/** Một tệp thật trong kho, có dòng repository.file khớp. */
async function seed(school: School, content = randomBytes(2048), role: 'original' | 'reading' = 'original', extra = ''): Promise<Seeded> {
  const objectId = randomUUID();
  const id = randomUUID();
  const key = `${objectId}/1/${role}`;
  const bucket = role === 'original' ? 'originals' : 'serving';
  await admin.query(`INSERT INTO repository.digital_object (tenant_id, id, instance_id, label) VALUES ($1, $2, $3, 'Toàn văn')`, [school.id, objectId, school.instanceId]);
  await admin.query(
    `INSERT INTO repository.file (tenant_id, id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status ${extra ? ', ' + extra.split('=')[0] : ''})
     VALUES ($1, $2, $3, 1, $4, $5, 'application/pdf', $6, $7, 'clean' ${extra ? ', ' + extra.split('=')[1] : ''})`,
    [school.id, id, objectId, role, key, content.length, sha(content)]);
  await kho.put(school.slug, bucket, key, content, content.length, 'application/pdf');
  return { id, objectId, key, content, bucket };
}
/** Worker không xoá được ở bucket originals (Object Lock), nên giả lập tệp mất bằng cách trỏ dòng tệp tới khoá không có trong kho. */
const gone = (file: Seeded) => admin.query(`UPDATE repository.file SET storage_key = storage_key || '/mat' WHERE id = $1`, [file.id]);
const put = (school: School, file: Seeded, content: Buffer) => kho.put(school.slug, file.bucket, file.key, content, content.length, 'application/pdf');
const row = async (id: string) => (await admin.query('SELECT * FROM repository.file WHERE id = $1', [id])).rows[0];
const checks = async (id: string) => (await admin.query('SELECT * FROM preservation.fixity_check WHERE file_id = $1 ORDER BY checked_at, id', [id])).rows;
const events = async (id: string) => (await admin.query(`SELECT * FROM preservation.event WHERE linking_object = $1 ORDER BY event_at, id`, [id])).rows;
const outbox = async (school: School, id: string) =>
  (await admin.query(`SELECT * FROM platform.outbox WHERE tenant_id = $1 AND subject = $2`, [school.id, `files/${id}`])).rows;
const mail = async (school: School, template: string) =>
  (await admin.query(`SELECT * FROM notification.message WHERE tenant_id = $1 AND template = $2`, [school.id, template])).rows;
/** Hết lease để lượt kế tiếp nhận lại, như đã qua 1 giờ. */
const expire = (id: string) => admin.query(`UPDATE repository.file SET fixity_lease_until = now() - interval '1 second' WHERE id = $1`, [id]);
/** Mỗi bài thử bắt đầu với trường không còn tệp nào của bài trước chờ kiểm. */
const clean = async (...schools: School[]) => {
  for (const school of schools) {
    await admin.query(`DELETE FROM repository.file WHERE tenant_id = $1`, [school.id]);
    await admin.query(`DELETE FROM notification.message WHERE tenant_id = $1`, [school.id]);
    await admin.query(`DELETE FROM platform.outbox WHERE tenant_id = $1`, [school.id]);
    await admin.query(`DELETE FROM preservation.setting WHERE tenant_id = $1`, [school.id]);
  }
};

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'fxa'), await createSchool(admin, 'fxb')];
  await Promise.all([a, b].map(async (school) => {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' }]);
    await provisionTenant(school.slug, { endpoint: S3, admin: S3_ADMIN, secretsDir, retentionDays: 1 });
    await admin.query(`UPDATE catalog.instance SET title = $2 WHERE id = $1`, [school.instanceId, TITLE]);
  }));
  [keeper, keeperB, reader, cataloger] = await Promise.all([makeUser(a, 'preservation'), makeUser(b, 'preservation'), makeUser(a), makeUser(a, 'cataloger')]);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: 'k'.repeat(40), S3_ENDPOINT: S3, SECRETS_DIR: secretsDir });
  kho = new ObjectStorage(S3, secretsDir, 'worker');
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  rmSync(secretsDir, { recursive: true });
});
beforeEach(async () => {
  await clean(a, b);
  await Promise.all([flag(a, 'preservation'), flag(b, 'preservation'), flag(a, 'notification'), flag(b, 'notification')]);
  await settings(a);
  await settings(b);
});

describe('Việc nền', () => {
  it('Chỉ khai một việc "Kiểm toàn vẹn tệp", chạy theo từng trường, còn việc thì chạy tiếp', () => {
    expect(findJobs([worker()])).toMatchObject([{ name: 'Kiểm toàn vẹn tệp', scope: 'tenant', drain: true, everyMs: 60_000 }]);
  });

  it('Tệp đúng: ok, ghi thời điểm kiểm, không ghi dòng nhật ký, không làm tài liệu thành "vừa sửa"', async () => {
    const [original, reading] = [await seed(a), await seed(a, randomBytes(500), 'reading')];
    await admin.query(`DELETE FROM discovery.index_queue WHERE tenant_id = $1`, [a.id]);
    expect(await check(a)).toBe(2);
    for (const file of [original, reading]) {
      expect(await row(file.id)).toMatchObject({ fixity_state: 'ok', fixity_lease_until: null, fixity_checked_at: expect.any(Date) });
      expect(await checks(file.id)).toEqual([]);
    }
    expect((await admin.query('SELECT 1 FROM discovery.index_queue WHERE tenant_id = $1', [a.id])).rowCount).toBe(0);
    expect(await check(a)).toBe(0); // vừa kiểm xong, chưa tới chu kỳ
  });

  it('Chỉ kiểm original và reading đã quét sạch; tệp dựng lại hay chưa quét thì bỏ qua', async () => {
    const thumb = await seed(a);
    await admin.query(`UPDATE repository.file SET role = 'thumbnail' WHERE id = $1`, [thumb.id]);
    const pending = await seed(a);
    await admin.query(`UPDATE repository.file SET scan_status = 'pending' WHERE id = $1`, [pending.id]);
    expect(await check(a)).toBe(0);
    expect(await row(thumb.id)).toMatchObject({ fixity_state: 'unchecked', fixity_checked_at: null });
  });

  it('Tệp bị sửa: lần đầu chỉ nghi và kiểm lại sau 1 giờ; lần hai vẫn lệch thì mismatch, có nhật ký, sự kiện không nhan đề, thư cho vai trò', async () => {
    const file = await seed(a);
    await put(a, file, randomBytes(2048));
    expect(await check(a)).toBe(1);
    expect(await row(file.id)).toMatchObject({ fixity_state: 'unchecked', fixity_checked_at: null });
    expect((await row(file.id)).fixity_lease_until.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
    expect(await checks(file.id)).toMatchObject([{ outcome: 'mismatch', attempt: 1, bucket: 'originals' }]);
    expect(await outbox(a, file.id)).toEqual([]);
    expect(await check(a)).toBe(0); // chưa tới 1 giờ
    await expire(file.id);
    expect(await check(a)).toBe(1);
    expect(await row(file.id)).toMatchObject({ fixity_state: 'mismatch', fixity_lease_until: null, fixity_checked_at: expect.any(Date) });
    const [first, second] = await checks(file.id);
    expect(second).toMatchObject({ outcome: 'mismatch', attempt: 2, expected_sha256: sha(file.content) });
    expect(second.actual_sha256).not.toEqual(second.expected_sha256);
    expect(first.id).not.toBe(second.id);
    expect(await events(file.id)).toMatchObject([{ event_type: 'fixity_check', outcome: 'failure', linking_type: 'file', agent_kind: 'system' }]);
    const [event] = await outbox(a, file.id);
    expect(event).toMatchObject({ type: 'vn.edu.unilib.file.fixity_failed.v1', data: { fileId: file.id, objectId: file.objectId, role: 'original', kind: 'mismatch' } });
    expect(Object.keys(event.data).sort()).toEqual(['fileId', 'kind', 'objectId', 'role']);
    const audits = await admin.query(`SELECT * FROM platform.audit_log WHERE tenant_id = $1 AND resource = $2`, [a.id, `files/${file.id}`]);
    expect(audits.rows).toMatchObject([{ action: 'repository.file.fixity_failed', actor_kind: 'system', detail: { role: 'original', kind: 'mismatch', bucket: 'originals' } }]);
    const sent = await mail(a, 'preservation.fixity_failed');
    expect(sent).toMatchObject([{ person_id: keeper.id, ref: `files/${file.id}` }]);
    // Không nhan đề, đường dẫn, khoá kho ở bất cứ đâu ra ngoài.
    for (const text of [JSON.stringify(event), JSON.stringify(sent), JSON.stringify(audits.rows), JSON.stringify(await events(file.id))]) {
      expect(text).not.toContain(TITLE);
      expect(text).not.toMatch(/8333|accessKey|secret|\/1\/original/i);
    }
    // Kiểm lại vẫn hỏng như cũ thì không báo thêm lần nữa.
    await admin.query(`UPDATE repository.file SET fixity_checked_at = NULL WHERE id = $1`, [file.id]);
    expect(await check(a)).toBe(1);
    expect(await outbox(a, file.id)).toHaveLength(1);
    expect(await mail(a, 'preservation.fixity_failed')).toHaveLength(1);
  });

  it('Mất tệp: missing; tệp đã kiểm đạt từ trước thì kiểm lại gấp, không chờ cửa sổ giờ', async () => {
    const file = await seed(a);
    expect(await check(a)).toBe(1);
    expect((await row(file.id)).fixity_state).toBe('ok');
    const hour = vietnamHour(Date.now());
    await settings(a, { window_start_hour: (hour + 2) % 24, window_end_hour: (hour + 3) % 24, interval_days: 7 });
    await admin.query(`UPDATE repository.file SET fixity_checked_at = now() - interval '30 days' WHERE id = $1`, [file.id]);
    await gone(file); // kho không còn tệp
    expect(await check(a)).toBe(0); // đến hạn nhưng ngoài cửa sổ giờ
    await admin.query(`UPDATE repository.file SET fixity_checked_at = NULL WHERE id = $1`, [file.id]); // thủ thư bấm Kiểm lại
    expect(await check(a)).toBe(1);
    expect(await row(file.id)).toMatchObject({ fixity_state: 'ok', fixity_checked_at: null }); // lần đầu: chỉ nghi
    expect(await checks(file.id)).toMatchObject([{ outcome: 'missing', attempt: 1, actual_sha256: null }]);
    await expire(file.id);
    expect(await check(a)).toBe(1);
    expect(await row(file.id)).toMatchObject({ fixity_state: 'missing' });
    expect(await outbox(a, file.id)).toMatchObject([{ data: { kind: 'missing' } }]);
  });

  it('Lỗi tạm: kiểm lại thấy đúng thì không báo hỏng, ghi một dòng ok để gỡ nghi', async () => {
    const file = await seed(a);
    await put(a, file, randomBytes(2048));
    await check(a);
    await put(a, file, file.content);
    await expire(file.id);
    expect(await check(a)).toBe(1);
    expect(await row(file.id)).toMatchObject({ fixity_state: 'ok' });
    expect(await checks(file.id)).toMatchObject([{ outcome: 'mismatch', attempt: 1 }, { outcome: 'ok', attempt: 2 }]);
    expect(await outbox(a, file.id)).toEqual([]);
    expect(await mail(a, 'preservation.fixity_failed')).toEqual([]);
    // Lần nghi hỏng cũ không dính sang lần sau: lệch lại thì vẫn phải chờ kiểm lại.
    await admin.query(`UPDATE repository.file SET fixity_checked_at = NULL, fixity_state = 'ok' WHERE id = $1`, [file.id]);
    await put(a, file, randomBytes(2048));
    await check(a);
    expect((await row(file.id)).fixity_state).toBe('ok');
  });

  it('Tệp hỏng được khôi phục: kiểm lại thấy đúng thì hết báo, có sự kiện bảo quản', async () => {
    const file = await seed(a);
    await put(a, file, Buffer.from('hỏng'));
    await check(a);
    await expire(file.id);
    await check(a);
    expect((await row(file.id)).fixity_state).toBe('mismatch');
    await put(a, file, file.content);
    await admin.query(`UPDATE repository.file SET fixity_checked_at = NULL, fixity_lease_until = NULL WHERE id = $1`, [file.id]);
    expect(await check(a)).toBe(1);
    expect(await row(file.id)).toMatchObject({ fixity_state: 'ok' });
    expect((await events(file.id)).map((e) => [e.event_type, e.outcome])).toEqual([['fixity_check', 'failure'], ['fixity_check', 'success']]);
  });

  it('Lỗi đọc kho không phải tệp hỏng; 5 lần liền thì báo "kho không đọc được" và nghỉ; kho đọc lại được thì hết báo', async () => {
    const files = await Promise.all(Array.from({ length: STORAGE_ERRORS + 2 }, () => seed(a)));
    const broken = { get: async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:8333 bucket fxa-originals'), { name: 'TimeoutError' }); } };
    expect(await check(a, worker(undefined, broken))).toBe(STORAGE_ERRORS);
    for (const file of files) expect(await row(file.id)).toMatchObject({ fixity_state: 'unchecked', fixity_checked_at: null });
    const errors = (await admin.query(`SELECT * FROM preservation.fixity_check WHERE outcome = 'error' AND tenant_id = $1`, [a.id])).rows;
    expect(errors).toHaveLength(STORAGE_ERRORS);
    expect(errors[0].detail).toBe('TimeoutError');
    expect(JSON.stringify(errors)).not.toMatch(/ECONNREFUSED|10\.0\.0\.1|fxa-originals/);
    expect((await admin.query(`SELECT * FROM preservation.setting WHERE tenant_id = $1`, [a.id])).rows[0]).toMatchObject({
      consecutive_errors: STORAGE_ERRORS, storage_alert_at: expect.any(Date), last_run_files: STORAGE_ERRORS });
    expect(await mail(a, 'preservation.storage_unreachable')).toHaveLength(1);
    expect(await mail(a, 'preservation.fixity_failed')).toEqual([]);
    expect(await outbox(a, files[0]!.id)).toEqual([]);
    // Đang nghỉ 15 phút: không đọc kho thêm.
    expect(await check(a, worker(undefined, broken))).toBe(0);
    // Quá 15 phút và kho đọc được: kiểm tiếp, hết cảnh báo.
    await admin.query(`UPDATE repository.file SET fixity_lease_until = NULL WHERE tenant_id = $1`, [a.id]);
    expect(await check(a, worker(() => Date.now() + 16 * 60_000))).toBe(files.length);
    expect((await admin.query(`SELECT * FROM preservation.setting WHERE tenant_id = $1`, [a.id])).rows[0]).toMatchObject({ consecutive_errors: 0, storage_alert_at: null });
    for (const file of files) expect((await row(file.id)).fixity_state).toBe('ok');
    expect(await mail(a, 'preservation.storage_unreachable')).toHaveLength(1); // không báo lại
  });

  it('Hai worker cùng chạy không kiểm trùng; lease còn hạn thì giữ, hết hạn (worker chết) thì lượt khác làm lại', async () => {
    const files = await Promise.all(Array.from({ length: 8 }, () => seed(a)));
    const reads = new Map<string, number>();
    const counting = {
      get: async (slug: string, bucket: 'originals' | 'serving', key: string, ...rest: unknown[]) => {
        reads.set(key, (reads.get(key) ?? 0) + 1);
        await new Promise((resolve) => setTimeout(resolve, 30));
        return (kho.get as (...args: unknown[]) => ReturnType<ObjectStorage['get']>)(slug, bucket, key, ...rest);
      },
    };
    const done = await Promise.all([check(a, worker(undefined, counting as never)), check(a, worker(undefined, counting as never))]);
    expect(done[0]! + done[1]!).toBe(files.length);
    for (const file of files) expect(reads.get(file.key), file.key).toBe(1);

    const [held, dead] = [await seed(a), await seed(a)];
    await admin.query(`UPDATE repository.file SET fixity_lease_until = now() + interval '10 minutes' WHERE id = $1`, [held.id]);
    await admin.query(`UPDATE repository.file SET fixity_lease_until = now() - interval '1 minute' WHERE id = $1`, [dead.id]); // worker đã chết giữa chừng
    expect(await check(a)).toBe(1);
    expect((await row(held.id)).fixity_state).toBe('unchecked');
    expect(await row(dead.id)).toMatchObject({ fixity_state: 'ok', fixity_lease_until: null });
  });

  it('Tệp bị gỡ hợp lệ giữa lúc kiểm thì không báo mất', async () => {
    const file = await seed(a);
    const racing = {
      get: async () => {
        await admin.query(`DELETE FROM repository.file WHERE id = $1`, [file.id]);
        throw new ObjectMissingError(file.key);
      },
    };
    expect(await check(a, worker(undefined, racing as never))).toBe(1);
    expect(await checks(file.id)).toEqual([]);
    expect(await events(file.id)).toEqual([]);
    expect(await outbox(a, file.id)).toEqual([]);
  });

  it('Cửa sổ giờ: ngoài cửa sổ không kiểm tệp tới hạn; trong cửa sổ (kể cả qua nửa đêm, giờ Việt Nam) thì kiểm', async () => {
    const file = await seed(a);
    const at = (utcHour: number) => Date.UTC(2027, 0, 5, utcHour, 30);
    await settings(a, { window_start_hour: 22, window_end_hour: 5 });
    expect(await check(a, worker(() => at(3)))).toBe(0); // 10:30 giờ Việt Nam
    expect((await row(file.id)).fixity_state).toBe('unchecked');
    expect(await check(a, worker(() => at(16)))).toBe(1); // 23:30 giờ Việt Nam
    expect((await row(file.id)).fixity_state).toBe('ok');
    const night = { windowStartHour: 22, windowEndHour: 5 };
    expect([22, 23, 0, 4].map((h) => inWindow(h, night))).toEqual([true, true, true, true]);
    expect([5, 12, 21].map((h) => inWindow(h, night))).toEqual([false, false, false]);
    expect(inWindow(7, { windowStartHour: 9, windowEndHour: 17 })).toBe(false);
    expect(inWindow(9, { windowStartHour: 9, windowEndHour: 17 })).toBe(true);
    expect(inWindow(3, { windowStartHour: 6, windowEndHour: 6 })).toBe(true);
    expect([windowSeconds(night), windowSeconds({ windowStartHour: 6, windowEndHour: 6 })]).toEqual([7 * 3600, 24 * 3600]);
  });

  it('Trần MB/s: tệp 20 MB ở 10 MB/s mất ít nhất ~2 giây, và vẫn đọc luồng', async () => {
    const file = await seed(a, randomBytes(20 * 1024 * 1024));
    await settings(a, { max_mbps: 10 });
    const started = Date.now();
    expect(await check(a)).toBe(1);
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(1800);
    expect(took).toBeLessThan(12_000);
    expect((await row(file.id)).fixity_state).toBe('ok');
  }, 60_000);

  it('Worker tắt giữa chừng: dừng sớm và trả lease', async () => {
    const file = await seed(a, randomBytes(8 * 1024 * 1024));
    await settings(a, { max_mbps: 1 });
    const stopping = new AbortController();
    setTimeout(() => stopping.abort(new Error('tắt')), 400);
    expect(await check(a, worker(), stopping.signal)).toBe(0);
    expect(await row(file.id)).toMatchObject({ fixity_state: 'unchecked', fixity_lease_until: null, fixity_checked_at: null });
  });

  it('Cờ tắt thì không kiểm; trường A không kiểm tệp trường B', async () => {
    const [mine, theirs] = [await seed(a), await seed(b)];
    await flag(a, 'preservation', false);
    expect(await check(a)).toBe(0);
    expect((await row(mine.id)).fixity_state).toBe('unchecked');
    await flag(a, 'preservation', true);
    expect(await check(a)).toBe(1);
    expect(await row(theirs.id)).toMatchObject({ fixity_state: 'unchecked', fixity_checked_at: null });
    expect(await check(b)).toBe(1);
    expect((await row(theirs.id)).fixity_state).toBe('ok');
  });

  it('Bản gốc kiểm trước bản đọc, tệp chưa kiểm trước tệp đã kiểm', async () => {
    await seed(a, randomBytes(100), 'reading');
    await seed(a);
    const order: string[] = [];
    const watching = { get: async (slug: string, bucket: 'originals' | 'serving', key: string) => (order.push(bucket), kho.get(slug, bucket, key)) };
    await check(a, worker(undefined, watching as never));
    expect(order).toEqual(['originals', 'serving']);
  });
});

describe('API Báo cáo toàn vẹn', () => {
  it('Chưa đăng nhập 401; bạn đọc, biên mục viên không có vai trò preservation 403', async () => {
    const urls: ['GET' | 'POST' | 'PUT', string][] = [
      ['GET', '/v1/preservation/fixity'], ['GET', '/v1/preservation/fixity/failures'], ['GET', '/v1/preservation/fixity/failures/export'],
      ['POST', `/v1/preservation/fixity/files/${randomUUID()}/recheck`], ['POST', `/v1/preservation/fixity/files/${randomUUID()}/resolve`],
      ['GET', '/v1/preservation/settings'], ['PUT', '/v1/preservation/settings'],
    ];
    for (const [method, url] of urls) {
      expect((await call(a, method, url, {})).status, url).toBe(401);
      for (const who of [reader, cataloger]) expect((await call(who, method, url, {})).status, url).toBe(403);
    }
  });

  it('Cờ tắt: đọc báo enabled=false, ghi bị 409 feature_off', async () => {
    await flag(a, 'preservation', false);
    expect((await call(keeper, 'GET', '/v1/preservation/fixity')).body).toEqual({ enabled: false });
    expect((await call(keeper, 'GET', '/v1/preservation/fixity/failures')).body).toEqual({ enabled: false });
    for (const [method, url, body] of [
      ['POST', `/v1/preservation/fixity/files/${randomUUID()}/recheck`, {}], ['PUT', '/v1/preservation/settings', { windowStartHour: 1, windowEndHour: 2, maxMbps: 4, intervalDays: 30 }],
    ] as const) expect((await call(keeper, method, url, body)).body, url).toMatchObject({ code: 'feature_off' });
  });

  async function broken(school: School, how: 'mismatch' | 'missing' = 'mismatch') {
    const file = await seed(school);
    if (how === 'mismatch') await put(school, file, randomBytes(2048)); else await gone(file);
    await check(school);
    await expire(file.id);
    await check(school);
    return file;
  }

  it('Tóm tắt, danh sách (có nhan đề cho vai trò này), CSV không có nhan đề, lọc theo loại lỗi', async () => {
    const [good, bad, gone] = [await seed(a), await broken(a, 'mismatch'), await broken(a, 'missing')];
    await check(a);
    const summary = (await call(keeper, 'GET', '/v1/preservation/fixity')).body;
    expect(summary).toMatchObject({
      enabled: true, total: 3, checkedInCycle: 3, percentChecked: 100, mismatch: 1, missing: 1, lost: 0, readErrors: 0, recheckPending: 0,
      storageUnreachableSince: null, settings: { windowStartHour: 0, windowEndHour: 0, maxMbps: 1000, intervalDays: 90 },
    });
    const list = (await call(keeper, 'GET', '/v1/preservation/fixity/failures')).body;
    expect(list.failures.map((f: { id: string }) => f.id).sort()).toEqual([bad.id, gone.id].sort());
    expect(list.failures.find((f: { id: string }) => f.id === bad.id)).toMatchObject({
      objectId: bad.objectId, title: TITLE, role: 'original', bucket: 'originals', state: 'mismatch', rechecked: true, recheckPending: false, resolution: null,
      detectedAt: expect.any(String) });
    expect((await call(keeper, 'GET', '/v1/preservation/fixity/failures?state=missing')).body.failures).toMatchObject([{ id: gone.id, state: 'missing' }]);
    expect((await call(keeper, 'GET', '/v1/preservation/fixity/failures?state=bad')).status).toBe(422);
    expect((await call(keeper, 'GET', '/v1/preservation/fixity/failures?cursor=x')).status).toBe(422);
    const page = (await call(keeper, 'GET', `/v1/preservation/fixity/failures?cursor=${[bad.id, gone.id].sort()[0]}`)).body;
    expect(page.failures).toHaveLength(1);
    const exported = await call(keeper, 'GET', '/v1/preservation/fixity/failures/export');
    expect(exported.text).toContain(bad.id);
    expect(exported.text).not.toContain(TITLE);
    expect(exported.text).not.toContain(good.id);
    // Trường B không thấy gì của trường A.
    expect((await call(keeperB, 'GET', '/v1/preservation/fixity')).body).toMatchObject({ total: 0, mismatch: 0 });
    expect((await call(keeperB, 'GET', '/v1/preservation/fixity/failures')).body.failures).toEqual([]);
  });

  it('Kiểm lại: chỉ xoá fixity_checked_at để worker làm ngay, ghi audit; tệp chưa kiểm lần đầu và tệp trường khác bị từ chối', async () => {
    const file = await broken(a);
    const url = `/v1/preservation/fixity/files/${file.id}/recheck`;
    expect((await call(keeper, 'POST', url)).body).toEqual({ queued: true });
    expect(await row(file.id)).toMatchObject({ fixity_state: 'mismatch', fixity_checked_at: null, fixity_lease_until: null });
    expect((await call(keeper, 'GET', '/v1/preservation/fixity')).body).toMatchObject({ recheckPending: 1 });
    expect((await call(keeper, 'GET', '/v1/preservation/fixity/failures')).body.failures).toMatchObject([{ id: file.id, recheckPending: true, rechecked: false }]);
    const audits = await admin.query(`SELECT * FROM platform.audit_log WHERE tenant_id = $1 AND action = 'repository.file.fixity_recheck'`, [a.id]);
    expect(audits.rows).toMatchObject([{ actor_id: keeper.id, resource: `files/${file.id}` }]);
    expect(await check(a)).toBe(1); // worker làm ngay
    expect((await call(keeper, 'GET', '/v1/preservation/fixity/failures')).body.failures).toMatchObject([{ id: file.id, recheckPending: false, rechecked: true }]);
    const fresh = await seed(a);
    expect((await call(keeper, 'POST', `/v1/preservation/fixity/files/${fresh.id}/recheck`)).body).toMatchObject({ code: 'not_checked_yet' });
    expect((await call(keeperB, 'POST', url)).status).toBe(404);
    expect((await call(keeper, 'POST', `/v1/preservation/fixity/files/${randomUUID()}/recheck`)).status).toBe(404);
  });

  it('Ghi cách xử lý: bắt buộc lý do, đã khôi phục chờ worker kiểm lại, chấp nhận mất đánh dấu lost, có audit và sự kiện bảo quản', async () => {
    const [file, other, reading] = [await broken(a), await broken(a, 'missing'), await seed(a, randomBytes(300), 'reading')];
    await put(a, reading, Buffer.from('hỏng'));
    await check(a);
    await expire(reading.id);
    await check(a);
    const url = (id: string) => `/v1/preservation/fixity/files/${id}/resolve`;
    expect((await call(keeper, 'POST', url(file.id), { action: 'restored', reason: '  ' })).body.fields).toMatchObject({ reason: expect.any(String) });
    expect((await call(keeper, 'POST', url(file.id), { action: 'xoa', reason: 'x' })).body.fields).toMatchObject({ action: expect.any(String) });
    expect((await call(keeper, 'POST', url(file.id), { action: 'reprocessed', reason: 'x' })).body.fields).toMatchObject({ action: expect.stringContaining('bản gốc') });
    expect((await call(keeperB, 'POST', url(file.id), { action: 'restored', reason: 'x' })).status).toBe(404);
    // Đã khôi phục: còn báo hỏng cho đến khi worker kiểm lại thấy đúng.
    await put(a, file, file.content);
    expect((await call(keeper, 'POST', url(file.id), { action: 'restored', reason: 'Lấy từ phiên bản cũ của khoá' })).body).toEqual({ state: 'mismatch' });
    const listed = (await call(keeper, 'GET', '/v1/preservation/fixity/failures')).body.failures.find((f: { id: string }) => f.id === file.id);
    expect(listed).toMatchObject({ recheckPending: true, resolution: { action: 'restored', reason: 'Lấy từ phiên bản cũ của khoá', by: expect.stringMatching(/^Người/) } });
    expect(await check(a)).toBe(1);
    expect((await row(file.id)).fixity_state).toBe('ok');
    expect((await events(file.id)).map((e) => e.event_type)).toEqual(['fixity_check', 'fixity_resolve', 'fixity_check']);
    expect((await call(keeper, 'POST', url(file.id), { action: 'restored', reason: 'x' })).body).toMatchObject({ code: 'not_failed' });
    // Bản đọc dựng lại được từ bản gốc.
    expect((await call(keeper, 'POST', url(reading.id), { action: 'reprocessed', reason: 'Dựng lại từ bản gốc' })).status).toBe(200);
    // Chấp nhận mất.
    expect((await call(keeper, 'POST', url(other.id), { action: 'accepted_loss', reason: 'Tác giả không còn bản nào' })).body).toEqual({ state: 'lost' });
    expect(await row(other.id)).toMatchObject({ fixity_state: 'lost' });
    expect((await call(keeper, 'GET', '/v1/preservation/fixity')).body).toMatchObject({ lost: 1, missing: 0 });
    expect(await check(a)).toBe(1); // chỉ còn bản đọc chờ kiểm lại; tệp lost không bị kiểm nữa
    expect((await row(other.id)).fixity_state).toBe('lost');
    const audits = await admin.query(`SELECT action FROM platform.audit_log WHERE tenant_id = $1 AND action LIKE 'repository.file.fixity_%' ORDER BY at, id`, [a.id]);
    expect(audits.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['repository.file.fixity_restored', 'repository.file.fixity_accepted_loss', 'repository.file.fixity_reprocessed']));
  });

  it('Cài đặt: đọc có mặc định, ghi kiểm giới hạn và audit', async () => {
    await clean(a);
    await flag(a, 'preservation');
    expect((await call(keeper, 'GET', '/v1/preservation/settings')).body).toMatchObject({
      enabled: true, settings: { windowStartHour: 22, windowEndHour: 5, maxMbps: 8, intervalDays: 90 }, defaults: { maxMbps: 8 } });
    const bad = await call(keeper, 'PUT', '/v1/preservation/settings', { windowStartHour: 24, windowEndHour: 5, maxMbps: 0, intervalDays: 3 });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.fields).sort()).toEqual(['intervalDays', 'maxMbps', 'windowStartHour']);
    const good = { windowStartHour: 1, windowEndHour: 6, maxMbps: 4, intervalDays: 60 };
    expect((await call(keeper, 'PUT', '/v1/preservation/settings', good)).body).toEqual(good);
    expect((await call(keeper, 'GET', '/v1/preservation/settings')).body.settings).toEqual(good);
    expect((await call(keeperB, 'GET', '/v1/preservation/settings')).body.settings).toMatchObject({ maxMbps: 1000 }); // trường B giữ cài đặt của B
    expect((await admin.query(`SELECT 1 FROM platform.audit_log WHERE tenant_id = $1 AND action = 'preservation.setting.updated'`, [a.id])).rowCount).toBe(1);
  });
});
