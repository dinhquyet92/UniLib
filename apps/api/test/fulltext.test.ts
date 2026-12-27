import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ObjectStorage, provisionTenant } from '@unilib/storage';
import { TestIdp } from '@unilib/test-idp';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/database.js';
import { createPool } from '../src/database/pool.js';
import { Policies } from '../src/modules/access/policies.js';
import { Indexer } from '../src/modules/discovery/public.js';
import { PageIndexer } from '../src/modules/fulltext/public.js';
import { pageQuery } from '../src/modules/fulltext/text-search.js';
import { type FileProcessor, SandboxProcessor } from '../src/modules/repository/file-processor.js';
import { Ingestion } from '../src/modules/repository/ingestion.js';
import { Reprocessing } from '../src/modules/repository/reprocess.js';
import { inspectPdf } from '../src/modules/repository/pdf-inspector.js';
import { VirusScanner } from '../src/modules/repository/virus-scanner.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { TenantDirectory } from '../src/tenancy/tenant-directory.js';
import { TenantRunner } from '../src/tenancy/tenant-runner.js';
import { makePdf } from './pdf.mjs';
import { createSchool, type School } from './schools.js';

// PostgreSQL, SeaweedFS, ClamAV, OpenSearch và bộ xử lý cách ly đều là bản thật.
// Dựng ảnh trước: docker build -t unilib/file-processor:dev apps/file-processor
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const OPENSEARCH = process.env.TEST_OPENSEARCH_URL ?? 'http://127.0.0.1:9200';
const IMAGE = process.env.TEST_FILE_PROCESSOR_IMAGE ?? 'unilib/file-processor:dev';
const RUNTIME = process.env.FILE_PROCESSOR_RUNTIME ?? 'docker';
const PART = 8 * 1024 * 1024;
const scan = readFileSync(new URL('./fixtures/ban-quet.pdf', import.meta.url));
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-ocr-'));

