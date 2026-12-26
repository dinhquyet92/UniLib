import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ContentCryptoError, decryptPage, KeyRing, ObjectStorage, provisionTenant } from '@unilib/storage';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/database.js';
import { type FileProcessor, SandboxProcessor } from '../src/modules/repository/file-processor.js';
import { Ingestion } from '../src/modules/repository/ingestion.js';
import { PageRendering, pageBlockKey } from '../src/modules/repository/page-render.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { makePdf } from './pdf.mjs';
import { createSchool, type School } from './schools.js';

// PostgreSQL, SeaweedFS, ClamAV và bộ xử lý cách ly đều là bản thật.
// Dựng ảnh trước: docker build -t unilib/file-processor:dev apps/file-processor
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const IMAGE = process.env.TEST_FILE_PROCESSOR_IMAGE ?? 'unilib/file-processor:dev';
const RUNTIME = process.env.FILE_PROCESSOR_RUNTIME ?? 'docker';
const PART = 8 * 1024 * 1024;
const OPEN = { level: 'read_online', basis: 'author_grant', licenceName: 'Thoả thuận với tác giả', validFrom: '2020-01-01' };
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-pages-'));
const noKeys = mkdtempSync(join(tmpdir(), 'unilib-nokeys-'));
const quiet = new AbortController().signal;
const kek = (version: number) => writeFileSync(join(secretsDir, `content-kek-${version}.key`), Buffer.alloc(32, version));

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let kho: ObjectStorage;
let school: School;
let token: string;
let rendering: PageRendering;

async function call(method: 'GET' | 'POST' | 'PUT', path: string, body?: object | Buffer) {
  const reply = await app.inject({
    method, url: `/v1/cataloging/${path}`,
    headers: { host: school.host, authorization: `Bearer ${token}`, ...(Buffer.isBuffer(body) && { 'content-type': 'application/octet-stream' }) },
    ...(body && { payload: body }),
  });
  return { status: reply.statusCode, body: /json/.test(String(reply.headers['content-type'])) ? reply.json() : null, text: reply.body };
}
async function send(path: string, content: Buffer, input: object = {}) {
  const begun = await call('POST', path, { fileName: 'luan-van.pdf', size: content.length, label: 'Toàn văn', policy: OPEN, ...input });
  expect(begun.status, begun.text).toBe(201);
  let last = begun;
  for (let n = 1; (n - 1) * PART < content.length && last.body.state === 'receiving'; n++) {
    last = await call('PUT', `uploads/${begun.body.id}/parts/${n}`, content.subarray((n - 1) * PART, n * PART));
  }
  if (last.body.state === 'receiving') last = await call('POST', `uploads/${begun.body.id}/finish`);
  return last.body as { id: string; objectId: string };
}
const inSchool = <T>(job: () => Promise<T>) => app.get(TenantContext).run(school, job);
/** Tải lên và xử lý xong; trả về mã tài liệu số. */
async function publish(title: string, pdf: Buffer): Promise<string> {
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, 'thesis', $2, 'public', now()) RETURNING id`, [school.id, title]);
  const sent = await send(`records/${rows[0].id}/uploads`, pdf);
  await inSchool(() => app.get(Ingestion, { strict: false }).next(quiet, sent.id));
  expect((await admin.query('SELECT state FROM repository.upload WHERE id = $1', [sent.id])).rows[0].state).toBe('done');
  return sent.objectId;
}
const pageFiles = async (objectId: string) =>
  (await admin.query(`SELECT * FROM repository.file WHERE digital_object_id = $1 AND role = 'page_images' ORDER BY version`, [objectId])).rows;
const keyOf = async (fileId: string) => (await admin.query('SELECT * FROM repository.file_key WHERE file_id = $1', [fileId])).rows[0];
const sha = (data: Buffer) => createHash('sha256').update(data).digest();
async function block(key: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of (await kho.get(school.slug, 'serving', key)).body) parts.push(chunk as Buffer);
  return Buffer.concat(parts);
}
const opened = async (fileId: string) => {
  const row = await keyOf(fileId);
  return new KeyRing(new Map([[1, Buffer.alloc(32, 1)], ...(row.kek_version === 2 ? [[2, Buffer.alloc(32, 2)] as [number, Buffer]] : [])])).unwrap(
    school.id, fileId, { kekVersion: row.kek_version, nonce: row.nonce, wrapped: row.wrapped });
};
const missing = async (key: string) => block(key).then(() => false, () => true);

beforeAll(async () => {
  execFileSync(RUNTIME, ['image', 'inspect', IMAGE], { stdio: 'ignore' });
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  school = await createSchool(admin, 'pg');
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
    school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' }]);
  await provisionTenant(school.slug, { endpoint: S3, admin: S3_ADMIN, secretsDir, retentionDays: 1 });
  const sub = randomUUID();
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người thử') RETURNING id`, [school.id, sub]);
  await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, rows[0].id, 'cataloger']);
  token = await idp.accessToken(sub, `admin-${school.slug}`);
  Object.assign(process.env, {
    DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', MEDIA_GATEWAY_KEY: 'k'.repeat(40), S3_ENDPOINT: S3,
    SECRETS_DIR: secretsDir, FILE_PROCESSOR_IMAGE: IMAGE, FILE_PROCESSOR_RUNTIME: RUNTIME,
  });
  kho = new ObjectStorage(S3, secretsDir, 'worker');
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  rendering = app.get(PageRendering, { strict: false });
}, 120_000);
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  rmSync(secretsDir, { recursive: true });
  rmSync(noKeys, { recursive: true });
  for (const name of ['FILE_PROCESSOR_IMAGE', 'FILE_PROCESSOR_RUNTIME']) delete process.env[name];
});

