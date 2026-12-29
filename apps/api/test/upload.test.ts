import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ObjectMissingError, ObjectStorage, provisionTenant } from '@unilib/storage';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/database.js';
import { decide, type Resource } from '../src/modules/access/decide.js';
import { Policies, statusFor } from '../src/modules/access/policies.js';
import { parsePolicy } from '../src/modules/access/public.js';
import { findJobs } from '../src/jobs/background-job.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { Ingestion } from '../src/modules/repository/ingestion.js';
import { VirusScanner } from '../src/modules/repository/virus-scanner.js';
import { createPool } from '../src/database/pool.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { TenantDirectory } from '../src/tenancy/tenant-directory.js';
import { TenantRunner } from '../src/tenancy/tenant-runner.js';
import { EICAR, makePdf } from './pdf.mjs';
import { ensurePages } from './pages.js';
import { createSchool, type School } from './schools.js';

// PostgreSQL, SeaweedFS và ClamAV đều là bản thật.
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const KEY = 'k'.repeat(40);
const PART = 8 * 1024 * 1024;
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-tai-'));
const pdf = makePdf({ pages: 3 });

interface User { readonly school: School; readonly token: string; readonly id: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let lan: User; // biên mục toàn trường A
let minh: User; // biên mục toàn trường A
let branch: User; // chỉ biên mục ở một cơ sở của trường A
let other: User; // biên mục toàn trường B
let kho: ObjectStorage;

async function makeUser(school: School, client: 'admin' | 'web', role?: string, library: string | null = null): Promise<User> {
  const sub = randomUUID();
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, $3) RETURNING id`, [school.id, sub, `Người ${sub.slice(0, 4)}`]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, rows[0].id, role, library]);
  return { school, token: await idp.accessToken(sub, `${client}-${school.slug}`), id: rows[0].id };
}
async function call(user: User | School, method: 'GET' | 'POST' | 'PUT', path: string, body?: object, headers: Record<string, string> = {}) {
  const [school, token] = 'token' in user ? [user.school, user.token] : [user, null];
  const reply = await app.inject({
    method, url: path.startsWith('/') ? path : `/v1/cataloging/${path}`,
    headers: {
      host: school.host, ...(token && { authorization: `Bearer ${token}` }),
      ...(Buffer.isBuffer(body) && { 'content-type': 'application/octet-stream' }), ...headers,
    },
    ...(body && { payload: body }),
  });
  return { status: reply.statusCode, body: /json/.test(String(reply.headers['content-type'])) ? reply.json() : null, text: reply.body };
}

const OPEN = { level: 'open', basis: 'open_licence', licenceName: 'CC BY 4.0' };
const READ = { level: 'read_online', basis: 'author_grant', licenceName: 'Thoả thuận với tác giả', validFrom: '2020-01-01' };
async function record(school: School, visibility = 'public'): Promise<string> {
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, 'book', 'Sách thử', $2, CASE WHEN $2 = 'public' THEN now() END) RETURNING id`,
    [school.id, visibility]);
  return rows[0].id;
}
/** Gửi tệp như trình duyệt, không chờ quét. */
async function send(user: User, path: string, content: Buffer, input: object = {}) {
  const begun = await call(user, 'POST', path, { fileName: 'sach.pdf', size: content.length, label: 'Toàn văn', policy: READ, ...input });
  expect(begun.status, begun.text).toBe(201);
  const { id } = begun.body;
  let last = begun;
  for (let n = 1; (n - 1) * PART < content.length && last.body.state === 'receiving'; n++) {
    last = await call(user, 'PUT', `uploads/${id}/parts/${n}`, content.subarray((n - 1) * PART, n * PART));
    expect(last.status, last.text).toBe(200);
  }
  if (last.body.state === 'receiving') last = await call(user, 'POST', `uploads/${id}/finish`);
  return last.body as { id: string; objectId: string; state: string; problem: string | null };
}
const inSchool = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);
const quiet = new AbortController().signal;
const work = (school: School, ingestion = app.get(Ingestion, { strict: false }), only: string | null = null, signal = quiet) =>
  inSchool(school, () => ingestion.next(signal, only));