interface User { readonly school: School; readonly token: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let worker: Pool;
let runner: TenantRunner;
let kho: ObjectStorage;
let a: School;
let b: School;
let lan: User; // biên mục toàn trường A
let other: User; // biên mục toàn trường B
let reader: User; // bạn đọc của trường A, có hồ sơ

async function makeUser(school: School, client: 'admin' | 'web', role?: string): Promise<User> {
  const sub = randomUUID();
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người thử') RETURNING id`, [school.id, sub]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, rows[0].id, role]);
  return { school, token: await idp.accessToken(sub, `${client}-${school.slug}`) };
}
async function call(who: User | School, method: 'GET' | 'POST' | 'PUT', path: string, body?: object) {
  const [school, token] = 'token' in who ? [who.school, who.token] : [who, null];
  const reply = await app.inject({
    method, url: path.startsWith('/') ? path : `/v1/cataloging/${path}`,
    headers: { host: school.host, ...(token && { authorization: `Bearer ${token}` }), ...(Buffer.isBuffer(body) && { 'content-type': 'application/octet-stream' }) },
    ...(body && { payload: body }),
  });
  return { status: reply.statusCode, body: /json/.test(String(reply.headers['content-type'])) ? reply.json() : null, text: reply.body };
}

const OPEN = { level: 'open', basis: 'open_licence', licenceName: 'CC BY 4.0' };
const MEMBERS = { level: 'read_online', basis: 'author_grant', licenceName: 'Thoả thuận với tác giả', validFrom: '2020-01-01' };
async function record(school: School, title: string): Promise<string> {
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, 'thesis', $2, 'public', now()) RETURNING id`, [school.id, title]);
  return rows[0].id;
}
async function send(user: User, path: string, content: Buffer, input: object = {}) {
  const begun = await call(user, 'POST', path, { fileName: 'luan-van.pdf', size: content.length, label: 'Toàn văn', policy: OPEN, ...input });
  expect(begun.status, begun.text).toBe(201);
  let last = begun;
  for (let n = 1; (n - 1) * PART < content.length && last.body.state === 'receiving'; n++) {
    last = await call(user, 'PUT', `uploads/${begun.body.id}/parts/${n}`, content.subarray((n - 1) * PART, n * PART));
  }
  if (last.body.state === 'receiving') last = await call(user, 'POST', `uploads/${begun.body.id}/finish`);
  return last.body as { id: string; objectId: string };
}
const inSchool = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);
const quiet = new AbortController().signal;
const ingestion = (processor: FileProcessor | null) =>
  new Ingestion(app.get(Database), app.get(TenantContext), kho, new VirusScanner('127.0.0.1', 3310), app.get(Policies, { strict: false }), processor);
const work = (school: School, id: string, using = app.get(Ingestion, { strict: false })) => inSchool(school, () => using.next(quiet, id));
const upload = async (id: string) => (await admin.query('SELECT * FROM repository.upload WHERE id = $1', [id])).rows[0];
const files = async (objectId: string) =>
  (await admin.query('SELECT * FROM repository.file WHERE digital_object_id = $1 ORDER BY version, role', [objectId])).rows;
const pageText = async (objectId: string) =>
  (await admin.query(`SELECT t.page, t.body, f.version FROM repository.page_text t JOIN repository.file f ON f.id = t.file_id
                       WHERE f.digital_object_id = $1 ORDER BY f.version, t.page`, [objectId])).rows;
const bytes = async (school: School, bucket: 'originals' | 'serving', key: string) => {
  const parts: Buffer[] = [];
  for await (const chunk of (await kho.get(school.slug, bucket, key)).body) parts.push(chunk as Buffer);
  return Buffer.concat(parts);
};
/** Một khối dữ liệu thành dòng chảy, như inspectPdf nhận từ kho. */
async function* chunks(data: Buffer) {
  yield data;
}
const sha = (data: Buffer) => createHash('sha256').update(data).digest();
/** Tải lên và xử lý xong; trả về mã tài liệu số. */
async function publish(user: User, instanceId: string, content: Buffer, policy: object = OPEN): Promise<string> {
  const sent = await send(user, `records/${instanceId}/uploads`, content, { policy });
  await work(user.school, sent.id);
  expect((await upload(sent.id)).state).toBe('done');
  return sent.objectId;
}
const opensearch = (method: string, path: string) => fetch(OPENSEARCH + path, { method });
async function sync(...schools: School[]) {
  for (const school of schools) {
    await runner.runFor(school.id, async () => {
      while ((await app.get(Indexer).drain()) > 0);
      while ((await app.get(PageIndexer).drain()) > 0);
    });
    await opensearch('POST', `/${school.slug}-instance,${school.slug}-pages/_refresh?ignore_unavailable=true`);
  }
}
const plain = (segments: { text: string; match: boolean }[]) => segments.map(({ text, match }) => (match ? `[${text}]` : text)).join('');
async function searchFor(who: User | School, q: string) {
  const reply = await call(who, 'GET', `/v1/search?q=${encodeURIComponent(q)}`);
  expect(reply.status, reply.text).toBe(200);
  return reply.body.results as { id: string; inText: { objectId: string; page: number; pages: number; excerpt: { text: string; match: boolean }[] } | null }[];
}

beforeAll(async () => {
  execFileSync(RUNTIME, ['image', 'inspect', IMAGE], { stdio: 'ignore' }); // thiếu ảnh thì dừng ngay, kèm lý do ở dòng trên
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'oa'), await createSchool(admin, 'ob')];
  await Promise.all([a, b].map(async (school) => {
    await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'media', true, now())`, [`media.${school.host}`, school.id]);
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' }]);
    await provisionTenant(school.slug, { endpoint: S3, admin: S3_ADMIN, secretsDir, retentionDays: 1 });
  }));
  [lan, other, reader] = [await makeUser(a, 'admin', 'cataloger'), await makeUser(b, 'admin', 'cataloger'), await makeUser(a, 'web')];
  Object.assign(process.env, {
    DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: 'k'.repeat(40), S3_ENDPOINT: S3,
    SECRETS_DIR: secretsDir, OPENSEARCH_URL: OPENSEARCH, FILE_PROCESSOR_IMAGE: IMAGE, FILE_PROCESSOR_RUNTIME: RUNTIME,
  });
  kho = new ObjectStorage(S3, secretsDir, 'worker');
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  worker = createPool({ url: inject('workerUrl'), max: 1 });
  runner = new TenantRunner(new TenantDirectory(worker), app.get(TenantContext));
}, 120_000);
afterAll(async () => {
  for (const { slug } of [a, b].filter(Boolean)) {
    const names = Object.keys(await (await opensearch('GET', `/${slug}-instance-v*,${slug}-pages-v*/_alias`)).json());
    for (const name of names) await opensearch('DELETE', `/${name}`);
  }
  await app?.close();
  await worker?.end();
  await Promise.all([idp?.stop(), admin?.end()]);
  rmSync(secretsDir, { recursive: true });
  for (const name of ['OPENSEARCH_URL', 'FILE_PROCESSOR_IMAGE', 'FILE_PROCESSOR_RUNTIME']) delete process.env[name];
});