describe('Dựng ảnh trang mã hoá', () => {
  let objectId: string;
  let fileId: string;

  it('Thiếu KEK thì việc nền bỏ qua, không sinh khoá tạm', async () => {
    objectId = await publish('Luận văn dựng trang', makePdf({ pages: 5 }));
    expect(await inSchool(() => rendering.next(quiet, objectId))).toBe(false);
    expect(await pageFiles(objectId)).toEqual([]);
    expect((await admin.query('SELECT count(*)::int AS n FROM repository.file_key k JOIN repository.file f ON f.id = k.file_id WHERE f.digital_object_id = $1', [objectId])).rows[0].n).toBe(0);
  }, 120_000);

  it('Có KEK: dựng đủ trang, đúng kích thước, mục lục, khối giải mã được bằng đúng khoá', async () => {
    kek(1);
    expect(await inSchool(() => rendering.next(quiet, objectId))).toBe(true);
    const [file, ...others] = await pageFiles(objectId);
    expect(others).toEqual([]);
    fileId = file.id;
    expect(file).toMatchObject({
      version: 1, scan_status: 'clean', media_type: 'image/webp', storage_key: `${objectId}/1/pages`, page_count: 5,
      processing: { render: { width: 1240, format: 'webp', quality: 78 }, outline: [1, 2, 3, 4, 5].map((n) => ({ title: `Chuong ${n}`, page: n, children: [] })) },
    });
    const rows = (await admin.query('SELECT * FROM repository.page_image WHERE file_id = $1 ORDER BY page', [fileId])).rows;
    expect(rows.map(({ page }) => page)).toEqual([1, 2, 3, 4, 5]);
    const key = await keyOf(fileId);
    expect(key).toMatchObject({ kek_version: 1, revoked_at: null });
    expect(key.wrapped.length).toBe(48);
    const dek = await opened(fileId);
    const hashes = createHash('sha256');
    let total = 0;
    for (const row of rows) {
      const sealed = await block(pageBlockKey(file.storage_key, row.page));
      expect(sealed.length).toBe(row.byte_size);
      hashes.update(sha(sealed));
      total += sealed.length;
      const image = decryptPage(dek, fileId, row.page, sealed);
      expect(image.toString('ascii', 0, 4)).toBe('RIFF');
      expect(image.toString('ascii', 8, 12)).toBe('WEBP');
      expect(image.toString('ascii', 12, 16)).toBe('VP8 '); // WebP có mất mát
      expect([image.readUInt16LE(26) & 0x3fff, image.readUInt16LE(28) & 0x3fff]).toEqual([row.width, row.height]);
      expect(row.width).toBe(1240);
      expect(Math.abs(row.height - 1757)).toBeLessThanOrEqual(1); // trang 420 × 595 pt dựng rộng 1240 px
      // Ghép nhầm trang hay nhầm tệp thì giải mã thất bại.
      expect(() => decryptPage(dek, fileId, row.page + 1, sealed)).toThrow(ContentCryptoError);
      expect(() => decryptPage(dek, randomUUID(), row.page, sealed)).toThrow(ContentCryptoError);
    }
    expect(file.sha256).toEqual(hashes.digest());
    expect(Number(file.byte_size)).toBe(total);
    // KEK sai thì không mở được DEK.
    expect(() => new KeyRing(new Map([[1, Buffer.alloc(32, 9)]])).unwrap(school.id, fileId, { kekVersion: 1, nonce: key.nonce, wrapped: key.wrapped })).toThrow(ContentCryptoError);
  }, 120_000);

  it('Chạy lại không tạo trùng', async () => {
    expect(await inSchool(() => rendering.next(quiet))).toBe(false);
    expect(await inSchool(() => rendering.next(quiet, objectId))).toBe(false);
    expect((await pageFiles(objectId)).map(({ id }) => id)).toEqual([fileId]);
    expect((await admin.query('SELECT count(*)::int AS n FROM repository.page_image WHERE file_id = $1', [fileId])).rows[0].n).toBe(5);
  });

  it('Lệnh render-pages ép dựng lại bằng khoá mới', async () => {
    const before = await keyOf(fileId);
    expect(await inSchool(() => rendering.force(objectId, quiet))).toEqual({ rendered: 1, failed: 0 });
    const [file, ...others] = await pageFiles(objectId);
    expect(others).toEqual([]);
    expect(file.id).not.toBe(fileId);
    expect(await keyOf(fileId)).toBeUndefined(); // dòng cũ đã xoá, kéo theo khoá
    expect((await keyOf(file.id)).wrapped).not.toEqual(before.wrapped);
    const dek = await opened(file.id);
    expect(decryptPage(dek, file.id, 5, await block(pageBlockKey(file.storage_key, 5))).length).toBeGreaterThan(100);
    fileId = file.id;
  }, 120_000);

  it('Xoay KEK: bọc lại khoá, ảnh không đổi, chạy lại không làm gì thêm', async () => {
    const blocks = await Promise.all([1, 2, 3, 4, 5].map((page) => block(pageBlockKey(`${objectId}/1/pages`, page))));
    kek(2);
    expect(await inSchool(() => rendering.rewrap())).toEqual({ rewrapped: 1, failed: 0 });
    expect(await keyOf(fileId)).toMatchObject({ kek_version: 2 });
    const dek = await opened(fileId);
    for (const [index, sealed] of blocks.entries()) {
      expect(await block(pageBlockKey(`${objectId}/1/pages`, index + 1))).toEqual(sealed);
      expect(decryptPage(dek, fileId, index + 1, sealed).length).toBeGreaterThan(100);
    }
    expect(await inSchool(() => rendering.rewrap())).toEqual({ rewrapped: 0, failed: 0 });
  }, 60_000);

  it('Phiên bản mới của tài liệu xoá bản dựng cũ cả khối trong kho lẫn dòng CSDL, rồi dựng bản mới', async () => {
    const oldKey = `${objectId}/1/pages`;
    const sent = await send(`digital-objects/${objectId}/uploads`, makePdf({ pages: 2 }));
    await inSchool(() => app.get(Ingestion, { strict: false }).next(quiet, sent.id));
    expect(await pageFiles(objectId)).toEqual([]);
    expect((await admin.query('SELECT count(*)::int AS n FROM repository.file_key WHERE file_id = $1', [fileId])).rows[0].n).toBe(0);
    expect((await admin.query('SELECT count(*)::int AS n FROM repository.page_image WHERE file_id = $1', [fileId])).rows[0].n).toBe(0);
    for (const page of [1, 2, 3, 4, 5]) expect(await missing(pageBlockKey(oldKey, page))).toBe(true);
    expect(await inSchool(() => rendering.next(quiet, objectId))).toBe(true);
    const [file] = await pageFiles(objectId);
    expect(file).toMatchObject({ version: 2, page_count: 2, storage_key: `${objectId}/2/pages` });
  }, 120_000);

  it('Tệp không dựng được (quá nhiều trang): không để lại dòng giữ chỗ, báo cùng bộ mã lỗi', async () => {
    const other = await publish('Luận văn quá dài', makePdf({ pages: 3 }));
    const { fileProcessor } = (await import('../src/config.js')).loadConfig();
    const tight = new PageRendering(app.get(Database), app.get(TenantContext), kho, new SandboxProcessor({ ...fileProcessor!, renderMaxPages: 2 }), secretsDir);
    expect(await inSchool(() => tight.next(quiet, other))).toBe(false);
    expect(await pageFiles(other)).toEqual([]);
    // Bộ xử lý hỏng: không để lại dòng giữ chỗ, và nghỉ một lúc rồi mới thử lại tài liệu đó.
    let calls = 0;
    const processor = { render: async () => (calls++, Promise.reject(new Error('container hỏng'))) } as unknown as FileProcessor;
    const broken = new PageRendering(app.get(Database), app.get(TenantContext), kho, processor, secretsDir);
    expect(await inSchool(() => broken.next(quiet, other))).toBe(false);
    expect(await inSchool(() => broken.next(quiet, other))).toBe(false);
    expect(calls).toBe(1);
    expect(await pageFiles(other)).toEqual([]);
    // Bản dựng thật vẫn làm được sau đó.
    expect(await inSchool(() => rendering.next(quiet, other))).toBe(true);
    expect((await pageFiles(other))[0]).toMatchObject({ page_count: 3, scan_status: 'clean' });
  }, 180_000);

  it('Thư mục bí mật không có KEK: chạy riêng cũng bỏ qua', async () => {
    mkdirSync(join(noKeys, 'x'));
    const bare = new PageRendering(app.get(Database), app.get(TenantContext), kho, null, noKeys);
    expect(await inSchool(() => bare.next(quiet))).toBe(false);
  });
});