const cleanUp = (school: School) => inSchool(school, () => app.get(Ingestion, { strict: false }).cleanUp());
const row = async (id: string) => (await admin.query('SELECT * FROM repository.upload WHERE id = $1', [id])).rows[0];
const parts = async (school: School, id: string, count = 1) => {
  const found: number[] = [];
  for (let n = 1; n <= count; n++) {
    await kho.get(school.slug, 'quarantine', `${id}/${n}`).then(({ body }) => (body.destroy(), found.push(n)), (error) => {
      if (!(error instanceof ObjectMissingError)) throw error;
    });
  }
  return found;
};
/** Tải lên rồi xử lý xong, trả về mã tài liệu số. */
async function publish(user: User, instanceId: string, policy: object = READ, content = pdf): Promise<string> {
  const sent = await send(user, `records/${instanceId}/uploads`, content, { policy });
  await work(user.school, undefined, sent.id);
  expect((await row(sent.id)).state).toBe('done');
  return sent.objectId;
}
const section = async (user: User, instanceId: string) => (await call(user, 'GET', `records/${instanceId}/online`)).body;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'tma'), await createSchool(admin, 'tmb')];
  await Promise.all([a, b].map(async (school) => {
    await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'media', true, now())`, [`media.${school.host}`, school.id]);
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' }]);
    await provisionTenant(school.slug, { endpoint: S3, admin: S3_ADMIN, secretsDir, retentionDays: 1 });
  }));
  const library = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).rows[0].id;
  [lan, minh, branch, other] = await Promise.all([
    makeUser(a, 'admin', 'cataloger'), makeUser(a, 'admin', 'cataloger'), makeUser(a, 'admin', 'cataloger', library), makeUser(b, 'admin', 'cataloger'),
  ]);
  Object.assign(process.env, {
    DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: KEY, S3_ENDPOINT: S3, SECRETS_DIR: secretsDir,
  });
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

describe('Ai được làm', () => {
  it('Chưa đăng nhập, sai vai trò, sai ứng dụng, chỉ phụ trách một cơ sở: đều bị chặn', async () => {
    const instanceId = await record(a);
    const objectId = await publish(lan, instanceId);
    const { id } = await send(lan, `records/${instanceId}/uploads`, pdf);
    const body = { fileName: 'x.pdf', size: 10, label: 'x', policy: READ, version: 1 };
    const writes: ['POST' | 'PUT', string, object][] = [
      ['POST', `records/${instanceId}/uploads`, body], ['POST', `digital-objects/${objectId}/uploads`, body], ['PUT', `digital-objects/${objectId}/policy`, body],
      ['POST', `digital-objects/${objectId}/close`, {}], ['PUT', `uploads/${id}/parts/1`, pdf], ['POST', `uploads/${id}/finish`, {}],
      ['POST', `uploads/${id}/cancel`, {}], ['POST', `uploads/${id}/retry`, {}],
    ];
    const [reader, desk, web] = [await makeUser(a, 'admin'), await makeUser(a, 'admin', 'circulation_desk'), await makeUser(a, 'web', 'cataloger')];
    for (const [method, path, payload] of writes) {
      expect((await call(a, method, path, payload)).status, path).toBe(401);
      for (const who of [reader, desk, web, branch]) expect((await call(who, method, path, payload)).status, path).toBe(403);
    }
    for (const who of [reader, desk, web]) expect((await call(who, 'GET', `records/${instanceId}/online`)).status).toBe(403);
    expect(await section(branch, instanceId)).toMatchObject({ editable: false, documents: [{ id: objectId }] });
    expect((await row(id)).state).toBe('queued');
    await work(a, undefined, id);
  });

  it('Gọi chéo trường: không thấy, không tải lên, không đổi, không huỷ được', async () => {
    const instanceId = await record(a);
    const objectId = await publish(lan, instanceId);
    const { id } = (await call(lan, 'POST', `records/${instanceId}/uploads`, { fileName: 'x.pdf', size: pdf.length, label: 'x', policy: READ })).body;
    const body = { fileName: 'x.pdf', size: 10, label: 'x', policy: OPEN, version: 1 };
    for (const [method, path, payload] of [
      ['GET', `records/${instanceId}/online`, undefined], ['POST', `records/${instanceId}/uploads`, body], ['POST', `digital-objects/${objectId}/uploads`, body],
      ['PUT', `digital-objects/${objectId}/policy`, body], ['POST', `digital-objects/${objectId}/close`, {}], ['PUT', `uploads/${id}/parts/1`, pdf],
      ['POST', `uploads/${id}/finish`, {}], ['POST', `uploads/${id}/cancel`, {}], ['POST', `uploads/${id}/retry`, {}],
    ] as const) expect((await call(other, method, path, payload)).status, path).toBe(404);
    expect((await section(lan, instanceId)).documents[0].policy).toMatchObject({ version: 1, settings: { level: 'read_online' } });
    // Worker của trường B không nhận việc của trường A.
    await call(lan, 'PUT', `uploads/${id}/parts/1`, pdf);
    await call(lan, 'POST', `uploads/${id}/finish`);
    expect(await work(b, undefined, id)).toBe(false);
    // Đồng nghiệp không gửi tiếp được vào lượt của người khác, nhưng huỷ hộ được.
    expect((await call(minh, 'PUT', `uploads/${id}/parts/1`, pdf)).status).toBe(404);
    expect((await call(minh, 'POST', `uploads/${id}/cancel`)).body.state).toBe('cancelled');
  });
});

describe('Tải tệp mới', () => {
  it('Chưa quét xong thì bạn đọc chưa thấy gì; xong thì đọc được, có lịch sử, khu cách ly sạch', async () => {
    const instanceId = await record(a);
    const sent = await send(lan, `records/${instanceId}/uploads`, pdf, { fileName: 'C:\\Sách/đại số.pdf' });
    expect(sent.state).toBe('queued');
    expect((await call(a, 'GET', `/v1/instances/${instanceId}/readings`)).body).toEqual([]);
    expect((await call(a, 'GET', `/v1/digital-objects/${sent.objectId}`)).status).toBe(404);
    expect(await section(minh, instanceId)).toMatchObject({ documents: [], uploads: [{ id: sent.id, state: 'queued', mine: false, by: expect.stringMatching(/^Người/), cancellable: true }] });
    expect(await work(a)).toBe(true);
    const now = await section(lan, instanceId);
    expect(now).toMatchObject({
      editable: true, uploads: [],
      documents: [{ id: sent.objectId, label: 'Toàn văn', versions: [{ version: 1, pages: 3, size: pdf.length, hasText: true }], policy: { version: 1, status: 'ok', settings: { ...READ, affiliations: null, validUntil: null } } }],
    });
    expect((await call(a, 'GET', `/v1/instances/${instanceId}/readings`)).body).toMatchObject([{ id: sent.objectId, reason: 'sign_in' }]);
    expect(await parts(a, sent.id)).toEqual([]);
    const history = (await call(lan, 'GET', `records/${instanceId}/history`)).body;
    expect(history).toMatchObject([{ action: 'repository.file.ingested', by: expect.stringMatching(/^Người/), detail: { file: 'C: Sách đại số.pdf', version: 1, object: 'Toàn văn', policy: { level: 'read_online' } } }]);
    expect(JSON.stringify(now)).not.toMatch(/8333|quarantine|storage|accessKey/i);
  });

  it('Không khai quyền: mặc định không ai đọc được. Bản quét không có chữ thì được đánh dấu', async () => {
    const instanceId = await record(a);
    await publish(lan, instanceId, { level: 'closed' }, makePdf({ text: false }));
    const { documents } = await section(lan, instanceId);
    expect(documents).toMatchObject([{ versions: [{ hasText: false }], policy: { version: 0, settings: null, status: 'closed' } }]);
    expect((await call(a, 'GET', `/v1/instances/${instanceId}/readings`)).body).toEqual([]);
  });

  it('Tệp xấu: nói rõ vì sao, không vào kho, không để lại tệp tạm (tệp nhiễm giữ ở khu cách ly 7 ngày)', async () => {
    const instanceId = await record(a);
    const cases: [string, Buffer, string, RegExp][] = [
      ['nhiễm virus', makePdf({ attachment: EICAR }), 'infected', /mã độc.*Eicar/i],
      ['JavaScript', makePdf({ javascript: true }), 'rejected', /JavaScript/],
      ['tệp đính kèm', makePdf({ attachment: 'xin chao' }), 'rejected', /đính kèm/],
      ['giả đuôi .pdf', Buffer.from('MZ chương trình'), 'rejected', /không phải PDF/],
      ['hỏng', Buffer.from('%PDF-1.7 rác'), 'rejected', /hỏng/],
      ['có mật khẩu', encrypted(), 'rejected', /mật khẩu/],
    ];
    for (const [name, content, state, problem] of cases) {
      const sent = await send(lan, `records/${instanceId}/uploads`, content);
      if (sent.state === 'queued') await work(a, undefined, sent.id);
      const [upload] = (await section(lan, instanceId)).uploads;
      expect(upload, name).toMatchObject({ id: sent.id, state, problem: expect.stringMatching(problem) });
      if (state === 'rejected') await cleanUp(a);
      expect(await parts(a, sent.id), name).toEqual(state === 'infected' ? [1] : []);
      expect((await admin.query('SELECT 1 FROM repository.digital_object WHERE instance_id = $1', [instanceId])).rowCount).toBe(0);
      expect((await call(minh, 'POST', `uploads/${sent.id}/cancel`)).status).toBe(200); // cất lời báo đi
    }
    expect((await section(lan, instanceId)).uploads).toEqual([]);
    const history = (await call(lan, 'GET', `records/${instanceId}/history`)).body;
    expect(history).toMatchObject([{ action: 'repository.file.infected', detail: { file: 'sach.pdf' } }]);
  });

  it('Quá dung lượng: chặn trước khi nhận; khai gian cỡ thì chặn ngay ở phần thừa', async () => {
    const path = `records/${await record(a)}/uploads`;
    const begin = (size: unknown) => call(lan, 'POST', path, { fileName: 'x.pdf', size, label: 'x', policy: READ });
    for (const size of [200 * 1024 * 1024 + 1, 0, -1, 1.5, '10', null]) expect((await begin(size)).body?.fields?.file, String(size)).toMatch(/200 MB|trống/);
    const { id } = (await begin(100)).body;
    const put = (n: number, size: number) => call(lan, 'PUT', `uploads/${id}/parts/${n}`, Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(size - 5)]));
    expect((await put(1, 101)).status).toBe(422);
    expect((await put(1, 99)).status).toBe(422);
    expect((await put(1, 11 * 1024 * 1024)).status).toBe(413);
    expect(await parts(a, id)).toEqual([]);
    expect((await put(1, 100)).body).toMatchObject({ received: 1 });
    expect((await put(2, 100)).status).toBe(409);
  });

  it('Hạn mức dung lượng của trường: tính cả hai bản cất và lượt đang tải; hai người cùng giành chỗ cuối thì chỉ một người được', async () => {
    const instanceId = await record(a);
    const path = `records/${instanceId}/uploads`;
    const begin = (user: User, p = path) => call(user, 'POST', p, { fileName: 'x.pdf', size: pdf.length, label: 'x', policy: READ });
    const used = async (school: School) => Number((await admin.query(
      `SELECT (SELECT coalesce(sum(byte_size), 0) FROM repository.file WHERE tenant_id = $1)
            + 2 * (SELECT coalesce(sum(byte_size), 0) FROM repository.upload WHERE tenant_id = $1
                     AND state IN ('receiving','queued','scanning','storing')) AS n`, [school.id])).rows[0].n);
    const limit = (school: School, bytes: number | null) =>
      admin.query(`UPDATE tenancy.tenant SET storage_bytes = coalesce($2, 1099511627776) WHERE id = $1`, [school.id, bytes]);
    try {
      await limit(a, (await used(a)) + 3 * pdf.length); // đủ cho một tệp (hai bản), không đủ cho hai
      const first = await begin(lan);
      expect(first.status, first.text).toBe(201);
      const refused = await begin(minh);
      expect(refused.status).toBe(422);
      expect(refused.body.fields.file).toMatch(/hết dung lượng được cấp .* GB trên .* GB.*quản trị nền tảng/);
      expect((await call(lan, 'POST', `uploads/${first.body.id}/cancel`)).body.state).toBe('cancelled');
      // Đã huỷ thì trả lại chỗ. Hai người bắt đầu cùng lúc: đúng một người được.
      const both = await Promise.all([begin(lan), begin(minh)]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
      const owner = both[0]!.status === 201 ? lan : minh;
      const kept = both.find((r) => r.status === 201)!.body;
      // Tệp vào kho thì tính bằng chính các bản đã cất, vẫn không còn chỗ.
      expect((await call(owner, 'PUT', `uploads/${kept.id}/parts/1`, pdf)).status).toBe(200);
      await call(owner, 'POST', `uploads/${kept.id}/finish`);
      await work(a, undefined, kept.id);
      expect((await row(kept.id)).state).toBe('done');
      expect((await begin(lan)).status).toBe(422);
      expect((await call(other, 'POST', `records/${await record(b)}/uploads`, { fileName: 'x.pdf', size: pdf.length, label: 'x', policy: READ })).status)
        .toBe(201); // trường khác không bị ảnh hưởng
    } finally {
      await limit(a, null);
    }
  });

  it('Nhiều phần: gửi lại phần cũ không hỏng, sai thứ tự bị chặn, thiếu phần không kết thúc được; ghép đúng từng byte', async () => {
    const instanceId = await record(a);
    const big = makePdf({ pages: 4, padding: 5 * 1024 * 1024 });
    const count = Math.ceil(big.length / PART);
    expect(count).toBe(3);
    const { id, objectId } = (await call(lan, 'POST', `records/${instanceId}/uploads`, { fileName: 'x.pdf', size: big.length, label: 'x', policy: READ })).body;
    const put = (n: number) => call(lan, 'PUT', `uploads/${id}/parts/${n}`, big.subarray((n - 1) * PART, n * PART));
    expect((await put(2)).body).toMatchObject({ code: 'order', received: 0 });
    // Trình duyệt gửi lại vì mất câu trả lời: hai lần cùng lúc cũng chỉ tính một.
    expect((await Promise.all([put(1), put(1)])).map(({ status }) => status)).toEqual([200, 200]);
    expect((await call(lan, 'POST', `uploads/${id}/finish`)).status).toBe(409);
    await put(2);
    expect((await put(1)).body.received).toBe(2);
    await put(3);
    const ends = await Promise.all([1, 2].map(() => call(lan, 'POST', `uploads/${id}/finish`)));
    expect(ends.map(({ body }) => body.state)).toEqual(['queued', 'queued']);
    await work(a, undefined, id);
    for (const [bucket, role] of [['serving', 'reading'], ['originals', 'original']] as const) {
      const chunks: Buffer[] = [];
      for await (const chunk of (await kho.get(a.slug, bucket, `${objectId}/1/${role}`)).body) chunks.push(chunk as Buffer);
      expect(Buffer.concat(chunks).equals(big)).toBe(true);
    }
    expect(await parts(a, id, count)).toEqual([]);
  });

  it('Quyền nhập sai: chỉ đúng mục sai, chưa mở lượt tải nào', async () => {
    const instanceId = await record(a);
    const fields = async (policy: unknown, label = 'x') =>
      Object.keys((await call(lan, 'POST', `records/${instanceId}/uploads`, { fileName: 'x.pdf', size: 10, label, policy })).body.fields ?? {}).sort();
    expect(await fields(undefined, ' ')).toEqual(['basis', 'label', 'level', 'licenceName']);
    expect(await fields({ ...READ, level: 'controlled_loan' })).toEqual(['concurrentLimit']);
    expect(await fields({ ...READ, affiliations: [] })).toEqual(['affiliations']);
    expect(await fields({ ...READ, affiliations: ['lecturer', 'root'] })).toEqual(['affiliations']);
    expect(await fields({ ...READ, validUntil: '2020-01-01' })).toEqual(['validUntil']);
    expect(await fields({ ...READ, validUntil: '2027-02-30' })).toEqual(['validUntil']);
    expect(await fields({ ...READ, validUntil: '2027-01-01', embargoUntil: '2027-01-01' })).toEqual(['embargoUntil']);
    expect(await fields({ ...READ, allowDownload: 'yes' })).toEqual(['allowDownload']);
    expect((await admin.query('SELECT 1 FROM repository.upload WHERE instance_id = $1', [instanceId])).rowCount).toBe(0);
  });
});

describe('Đứt giữa chừng', () => {
  it('Đóng thẻ khi đang gửi: hết hạn thì tự huỷ và dọn sạch; phần gửi trễ cũng không sót', async () => {
    const instanceId = await record(a);
    const big = makePdf({ pages: 2, padding: 5 * 1024 * 1024 });
    const { id } = (await call(lan, 'POST', `records/${instanceId}/uploads`, { fileName: 'x.pdf', size: big.length, label: 'x', policy: READ })).body;
    await call(lan, 'PUT', `uploads/${id}/parts/1`, big.subarray(0, PART));
    await cleanUp(a);
    expect((await row(id)).state).toBe('receiving'); // còn mới, chưa đụng tới
    await admin.query(`UPDATE repository.upload SET updated_at = now() - interval '61 minutes' WHERE id = $1`, [id]);
    await cleanUp(a);
    expect(await row(id)).toMatchObject({ state: 'cancelled', cleaned_at: expect.any(Date) });
    expect(await parts(a, id, 2)).toEqual([]);
    expect((await call(lan, 'PUT', `uploads/${id}/parts/2`, big.subarray(PART))).body.code).toBe('stopped');
    // Một phần đang bay lúc bị huỷ, tới kho sau khi đã dọn.
    await new ObjectStorage(S3, secretsDir, 'upload').put(a.slug, 'quarantine', `${id}/2`, Buffer.from('x'), 1, 'x');
    await admin.query(`UPDATE repository.upload SET updated_at = now() - interval '2 days' WHERE id = $1`, [id]);
    await cleanUp(a);
    expect(await parts(a, id, 2)).toEqual([]);
    expect(await row(id)).toBeUndefined();
  });

  it.each([{ clean: true }, { clean: false, found: 'Thu' }])('Huỷ khi đang quét, máy quét trả lời sau (%o): vẫn là đã huỷ, không vào kho', async (answer) => {
    const instanceId = await record(a);
    const sent = await send(lan, `records/${instanceId}/uploads`, pdf);
    const slow = new Ingestion(app.get(Database), app.get(TenantContext), kho, {
      scan: async (chunks: AsyncIterable<Buffer>) => {
        for await (const _ of chunks);
        expect((await call(lan, 'POST', `uploads/${sent.id}/cancel`)).status).toBe(200);
        return answer;
      },
    } as unknown as VirusScanner, app.get(Policies, { strict: false }));
    await work(a, slow, sent.id);
    expect((await row(sent.id)).state).toBe('cancelled');
    expect((await section(lan, instanceId)).documents).toEqual([]);
    await expect(kho.get(a.slug, 'originals', `${sent.objectId}/1/original`)).rejects.toThrow(ObjectMissingError);
  });

  it('Tệp ở khu cách ly bị tráo sau khi quét: không cất thứ chưa quét vào kho', async () => {
    const instanceId = await record(a);
    const sent = await send(lan, `records/${instanceId}/uploads`, pdf);
    const swapped = makePdf({ pages: 3, attachment: null, padding: 1 }).subarray(0, pdf.length);
    const swapping = new Ingestion(app.get(Database), app.get(TenantContext), kho, {
      scan: async (chunks: AsyncIterable<Buffer>) => {
        for await (const _ of chunks);
        await new ObjectStorage(S3, secretsDir, 'upload').put(a.slug, 'quarantine', `${sent.id}/1`, swapped, swapped.length, 'x');
        return { clean: true };
      },
    } as unknown as VirusScanner, app.get(Policies, { strict: false }));
    await work(a, swapping, sent.id);
    expect((await section(lan, instanceId)).documents).toEqual([]);
    await expect(kho.get(a.slug, 'serving', `${sent.objectId}/1/reading`)).rejects.toThrow(ObjectMissingError);
  });

  it('Máy quét virus hỏng: không nhận bừa, tự thử lại, hết lượt thì báo; bấm thử lại là xong', async () => {
    const instanceId = await record(a);
    const sent = await send(lan, `records/${instanceId}/uploads`, pdf);
    const broken = new Ingestion(app.get(Database), app.get(TenantContext), kho, new VirusScanner('127.0.0.1', 1), app.get(Policies, { strict: false }));
    await work(a, broken, sent.id);
    expect(await row(sent.id)).toMatchObject({ state: 'queued', attempts: 1, problem: expect.stringMatching(/tự thử lại/) });
    expect(await work(a, broken, sent.id)).toBe(false); // phải đợi một lúc mới thử lại
    await admin.query('UPDATE repository.upload SET next_at = now(), attempts = 6 WHERE id = $1', [sent.id]);
    await work(a, broken, sent.id);
    expect((await section(lan, instanceId)).uploads).toMatchObject([{ state: 'failed' }]);
    expect((await call(lan, 'POST', `uploads/${sent.id}/retry`)).body.state).toBe('queued');
    await work(a, undefined, sent.id);
    expect((await section(lan, instanceId)).documents).toHaveLength(1);
  });

  it('Worker chết giữa lúc cất: lượt khác làm lại, chỉ có một phiên bản; lượt cũ tỉnh lại không ghi đè', async () => {
    const instanceId = await record(a);
    const sent = await send(lan, `records/${instanceId}/uploads`, pdf);
    let first = true;
    const dying = new Proxy(kho, {
      get: (target, name) => name === 'put'
        ? async (...args: Parameters<ObjectStorage['put']>) => {
            await target.put(...args);
            if (!first || args[1] !== 'serving') return;
            first = false;
            // Coi như tiến trình đã treo: hết hạn giữ việc, một worker khác nhận và làm xong trước.
            await admin.query('UPDATE repository.upload SET next_at = now() WHERE id = $1', [sent.id]);
            expect(await work(a, undefined, sent.id)).toBe(true);
          }
        : Reflect.get(target, name).bind?.(target) ?? Reflect.get(target, name),
    });
    await work(a, new Ingestion(app.get(Database), app.get(TenantContext), dying, new VirusScanner('127.0.0.1', 3310), app.get(Policies, { strict: false })), sent.id);
    expect(await row(sent.id)).toMatchObject({ state: 'done', attempts: 2, version: 1 });
    expect((await section(lan, instanceId)).documents).toMatchObject([{ versions: [{ version: 1 }] }]);
    expect((await call(lan, 'GET', `records/${instanceId}/history`)).body).toHaveLength(1);
  });

  it('Worker thật: tắt giữa lúc quét thì trả việc lại, worker sau làm tiếp', async () => {
    const instanceId = await record(a);
    const sent = await send(lan, `records/${instanceId}/uploads`, pdf);
    const { server, port } = await silentServer();
    // Worker có tài khoản riêng: API không đi qua mọi trường được.
    const pool = createPool({ url: inject('workerUrl'), max: 1 });
    const make = (clamdPort: number) => new JobRunner(new TenantRunner(new TenantDirectory(pool), app.get(TenantContext)),
      findJobs([new Ingestion(app.get(Database), app.get(TenantContext), kho, new VirusScanner('127.0.0.1', clamdPort), app.get(Policies, { strict: false }))]));
    const stuck = make(port); // máy quét nhận tệp rồi im lặng
    stuck.start();
    await expect.poll(async () => (await row(sent.id)).state, { timeout: 10_000 }).toBe('scanning');
    const at = performance.now();
    await stuck.stop();
    expect(performance.now() - at).toBeLessThan(3_000);
    expect(await row(sent.id)).toMatchObject({ state: 'queued', attempts: 0, problem: null });
    server.close();
    const next = make(3310);
    next.start();
    await expect.poll(async () => (await row(sent.id)).state, { timeout: 15_000 }).toBe('done');
    await next.stop();
    await pool.end();
  });
});

describe('Phiên bản mới', () => {
  it('Người đang đọc giữ bản cũ, người mở sau thấy bản mới; quyền không đổi; hai người cùng tải thì hai số khác nhau', async () => {
    const instanceId = await record(a);
    const objectId = await publish(lan, instanceId, OPEN);
    const reader = await openReader(objectId);
    const [two, three] = [makePdf({ pages: 5 }), makePdf({ pages: 6 })];
    const sent = await Promise.all([send(lan, `digital-objects/${objectId}/uploads`, two, { policy: { level: 'closed' } }), send(minh, `digital-objects/${objectId}/uploads`, three)]);
    await Promise.all(sent.map(({ id }) => work(a, undefined, id)));
    const { documents } = await section(lan, instanceId);
    expect(documents).toHaveLength(1);
    expect(documents[0].versions.map(({ version }: { version: number }) => version)).toEqual([3, 2, 1]);
    expect(documents[0].policy).toMatchObject({ version: 1, settings: { level: 'open' } });
    expect(new Set(documents[0].versions.map(({ pages }: { pages: number }) => pages))).toEqual(new Set([3, 5, 6]));
    expect(await reader()).toMatchObject({ ok: true, size: pdf.length });
    expect(await (await openReader(objectId))()).toMatchObject({ ok: true, pages: documents[0].versions[0].pages });
  });
});

describe('Đổi quyền và ngừng cho đọc', () => {
  const change = (user: User, id: string, version: number, policy: object, label = 'Toàn văn') =>
    call(user, 'PUT', `digital-objects/${id}/policy`, { version, label, oldLabel: 'Toàn văn', policy });

  it('Người đang đọc bị ảnh hưởng ngay, đúng lý do của decide()', async () => {
    const instanceId = await record(a);
    const objectId = await publish(lan, instanceId, OPEN);
    const cases: [object, string][] = [
      [{ ...READ }, 'sign_in'], [{ ...OPEN, embargoUntil: '2199-01-01' }, 'embargo'], [{ ...OPEN, onsiteOnly: true }, 'offsite'],
      [{ ...OPEN, validFrom: '2020-01-01', validUntil: '2021-01-01' }, 'licence_expired'], [{ level: 'closed' }, 'closed'],
    ];
    let version = 1;
    for (const [policy, reason] of cases) {
      expect((await change(lan, objectId, version++, { ...OPEN, validFrom: '2020-01-01' })).status).toBe(200);
      const reader = await openReader(objectId);
      expect(await reader()).toMatchObject({ ok: true });
      const changed = await change(lan, objectId, version++, policy);
      expect(changed.status, changed.text).toBe(200);
      expect(await reader(), reason).toMatchObject({ ok: false, reason });
    }
  });

  it('Ngừng cho đọc: dừng người đang giữ chỗ, giữ nguyên giấy phép, có trong lịch sử; mở lại được', async () => {
    const instanceId = await record(a);
    const objectId = await publish(lan, instanceId, { ...READ, level: 'controlled_loan', concurrentLimit: 1 });
    const student = await makeUser(a, 'web');
    const reader = await openReader(objectId, student);
    expect(await reader()).toMatchObject({ ok: true });
    const closed = await call(minh, 'POST', `digital-objects/${objectId}/close`);
    expect(closed.body.documents[0].policy).toMatchObject({ version: 2, status: 'closed', settings: { level: 'closed', concurrentLimit: 1, licenceName: READ.licenceName } });
    expect(await reader()).toMatchObject({ ok: false, status: 403, reason: 'closed' });
    expect((await call(minh, 'POST', `digital-objects/${objectId}/close`)).body.documents[0].policy.version).toBe(2);
    const history = (await call(lan, 'GET', `records/${instanceId}/history`)).body;
    expect(history.map(({ action }: { action: string }) => action)).toEqual(['access.policy.close', 'repository.file.ingested']);
    // Người kia còn mở biểu mẫu cũ: không được vô tình mở lại.
    expect((await change(lan, objectId, 1, { ...READ, level: 'controlled_loan', concurrentLimit: 1 })).body.code).toBe('conflict');
    expect((await change(lan, objectId, 2, { ...READ, level: 'controlled_loan', concurrentLimit: 1 })).status).toBe(200);
    expect(await reader()).toMatchObject({ ok: true });
  });

  it('Giảm số người: người đang đọc được đọc tiếp, người mới phải chờ', async () => {
    const objectId = await publish(lan, await record(a), { ...READ, level: 'controlled_loan', concurrentLimit: 2 });
    const people = await Promise.all([1, 2, 3].map(() => makeUser(a, 'web')));
    const readers = [await openReader(objectId, people[0]), await openReader(objectId, people[1])];
    await change(lan, objectId, 1, { ...READ, level: 'controlled_loan', concurrentLimit: 1 });
    for (const reader of readers) expect(await reader()).toMatchObject({ ok: true });
    expect((await call(people[2]!, 'POST', '/v1/read-sessions', { objectId })).body).toMatchObject({ allow: false, reason: 'no_copies' });
  });

  it('Hai người cùng đổi: đúng một người được, người kia được báo; lịch sử có đúng một thay đổi', async () => {
    const instanceId = await record(a);
    for (const start of [READ, { level: 'closed' }]) { // có và chưa có chính sách
      const objectId = await publish(lan, instanceId, start);
      const version = 'basis' in start ? 1 : 0;
      const replies = await Promise.all([change(lan, objectId, version, { ...READ, level: 'authenticated', allowDownload: true }), change(minh, objectId, version, { ...READ, affiliations: ['lecturer'] })]);
      expect(replies.map(({ status }) => status).sort()).toEqual([200, 409]);
      const history = (await call(lan, 'GET', `records/${instanceId}/history`)).body;
      expect(history.filter(({ action, detail }: { action: string; detail: { objectId: string } }) => action === 'access.policy.update' && detail.objectId === objectId)).toHaveLength(1);
    }
  });

  it('Giấy phép dùng chung cho nhiều tài liệu: đổi ở một tài liệu không lây sang tài liệu khác', async () => {
    const instanceId = await record(a);
    const [one, two] = [await publish(lan, instanceId), await publish(lan, instanceId)];
    await admin.query(`UPDATE access.licence SET document_ref = 'HD-12' WHERE id = (SELECT licence_id FROM access.policy WHERE digital_object_id = $1)`, [one]);
    await admin.query('UPDATE access.policy SET licence_id = (SELECT licence_id FROM access.policy WHERE digital_object_id = $1) WHERE digital_object_id = $2', [one, two]);
    await change(lan, one, 1, { ...READ, licenceName: 'Hợp đồng mới', validUntil: '2199-01-01' });
    const { rows } = await admin.query(
      `SELECT p.digital_object_id AS id, l.name, l.document_ref AS ref FROM access.policy p JOIN access.licence l ON l.id = p.licence_id WHERE p.digital_object_id = ANY ($1)`, [[one, two]]);
    expect(rows).toEqual(expect.arrayContaining([{ id: one, name: 'Hợp đồng mới', ref: 'HD-12' }, { id: two, name: READ.licenceName, ref: 'HD-12' }]));
  });

  it('Đổi tên hiển thị; lưu mà không đổi gì thì không sinh lịch sử', async () => {
    const instanceId = await record(a);
    const objectId = await publish(lan, instanceId);
    expect((await change(lan, objectId, 1, READ, 'Phụ lục')).body.documents[0].label).toBe('Phụ lục');
    expect((await change(lan, objectId, 1, READ, 'Khác')).status).toBe(409); // tên cũ đã bị đổi
    await call(lan, 'PUT', `digital-objects/${objectId}/policy`, { version: 1, label: 'Phụ lục', oldLabel: 'Phụ lục', policy: READ });
    expect((await call(lan, 'GET', `records/${instanceId}/history`)).body.map(({ detail }: { detail: { changes?: object } }) => detail.changes))
      .toEqual([{ label: { from: 'Toàn văn', to: 'Phụ lục' } }, undefined]);
  });
});

it('Câu "ai đọc được" trên màn hình thủ thư không bao giờ trái với decide()', () => {
  const today = '2027-03-10';
  const base: Resource = {
    published: true, level: 'open', hasFile: true, licenceFrom: null, licenceUntil: null, embargoUntil: null, affiliations: null, courseIds: null,
    onsiteOnly: false, reviewing: false, restricted: false, cleared: false, exception: false, allowDownload: false, copies: { limit: 1, inUse: 1, mine: false },
  };
  const pick = <K extends keyof Resource>(key: K, ...values: Resource[K][]) => values.map((value) => ({ [key]: value }));
  let combos: Partial<Resource>[] = [{}];
  for (const options of [
    pick('published', true, false), pick('level', null, 'open', 'authenticated', 'read_online', 'controlled_loan', 'closed'), pick('hasFile', true, false),
    pick('licenceFrom', null, '2027-03-10', '2027-03-11'), pick('licenceUntil', null, '2027-03-10', '2027-03-11'), pick('embargoUntil', null, '2027-03-10', '2027-03-11'),
    pick('affiliations', null, [], ['lecturer']), pick('courseIds', null, ['c']), pick('onsiteOnly', true, false),
  ]) combos = combos.flatMap((left) => options.map((right) => ({ ...left, ...right })));
  for (const combo of combos) {
    const resource = { ...base, ...combo };
    const free = { ...resource, copies: { ...resource.copies, inUse: 0 } };
    const someone = [null, 'p'].some((personId) => [true, false].some((onsite) => decide(
      { signedIn: personId !== null, personId, affiliations: ['lecturer'], courseIds: ['c'] }, 'read', free, { today, onsite, pagesPerHour: 1 }).allow));
    expect(statusFor(resource, today) === 'ok', JSON.stringify(combo)).toBe(someone);
  }
  expect(parsePolicy({ level: 'closed' }, today)).toEqual({ settings: null });
});

/** Mở phiên đọc rồi trả về hàm hỏi quyền cho dải kế tiếp, như media-gateway. */
async function openReader(objectId: string, who: User | School = a) {
  let opened = await call(who, 'POST', '/v1/read-sessions', { objectId });
  if (opened.status === 503) { // tài liệu chỉ đọc được phát bằng ảnh trang, phải dựng xong
    await ensurePages(admin, objectId);
    opened = await call(who, 'POST', '/v1/read-sessions', { objectId });
  }
  expect(opened.body.allow, opened.text).toBe(true);
  const device = randomUUID();
  const grant = async (purpose: string, page?: number) =>
    (await call(a, 'POST', '/v1/media/grant', { ticket: opened.body.session.ticket, device, purpose, bytes: 10, ...(page && { page }) }, { authorization: `Bearer ${KEY}` })).body;
  expect((await grant('open')).ok).toBe(true);
  return () => (opened.body.session.mode === 'pages' ? grant('page', 1) : grant('content'));
}

/** Máy chủ nhận mọi thứ và không bao giờ trả lời. */
async function silentServer(): Promise<{ server: Server; port: number }> {
  const server = createServer({ allowHalfOpen: true }, (socket) => socket.on('error', () => {}).resume());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

/** PDF tự sinh có khai báo mã hoá với mật khẩu ngẫu nhiên, nên không ai mở được. */
function encrypted(): Buffer {
  const text = pdf.toString('latin1');
  const secret = 'ab'.repeat(32);
  return Buffer.from(text.replace('/Root 1 0 R', `/Root 1 0 R /ID [<${'00'.repeat(16)}> <${'00'.repeat(16)}>] /Encrypt << /Filter /Standard /V 2 /R 3 /Length 128 /P -4 /O <${secret}> /U <${secret}> >>`), 'latin1');
}