describe('Bộ xử lý cách ly', () => {
  let scanned: string;
  let scannedInstance: string;

  it('Bản quét được nhận dạng chữ tiếng Việt; bản gốc giữ nguyên từng byte', async () => {
    scannedInstance = await record(a, 'Luận văn thử nghiệm tưới tiêu');
    scanned = await publish(lan, scannedInstance, scan);
    const [original, reading] = await files(scanned);
    expect(original).toMatchObject({ role: 'original', has_text: false, page_count: 2, processing: null });
    expect(original.sha256).toEqual(sha(scan));
    expect(reading).toMatchObject({
      role: 'reading', has_text: true, page_count: 2,
      processing: { removed: {}, ocrProblem: null, ocr: { tried: 2, recognised: 2, skipped: 0, engine: expect.stringMatching(/^tesseract 5.*vie\+eng$/) } },
    });
    expect(await bytes(a, 'originals', original.storage_key)).toEqual(scan);
    const served = await bytes(a, 'serving', reading.storage_key);
    expect(sha(served)).toEqual(reading.sha256);
    expect(served.length).toBe(Number(reading.byte_size));
    expect(await inspectPdf(chunks(served), served.length)).toMatchObject({ ok: true, pages: 2, hasText: true, active: [] });
    const text = await pageText(scanned);
    expect(text.map(({ page }) => page)).toEqual([1, 2]);
    // Chữ có dấu phải ra đúng; đây là chỗ mô hình tiếng Việt hay sai nhất.
    for (const phrase of ['Mạng cảm biến không dây', 'đồng bằng sông Cửu Long', 'tiết kiệm năng lượng']) expect(text[0].body).toContain(phrase);
    for (const phrase of ['tỉnh Đồng Tháp', 'mười lăm phần trăm', 'Nguyễn Thị Hoà']) expect(text[1].body).toContain(phrase);
    // Thủ thư thấy kết quả trên trang sửa biểu ghi.
    expect((await call(lan, 'GET', `records/${scannedInstance}/online`)).body.documents[0].versions[0]).toMatchObject({
      version: 1, hasText: true, processing: { ocr: { recognised: 2 } },
    });
  }, 120_000);

  it('Mã JavaScript và tệp đính kèm được gỡ khỏi bản đọc thay vì bị từ chối', async () => {
    const dirty = makePdf({ pages: 3, javascript: true, attachment: 'bí mật' });
    const objectId = await publish(lan, await record(a, 'Tài liệu có mã chạy'), dirty);
    const [original, reading] = await files(objectId);
    expect(reading.processing).toEqual({ removed: { javascript: 1, attachments: 1 }, ocr: null, ocrProblem: null });
    expect(await inspectPdf(chunks(await bytes(a, 'serving', reading.storage_key)), Number(reading.byte_size))).toMatchObject({ ok: true, pages: 3, active: [] });
    // Bản gốc vẫn y nguyên, kể cả phần độc, để thủ thư đối chiếu.
    expect(await bytes(a, 'originals', original.storage_key)).toEqual(dirty);
    expect(await inspectPdf(chunks(dirty), dirty.length)).toMatchObject({ ok: true, active: ['mã JavaScript', 'tệp đính kèm'] });
    expect((await pageText(objectId)).map(({ body }) => body)).toEqual(['Trang so 1 tu khoa le 1', 'Trang so 2 tu khoa chan 2', 'Trang so 3 tu khoa le 3']);
  }, 60_000);

  it('Tệp hỏng vẫn bị từ chối, có lý do', async () => {
    const sent = await send(lan, `records/${await record(a, 'Tệp hỏng')}/uploads`, Buffer.from('%PDF-1.7\nkhông phải PDF'));
    await work(a, sent.id);
    expect(await upload(sent.id)).toMatchObject({ state: 'rejected', problem: expect.stringContaining('hỏng') });
  });

  it('Container chạy không có mạng, không quyền root, hệ tệp chỉ đọc', async () => {
    const probe = (code: string) => execFileSync(RUNTIME, [
      'run', '--rm', '--network', 'none', '--read-only', '--user', '65534:65534', '--cap-drop', 'ALL', '--entrypoint', 'python3', IMAGE, '-c', code,
    ], { encoding: 'utf8' }).trim();
    expect(probe("import socket\ntry:\n socket.create_connection(('1.1.1.1', 53), 3); print('mạng')\nexcept OSError: print('không mạng')")).toBe('không mạng');
    expect(probe("import os; print(os.getuid())")).toBe('65534');
    expect(probe("try:\n open('/opt/unilib/x', 'w'); print('ghi được')\nexcept OSError: print('chỉ đọc')")).toBe('chỉ đọc');
    // Lệnh mà worker dùng có đủ các cờ đó; container khác đang chạy cũng không bị ảnh hưởng.
    const source = readFileSync(new URL('../src/modules/repository/file-processor.ts', import.meta.url), 'utf8');
    for (const flag of ["'--network', 'none'", "'--read-only'", "'--cap-drop', 'ALL'", "'no-new-privileges'", "'--pull', 'never'"]) expect(source).toContain(flag);
  }, 60_000);

  it('Bộ xử lý không chạy được: thử lại sau, không từ chối tệp của thủ thư', async () => {
    const broken = ingestion(new SandboxProcessor({ image: 'unilib/khong-co-anh-nay:0', runtime: RUNTIME, ociRuntime: null, cpus: 1, ocrMaxPages: 10, ocrMinutes: 1 }));
    const sent = await send(lan, `records/${await record(a, 'Chờ bộ xử lý')}/uploads`, makePdf());
    await work(a, sent.id, broken);
    expect(await upload(sent.id)).toMatchObject({ state: 'queued', problem: expect.stringContaining('bộ xử lý tệp') });
    await admin.query(`UPDATE repository.upload SET next_at = now() WHERE id = $1`, [sent.id]);
    await work(a, sent.id);
    expect((await upload(sent.id)).state).toBe('done');
  }, 60_000);

  it('OCR không xong vì tệp quá nặng: vẫn nhận bản đã làm sạch và ghi rõ lý do', async () => {
    const real = app.get(Ingestion, { strict: false }) as unknown as { processor: FileProcessor };
    const slow: FileProcessor = { clean: (...args) => real.processor.clean(...args), ocr: async () => ({ ok: false, problem: 'ocr_failed' }), dispose: (o) => real.processor.dispose(o), image: (...args) => real.processor.image(...args), render: (...args) => real.processor.render(...args) };
    const sent = await send(lan, `records/${await record(a, 'Quét quá nặng')}/uploads`, scan);
    await work(a, sent.id, ingestion(slow));
    expect((await upload(sent.id)).state).toBe('done');
    const [, reading] = await files(sent.objectId);
    expect(reading).toMatchObject({ has_text: false, processing: { ocr: null, ocrProblem: 'ocr_failed' } });
    expect(await pageText(sent.objectId)).toEqual([]);
  }, 60_000);

  it('Phiên bản mới thay chữ của bản cũ', async () => {
    const instanceId = await record(a, 'Có hai phiên bản');
    const objectId = await publish(lan, instanceId, scan);
    const sent = await send(lan, `digital-objects/${objectId}/uploads`, makePdf({ pages: 2 }));
    await work(a, sent.id);
    expect((await pageText(objectId)).map(({ version, page }) => [version, page])).toEqual([[2, 1], [2, 2]]);
    const queued = (await admin.query(`SELECT count(*)::int AS n FROM discovery.page_queue q JOIN repository.file f ON f.id = q.file_id WHERE f.digital_object_id = $1`, [objectId])).rows[0].n;
    expect(queued).toBe(2); // bản mới để ghi, bản cũ để xoá khỏi chỉ mục
  }, 120_000);

  describe('Tìm trong toàn văn', () => {
    let members: string;
    let onsite: string;

    beforeAll(async () => {
      // Cùng bản quét với tài liệu mở, nhưng chỉ thành viên đọc được, hoặc chỉ đọc tại thư viện.
      members = await record(a, 'Bản nội bộ');
      await publish(lan, members, scan, MEMBERS);
      onsite = await record(a, 'Bản chỉ đọc tại chỗ');
      await publish(lan, onsite, scan, { ...OPEN, onsiteOnly: true });
      await publish(other, await record(b, 'Trường B'), makePdf({ pages: 1 }));
      await sync(a, b);
    }, 180_000);

    it('Tìm được chữ chỉ có trong nội dung, có dấu hay không dấu, kèm đoạn trích và số trang', async () => {
      for (const [q, page, matched] of [['đồng bằng sông Cửu Long', 1, '[đồng bằng sông Cửu Long]'], ['tinh dong thap', 2, '[tỉnh Đồng Tháp]']] as const) {
        const hit = (await searchFor(a, q)).find(({ id }) => id === scannedInstance);
        expect(hit?.inText, q).toMatchObject({ objectId: scanned, page, pages: 1 });
        expect(plain(hit?.inText?.excerpt ?? [])).toContain(matched);
      }
    });

    it('Chỉ tìm trong nội dung tài liệu người đó đọc được ngay', async () => {
      const found = async (who: User | School) => (await searchFor(who, 'Cửu Long')).map(({ id }) => id);
      expect(await found(a)).toContain(scannedInstance);
      expect(await found(a)).not.toContain(members);
      expect(await found(reader)).toContain(members);
      for (const who of [a, reader]) expect(await found(who)).not.toContain(onsite);
      // Trường B không thấy gì của trường A, kể cả khi gửi đúng từ.
      expect(await found(b)).toEqual([]);
      // Ngừng cho đọc thì không còn tìm được trong nội dung, không cần chờ chỉ mục.
      const objectId = scanned;
      expect((await call(lan, 'POST', `digital-objects/${objectId}/close`)).status).toBeLessThan(300);
      expect(await found(a)).not.toContain(scannedInstance);
      expect((await call(lan, 'PUT', `digital-objects/${objectId}/policy`, { version: 2, label: 'Toàn văn', policy: OPEN })).status).toBeLessThan(300);
      expect(await found(a)).toContain(scannedInstance);
    });

    it('Biểu ghi khớp nhan đề vẫn đứng trên tài liệu chỉ khớp trong nội dung', async () => {
      const top = await record(a, 'Mạng cảm biến không dây cho đồng ruộng');
      await sync(a);
      const ids = (await searchFor(a, 'mạng cảm biến không dây')).map(({ id }) => id);
      expect(ids.indexOf(top)).toBeLessThan(ids.indexOf(scannedInstance));
      expect(ids).toContain(scannedInstance);
    });

    it('Câu truy vấn trên chỉ mục trang đòi đủ từ, cộng điểm khi đúng cụm', () => {
      expect(pageQuery('giai tich')).toMatchObject({ bool: { must: { match: { 'body.folded': { minimum_should_match: '3<80%' } } } } });
    });

    it('Trong trình đọc: tìm trong đúng bản đang mở, cần vé còn hạn, có giới hạn nhịp', async () => {
      const opened = await call(a, 'POST', '/v1/read-sessions', { objectId: scanned });
      expect(opened.body.allow, opened.text).toBe(true);
      const { ticket } = opened.body.session;
      const find = (q: string, as: User | School = a, own = ticket) => call(as, 'POST', '/v1/read-sessions/search', { ticket: own, q });
      const found = await find('dong thap');
      expect(found.body).toMatchObject({ total: 1, pages: [{ page: 2 }] });
      expect(plain(found.body.pages[0].excerpt)).toContain('[Đồng Tháp]');
      expect((await find('không có từ này')).body).toEqual({ total: 0, pages: [] });
      expect((await find('')).status).toBe(400);
      expect((await find('x', a, 'y'.repeat(43))).status).toBe(404);
      expect((await find('dong thap', b)).status).toBe(404); // vé của trường A gửi tới trường B
      let last = 200;
      for (let n = 0; n < 25 && last === 200; n++) last = (await find('mạng')).status;
      expect(last).toBe(429);
    });
  });
});

describe('Xử lý lại tài liệu vào kho khi chưa có bộ xử lý', () => {
  it('Thêm một phiên bản đã OCR từ bản gốc, giữ quyền đọc; chạy lại thì không làm gì', async () => {
    const sent = await send(lan, `records/${await record(a, 'Bản quét nạp từ trước')}/uploads`, scan, { policy: MEMBERS });
    await work(a, sent.id, ingestion(null));
    const before = await files(sent.objectId);
    expect(before.map(({ processing }) => processing)).toEqual([null, null]);
    const policy = async () => (await admin.query('SELECT * FROM access.policy WHERE digital_object_id = $1', [sent.objectId])).rows;
    const granted = await policy();

    const reprocessing = app.get(Reprocessing, { strict: false });
    const mine = async (school: School) => (await inSchool(school, () => reprocessing.pending(1000))).filter(({ objectId }) => objectId === sent.objectId);
    expect(await mine(b)).toEqual([]); // trường khác không thấy
    const [item] = await mine(a);
    expect(item).toMatchObject({ version: 1, size: scan.length, fileName: 'luan-van.pdf' });
    const queued = await inSchool(a, () => reprocessing.queue(item!));
    expect(await mine(a)).toEqual([]); // đang chờ thì không xếp hàng lần nữa
    await work(a, queued);
    expect((await upload(queued)).state).toBe('done');

    const after = (await files(sent.objectId)).filter(({ version }) => version === 2);
    expect(after.find(({ role }) => role === 'reading')?.processing?.ocr?.recognised).toBeGreaterThan(0);
    expect(after.find(({ role }) => role === 'original')?.sha256).toEqual(sha(scan));
    expect((await pageText(sent.objectId)).length).toBeGreaterThan(0);
    expect(await policy()).toEqual(granted);
    expect(await mine(a)).toEqual([]);
  });
});
