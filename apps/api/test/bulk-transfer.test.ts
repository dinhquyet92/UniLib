import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ObjectStorage, provisionTenant } from '@unilib/storage';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Database } from '../src/database/database.js';
import { sql } from '../src/database/sql.js';
import { manifestText, sha256File, verifyBag } from '../src/modules/bulk-transfer/bagit.js';
import { BulkDirError, prepareJobDir } from '../src/modules/bulk-transfer/bulk-dir.js';
import { importPackage, PackageRejected } from '../src/modules/bulk-transfer/import-package.js';
import { buildDublinCore, parseDublinCore, parseItem } from '../src/modules/bulk-transfer/saf.js';
import { BulkExport } from '../src/modules/bulk-transfer/transfer-export.js';
import { BulkImport } from '../src/modules/bulk-transfer/transfer-import.js';
import { readPackageRecords } from '../src/modules/catalog/public/saf.js';
import { Ingestion } from '../src/modules/repository/ingestion.js';
import { Uploads } from '../src/modules/repository/uploads.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { makePdf } from './pdf.mjs';
import { createSchool, type School } from './schools.js';

// Nhập/xuất hàng loạt (docs/dac-ta/bao-quan-thong-ke.md, mục 8). PostgreSQL, SeaweedFS và ClamAV đều là bản thật.
const S3 = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333';
const S3_ADMIN = { accessKeyId: process.env.S3_ADMIN_KEY ?? 'unilib-dev-admin', secretAccessKey: process.env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret' };
const PART = 8 * 1024 * 1024;
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-bulk-s-'));
const bulkRoot = mkdtempSync(join(tmpdir(), 'unilib-bulk-'));
const scratch = mkdtempSync(join(tmpdir(), 'unilib-bulk-g-'));
const OPEN = { level: 'open', basis: 'open_licence', licenceName: 'CC BY 4.0' };
const READ = { level: 'read_online', basis: 'author_grant', licenceName: 'Thoả thuận với tác giả', validFrom: '2020-01-01' };
const GROUP = { level: 'authenticated', basis: 'author_grant', licenceName: 'Thoả thuận', validFrom: '2020-01-01', allowDownload: true, affiliations: ['postgraduate'] };
const MEMBERS = { level: 'authenticated', basis: 'author_grant', licenceName: 'Thoả thuận', validFrom: '2020-01-01', allowDownload: true };
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

interface User { readonly school: School; readonly token: string; readonly id: string }
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let lan: User; // biên mục toàn trường A
let branch: User; // biên mục một cơ sở của trường A
let reader: User; // chỉ là bạn đọc ở trường A
let other: User; // biên mục toàn trường B
let kho: ObjectStorage;

async function makeUser(school: School, role?: string, library: string | null = null): Promise<User> {
  const sub = randomUUID();
  const { rows } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, $3) RETURNING id`, [school.id, sub, `Người ${sub.slice(0, 4)}`]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, rows[0].id, role, library]);
  return { school, token: await idp.accessToken(sub, `admin-${school.slug}`), id: rows[0].id };
}
async function call(user: User, method: 'GET' | 'POST' | 'PUT', path: string, body?: object | Buffer) {
  const reply = await app.inject({
    method, url: path.startsWith('/') ? path : `/v1/bulk-transfer/${path}`,
    headers: { host: user.school.host, authorization: `Bearer ${user.token}`, ...(Buffer.isBuffer(body) && { 'content-type': 'application/octet-stream' }) },
    ...(body && { payload: body }),
  });
  return { status: reply.statusCode, headers: reply.headers, body: /json/.test(String(reply.headers['content-type'])) ? reply.json() : null, text: reply.body };
}
const inSchool = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);
const quiet = new AbortController().signal;
const worker = (school: School) => inSchool(school, () => app.get(BulkExport).next(quiet));
const q = async <T extends pg.QueryResultRow = any>(text: string, values: unknown[] = []) => (await admin.query<T>(text, values)).rows;

interface Seed { title: string; kind?: string; year?: number; subtitle?: string; authors?: string[]; advisors?: string[]; translators?: string[]; subjects?: string[]; isbn?: string; publisher?: string; abstractVi?: string; abstractEn?: string; handle?: string; visibility?: string }
async function seed(school: School, input: Seed, collectionId: string | null): Promise<string> {
  const rows = await q(
    `INSERT INTO catalog.instance (tenant_id, kind, title, subtitle, language, publisher, published_year, abstract, visibility, first_public_at)
     VALUES ($1, $2, $3, $4, 'vi', $5, $6, $7, $8, CASE WHEN $8 = 'public' THEN now() END) RETURNING id`,
    [school.id, input.kind ?? 'thesis', input.title, input.subtitle ?? null, input.publisher ?? null, input.year ?? null,
      input.abstractVi || input.abstractEn ? JSON.stringify({ vi: input.abstractVi, en: input.abstractEn }) : null, input.visibility ?? 'public']);
  const id: string = rows[0].id;
  let position = 1;
  for (const [role, names] of [['author', input.authors], ['advisor', input.advisors], ['translator', input.translators]] as const) {
    for (const name of names ?? []) await q('INSERT INTO catalog.contribution (tenant_id, instance_id, position, display_name, role) VALUES ($1, $2, $3, $4, $5)', [school.id, id, position++, name, role]);
  }
  for (const label of input.subjects ?? []) {
    const found = await q(`INSERT INTO catalog.authority (tenant_id, kind, label) VALUES ($1, 'subject', $2) RETURNING id`, [school.id, `${label}`]).catch(async () => q(`SELECT id FROM catalog.authority WHERE tenant_id = $1 AND kind = 'subject' AND label = $2`, [school.id, label]));
    await q('INSERT INTO catalog.instance_subject (tenant_id, instance_id, authority_id) VALUES ($1, $2, $3)', [school.id, id, found[0].id]);
  }
  if (input.isbn) await q(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'isbn', $3)`, [school.id, id, input.isbn]);
  if (input.handle) await q(`INSERT INTO catalog.identifier (tenant_id, instance_id, scheme, value) VALUES ($1, $2, 'handle', $3)`, [school.id, id, input.handle]);
  if (collectionId) await q('INSERT INTO catalog.instance_collection (tenant_id, instance_id, collection_id) VALUES ($1, $2, $3)', [school.id, id, collectionId]);
  return id;
}
async function collection(school: School, code: string, parent: string | null = null): Promise<string> {
  return (await q(`INSERT INTO catalog.collection (tenant_id, code, name, parent_id) VALUES ($1, $2, $3, $4) RETURNING id`, [school.id, code, JSON.stringify({ vi: code }), parent]))[0].id;
}
/** Tải tệp như trình duyệt rồi để Ingestion xử lý ngay: tệp vào kho với quyền đã cho. */
async function attach(user: User, instanceId: string, content: Buffer, policy: object, label = 'Toàn văn'): Promise<string> {
  const begun = await call(user, 'POST', `/v1/cataloging/records/${instanceId}/uploads`, { fileName: 'sach.pdf', size: content.length, label, policy });
  expect(begun.status, begun.text).toBe(201);
  const { id } = begun.body;
  let last = begun;
  for (let n = 1; (n - 1) * PART < content.length && last.body.state === 'receiving'; n++) last = await call(user, 'PUT', `/v1/cataloging/uploads/${id}/parts/${n}`, content.subarray((n - 1) * PART, n * PART));
  if (last.body.state === 'receiving') last = await call(user, 'POST', `/v1/cataloging/uploads/${id}/finish`);
  await inSchool(user.school, () => app.get(Ingestion, { strict: false }).next(quiet, id));
  expect((await q('SELECT state FROM repository.upload WHERE id = $1', [id]))[0].state).toBe('done');
  return last.body.objectId;
}
const forms = (school: School, ids: string[]) => inSchool(school, () => app.get(Database).transaction((tx) => readPackageRecords(tx, ids)));
async function exportJob(user: User, body: object) {
  const created = await call(user, 'POST', 'exports', body);
  expect(created.status, created.text).toBe(201);
  expect(await worker(user.school)).toBe(true);
  return (await call(user, 'GET', `exports/${created.body.id}`)).body;
}

let pdfs: Buffer[];
let thesis: string; // công khai, tệp mở
let book: string; // công khai, tệp mở, hai tệp
let secret: string; // công khai, tệp đóng
let grouped: string; // tệp chỉ dành cho nhóm sau đại học
let members: string; // tệp cho mọi thành viên tải về
let child: string; // ở bộ con
let draft: string; // chưa công bố
let colA: string;
let colChild: string;
let openObject: string;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'bta'), await createSchool(admin, 'btb')];
  await Promise.all([a, b].map(async (school) => {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: `web-${school.slug}`, admin_client_id: `admin-${school.slug}`, code_claim: 'student_code' }]);
    await provisionTenant(school.slug, { endpoint: S3, admin: S3_ADMIN, secretsDir, retentionDays: 1 });
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'bulk_transfer', true)`, [school.id]);
  }));
  const library = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).rows[0].id;
  [lan, branch, reader, other] = await Promise.all([makeUser(a, 'cataloger'), makeUser(a, 'cataloger', library), makeUser(a), makeUser(b, 'cataloger')]);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', S3_ENDPOINT: S3, SECRETS_DIR: secretsDir, BULK_DIR: bulkRoot });
  kho = new ObjectStorage(S3, secretsDir, 'worker');
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  colA = await collection(a, 'khoa-hoc');
  colChild = await collection(a, 'khoa-hoc.con', colA);
  await collection(b, 'khoa-hoc');
  pdfs = [2, 3, 4, 5, 6, 7].map((pages) => makePdf({ pages }));
  thesis = await seed(a, {
    title: 'Ứng dụng học máy trong dự báo lũ – “Nghiên cứu” & <phân tích>', subtitle: 'Trường hợp lưu vực sông Mã', year: 2023, authors: ['Lê Văn Cường'], advisors: ['Phạm Thị Dung'],
    translators: ['Nguyễn Văn An'], subjects: ['Học máy', 'Thuỷ văn'], isbn: '9780306406157', publisher: 'NXB Đại học', abstractVi: 'Tóm tắt tiếng Việt.\n\nĐoạn hai.', abstractEn: 'English abstract.', handle: '20.500.99999/lu-van-1',
  }, colA);
  book = await seed(a, { title: 'Giáo trình Cơ sở dữ liệu', kind: 'textbook', year: 2024, authors: ['Nguyễn Văn An', 'Trần Thị Bình'] }, colA);
  secret = await seed(a, { title: 'Tài liệu đóng', kind: 'book' }, colA);
  grouped = await seed(a, { title: 'Chỉ cho sau đại học', kind: 'book' }, colA);
  members = await seed(a, { title: 'Cho mọi thành viên', kind: 'book' }, colA);
  child = await seed(a, { title: 'Tài liệu ở bộ con', kind: 'article', year: 2022 }, colChild);
  draft = await seed(a, { title: 'Bản nháp chưa công bố', visibility: 'staff' }, colA);
  openObject = await attach(lan, thesis, pdfs[0]!, OPEN);
  await attach(lan, book, pdfs[1]!, OPEN);
  await attach(lan, book, pdfs[2]!, OPEN, 'Phụ lục');
  await attach(lan, secret, pdfs[3]!, { level: 'closed' });
  await attach(lan, grouped, pdfs[4]!, GROUP);
  await attach(lan, members, pdfs[5]!, MEMBERS);
  await attach(lan, child, makePdf({ pages: 8 }), OPEN);
  // Thư viện ghi nhận người yêu cầu là thành viên nhóm giảng viên, không phải sau đại học.
  await q(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, 'lecturer', '[2020-01-01,2100-01-01)')`, [a.id, lan.id]);
}, 120_000);
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
  for (const dir of [secretsDir, bulkRoot, scratch]) rmSync(dir, { recursive: true, force: true });
});

let exported: { id: string; destPath: string; manifestSha256: string; status: string };
const manifestOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'data', 'manifest.json'), 'utf8'));

describe('Xuất gói UniLib SAF', () => {
  it('Chỉ biên mục toàn trường dùng được; cờ tắt thì 409; trường khác không thấy việc của mình', async () => {
    expect((await call(reader, 'GET', 'exports')).status).toBe(403);
    expect((await call(branch, 'GET', 'exports')).status).toBe(403);
    expect((await call(branch, 'POST', 'exports', { collection: 'khoa-hoc' })).status).toBe(403);
    expect((await call(branch, 'POST', 'imports', {})).status).toBe(403);
    expect((await call(branch, 'GET', 'metadata?collection=khoa-hoc&format=csv')).status).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/v1/bulk-transfer/exports', headers: { host: a.host } })).statusCode).toBe(401);
    expect((await call(lan, 'POST', 'exports', { collection: 'khong-co' })).status).toBe(422);
    await q(`UPDATE platform.feature SET enabled = false WHERE tenant_id = $1 AND key = 'bulk_transfer'`, [a.id]);
    const off = await call(lan, 'POST', 'exports', { collection: 'khoa-hoc' });
    expect([off.status, off.body.code]).toEqual([409, 'feature_off']);
    expect((await call(lan, 'GET', 'metadata?collection=khoa-hoc&format=csv')).status).toBe(409);
    expect((await call(lan, 'GET', 'status')).body).toEqual({ enabled: false, exportDirReady: true });
    await q(`UPDATE platform.feature SET enabled = true WHERE tenant_id = $1 AND key = 'bulk_transfer'`, [a.id]);
  });

  it('Gói BagIt đúng: kiểm quyền bằng decide.ts, băm lại SHA-256 khi ghi, thư mục 0700', async () => {
    exported = await exportJob(lan, { collection: 'khoa-hoc', children: false, files: true });
    expect(exported).toMatchObject({ status: 'done', total: 5, processed: 5, error: null, manifestSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const dir = exported.destPath;
    expect(dir.startsWith(bulkRoot)).toBe(true);
    expect(statSync(bulkRoot).mode & 0o077).toBe(0);
    expect(statSync(join(bulkRoot, a.slug)).mode & 0o077).toBe(0);
    expect(statSync(dir).mode & 0o077).toBe(0);
    expect(await verifyBag(dir)).toMatchObject({ ok: true });
    expect(sha(readFileSync(join(dir, 'manifest-sha256.txt')))).toBe(exported.manifestSha256);
    expect(readFileSync(join(dir, 'bagit.txt'), 'utf8')).toMatch(/^BagIt-Version: 1\.0/);
    expect(readFileSync(join(dir, 'bag-info.txt'), 'utf8')).toMatch(/Payload-Oxum: \d+\.\d+/);

    const manifest = manifestOf(dir);
    expect(manifest).toMatchObject({ format: 'unilib-saf/1', tenant: a.slug, collection: 'khoa-hoc', children: false });
    const byId = new Map<string, any>(manifest.items.map((item: any) => [item.instanceId, item]));
    expect([...byId.keys()].sort()).toEqual([thesis, book, secret, grouped, members].sort());
    expect(byId.has(draft)).toBe(false); // chưa công bố
    expect(byId.has(child)).toBe(false); // bộ con, children = false
    // decide.ts: tệp mở và tệp cho mọi thành viên (tải được) có trong gói; tệp đóng, đọc online, chỉ nhóm khác thì không.
    expect(byId.get(thesis).files).toHaveLength(1);
    expect(byId.get(book).files.map((f: any) => f.label).sort()).toEqual(['Phụ lục', 'Toàn văn']);
    expect(byId.get(members).files).toHaveLength(1);
    expect(byId.get(secret)).toMatchObject({ files: [], excluded: [{ reason: 'not_downloadable' }] });
    expect(byId.get(grouped)).toMatchObject({ files: [], excluded: [{ reason: 'not_downloadable' }] });
    const onDisk = readdirSync(join(dir, 'data', 'items'), { recursive: true }).filter((f) => String(f).endsWith('.pdf'));
    expect(onDisk).toHaveLength(4);
    // SHA-256 trong gói bằng SHA-256 trong CSDL và bằng tệp gốc đã tải lên.
    const stored = await q(`SELECT encode(sha256, 'hex') AS sha FROM repository.file WHERE role = 'original' AND tenant_id = $1`, [a.id]);
    for (const item of manifest.items) for (const file of item.files) {
      expect(stored.map((r) => r.sha)).toContain(file.sha256);
      expect(sha(readFileSync(join(dir, 'data', 'items', item.name, file.name)))).toBe(file.sha256);
    }
    // Không lộ địa chỉ hay khoá kho tệp.
    expect(JSON.stringify(await call(lan, 'GET', `exports/${exported.id}`))).not.toMatch(/8333|originals|accessKey|storage/i);
    expect((await q(`SELECT action FROM platform.audit_log WHERE resource = $1 ORDER BY at`, [`transfer:${exported.id}`])).map((r) => r.action)).toEqual(['bulk.export.request', 'bulk.export.done']);
  });

  it('decide.ts luôn được hỏi lại lúc xuất: đóng một tài liệu thì lần xuất sau không còn tệp đó', async () => {
    await q(`UPDATE access.policy SET level = 'closed' WHERE digital_object_id = $1`, [openObject]);
    const again = await exportJob(lan, { collection: 'khoa-hoc', files: true });
    const item = manifestOf(again.destPath).items.find((i: any) => i.instanceId === thesis);
    expect(item).toMatchObject({ files: [], excluded: [{ objectId: openObject, reason: 'not_downloadable' }] });
    await q(`UPDATE access.policy SET level = 'open' WHERE digital_object_id = $1`, [openObject]);
  });

  it('Bao gồm bộ con; chỉ metadata thì không có tệp', async () => {
    const withChildren = await exportJob(lan, { collection: 'khoa-hoc', children: true, files: false });
    expect(manifestOf(withChildren.destPath).items).toHaveLength(6); // năm tài liệu ở bộ gốc và một ở bộ con, trừ bản nháp
    expect(readdirSync(join(withChildren.destPath, 'data', 'items'), { recursive: true }).filter((f) => String(f).endsWith('.pdf'))).toHaveLength(0);
    expect(await verifyBag(withChildren.destPath)).toMatchObject({ ok: true });
  });

  it('Tệp trong kho bị sửa: bỏ khỏi gói, ghi nhật ký, báo trong manifest, không để lại tệp hỏng', async () => {
    const [file] = await q(`SELECT storage_key AS key FROM repository.file f JOIN repository.digital_object o ON (o.tenant_id, o.id) = (f.tenant_id, f.digital_object_id)
                             WHERE o.instance_id = $1 AND f.role = 'original'`, [members]);
    const good = (await kho.get(a.slug, 'originals', file.key));
    const original = Buffer.concat(await good.body.toArray());
    const broken = Buffer.from('%PDF-hong');
    await kho.put(a.slug, 'originals', file.key, broken, broken.length, 'application/pdf');
    try {
      const job = await exportJob(lan, { collection: 'khoa-hoc', files: true });
      const item = manifestOf(job.destPath).items.find((i: any) => i.instanceId === members);
      expect(item).toMatchObject({ files: [], failed: [{ reason: 'sha256_mismatch' }] });
      expect(readdirSync(join(job.destPath, 'data', 'items', item.name))).not.toContain('toan-van.pdf');
      expect(await verifyBag(job.destPath)).toMatchObject({ ok: true });
      expect((await q(`SELECT action FROM platform.audit_log WHERE action = 'bulk.export.file_sha256_mismatch' AND detail->>'transfer' = $1`, [job.id]))).toHaveLength(1);
    } finally {
      await kho.put(a.slug, 'originals', file.key, original, original.length, 'application/pdf');
    }
  });

  it('Thiếu BULK_DIR, BULK_DIR quá rộng quyền hay hết chỗ: việc báo lỗi rõ, không ghi gì', async () => {
    const saved = process.env.BULK_DIR;
    try {
      delete process.env.BULK_DIR;
      expect(await exportJob(lan, { collection: 'khoa-hoc' })).toMatchObject({ status: 'failed', error: expect.stringMatching(/BULK_DIR/) });
      const loose = mkdtempSync(join(tmpdir(), 'unilib-bulk-loose-'));
      chmodSync(loose, 0o755);
      process.env.BULK_DIR = loose;
      expect(await exportJob(lan, { collection: 'khoa-hoc' })).toMatchObject({ status: 'failed', error: expect.stringMatching(/0700/) });
      expect(readdirSync(loose)).toEqual([]);
      rmSync(loose, { recursive: true });
    } finally {
      process.env.BULK_DIR = saved;
    }
    await expect(prepareJobDir(a.slug, randomUUID(), 1e18)).rejects.toThrow(/không đủ chỗ/);
    await expect(prepareJobDir('../x', randomUUID(), 1)).rejects.toBeInstanceOf(BulkDirError);
  });

  it('Xuất chỉ metadata qua API: CSV, JSON, XML; chỉ biểu ghi công bố; ô công thức bị chặn', async () => {
    const csv = await call(lan, 'GET', 'metadata?collection=khoa-hoc&children=true&format=csv');
    expect(csv.status).toBe(200);
    expect(String(csv.headers['content-type'])).toMatch(/text\/csv/);
    expect(csv.text).toContain('Giáo trình Cơ sở dữ liệu');
    expect(csv.text).not.toContain('Bản nháp chưa công bố');
    expect(csv.text.split('\r\n').filter(Boolean)).toHaveLength(1 + 6);
    const json = await call(lan, 'GET', 'metadata?collection=khoa-hoc&format=json');
    expect(json.body.records.map((r: any) => r.id).sort()).toEqual([thesis, book, secret, grouped, members].sort());
    expect(json.body.records.find((r: any) => r.id === thesis)).toMatchObject({ title: expect.stringContaining('Ứng dụng học máy'), subjects: ['Học máy', 'Thuỷ văn'], isbn: ['9780306406157'], handle: '20.500.99999/lu-van-1' });
    const xml = await call(lan, 'GET', 'metadata?collection=khoa-hoc&format=xml');
    expect(xml.text).toContain('<dcvalue element="title" qualifier="none">Giáo trình Cơ sở dữ liệu</dcvalue>');
    expect(xml.text).toContain('&lt;phân tích&gt;');
    expect((await call(lan, 'GET', 'metadata?collection=khoa-hoc&format=pdf')).status).toBe(422);
    const formula = await seed(a, { title: '=HYPERLINK("http://x")' }, colA);
    expect((await call(lan, 'GET', 'metadata?collection=khoa-hoc&format=csv')).text).toContain(`"'=HYPERLINK(""http://x"")"`);
    await q('DELETE FROM catalog.instance WHERE id = $1', [formula]);
    expect((await q(`SELECT 1 FROM platform.audit_log WHERE action = 'bulk.export.metadata' AND tenant_id = $1`, [a.id])).length).toBeGreaterThanOrEqual(3);
  });

  it('Việc xuất của trường này không thấy được ở trường khác', async () => {
    expect((await call(other, 'GET', `exports/${exported.id}`)).status).toBe(404);
    expect((await call(other, 'GET', 'exports')).body).toEqual([]);
    expect((await call(other, 'POST', 'exports', { collection: 'khoa-hoc' })).status).toBe(422); // trường B có bộ sưu tập nhưng chưa có tài liệu
  });
});

const importTo = (user: User, dir: string, extra: object = {}) =>
  inSchool(user.school, () => importPackage(
    { importer: app.get(BulkImport), uploads: app.get(Uploads, { strict: false }), ingestion: app.get(Ingestion, { strict: false }) },
    { dir, actorId: user.id, ...extra }));
const copyOf = (name: string) => {
  const target = join(scratch, name);
  rmSync(target, { recursive: true, force: true });
  cpSync(exported.destPath, target, { recursive: true });
  return target;
};

describe('Nhập gói về trường khác', () => {
  let result: Awaited<ReturnType<typeof importTo>>;
  it('Khứ hồi xuất → nhập: metadata và SHA-256 tệp khớp từng mục; bản nháp, quyền đóng, không nhập handle', async () => {
    result = await importTo(other, exported.destPath, { name: 'khu-hoi' });
    expect(result).toMatchObject({ items: 5, created: 5, duplicate: 0, error: 0, files: { verified: 4, mismatch: 0, failed: 0, pending: 0 }, problems: [] });
    const imported = await q(`SELECT id FROM catalog.instance WHERE tenant_id = $1 AND import_key IS NOT NULL ORDER BY id`, [b.id]);
    expect(imported).toHaveLength(5);
    const [sourceForms, targetForms] = [await forms(a, [thesis, book, secret, grouped, members]), await forms(b, imported.map((r) => r.id))];
    for (const source of sourceForms) {
      const target = targetForms.find((t) => t.form.title === source.form.title)!;
      expect(target, source.form.title).toBeDefined();
      expect(target.form).toEqual(source.form);
      expect(target.collections).toEqual(source.collections);
      expect(target.handle).toBeNull(); // handle không nhập
    }
    expect(sourceForms.find((s) => s.id === thesis)!.handle).toBe('20.500.99999/lu-van-1');
    expect(await q(`SELECT DISTINCT visibility FROM catalog.instance WHERE tenant_id = $1 AND import_key IS NOT NULL`, [b.id])).toEqual([{ visibility: 'staff' }]);
    // Tệp: cùng SHA-256 cho từng nhãn của từng tài liệu; quyền đọc đóng.
    const files = (school: School) => q(`SELECT i.title, o.label, encode(f.sha256, 'hex') AS sha FROM repository.file f
                                          JOIN repository.digital_object o ON (o.tenant_id, o.id) = (f.tenant_id, f.digital_object_id)
                                          JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
                                         WHERE f.role = 'original' AND f.tenant_id = $1 AND i.import_key IS NOT NULL ORDER BY 1, 2`, [school.id]);
    const sent = (await q(`SELECT i.title, o.label, encode(f.sha256, 'hex') AS sha FROM repository.file f
                             JOIN repository.digital_object o ON (o.tenant_id, o.id) = (f.tenant_id, f.digital_object_id)
                             JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
                            WHERE f.role = 'original' AND f.tenant_id = $1 AND i.id = ANY ($2) ORDER BY 1, 2`, [a.id, [thesis, book, members]]));
    expect(await files(b)).toEqual(sent);
    expect(await q(`SELECT 1 FROM access.policy p JOIN repository.digital_object o ON (o.tenant_id, o.id) = (p.tenant_id, p.digital_object_id)
                     WHERE p.tenant_id = $1 AND p.level <> 'closed'`, [b.id])).toEqual([]);
    expect((await call(other, 'GET', `/v1/instances/${imported[0]!.id}/readings`)).body).toEqual([]);
    const [job] = await q(`SELECT id FROM preservation.transfer_job WHERE kind = 'import' AND tenant_id = $1 AND name = 'khu-hoi'`, [b.id]);
    expect(await q(`SELECT status FROM preservation.transfer_job WHERE id = $1`, [job.id])).toEqual([{ status: 'done' }]);
    expect(await q(`SELECT action FROM platform.audit_log WHERE tenant_id = $1 AND action LIKE 'bulk.import.%' ORDER BY at`, [b.id]).then((r) => new Set(r.map((x) => x.action)))).toEqual(new Set(['bulk.import.begin', 'bulk.import.item', 'bulk.import.finish']));
  }, 90_000);

  it('Nhập lại cùng gói không nhân đôi: mục đã có được nhận ra, tệp không tải lại', async () => {
    const before = await q(`SELECT (SELECT count(*) FROM catalog.instance WHERE tenant_id = $1)::int AS records, (SELECT count(*) FROM repository.upload WHERE tenant_id = $1)::int AS uploads`, [b.id]);
    const again = await importTo(other, exported.destPath, { name: 'lan-hai' });
    expect(again).toMatchObject({ items: 5, created: 0, duplicate: 5, error: 0, files: { verified: 4, mismatch: 0 }, problems: [] });
    expect(await q(`SELECT (SELECT count(*) FROM catalog.instance WHERE tenant_id = $1)::int AS records, (SELECT count(*) FROM repository.upload WHERE tenant_id = $1)::int AS uploads`, [b.id])).toEqual(before);
  }, 60_000);

  it('Gói bị sửa một byte: cả gói bị từ chối, không ghi gì', async () => {
    const dir = copyOf('hong-byte');
    const pdf = readdirSync(join(dir, 'data', 'items'), { recursive: true }).find((f) => String(f).endsWith('.pdf'))!;
    const path = join(dir, 'data', 'items', String(pdf));
    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from('x')]));
    const count = async () => (await q(`SELECT count(*)::int AS n FROM catalog.instance WHERE tenant_id = $1`, [b.id]))[0].n;
    const before = await count();
    await expect(importTo(other, dir)).rejects.toThrow(PackageRejected);
    await expect(importTo(other, dir)).rejects.toThrow(/Sai SHA-256/);
    expect(await count()).toBe(before);
    // Thiếu manifest cũng bị từ chối.
    rmSync(join(dir, 'manifest-sha256.txt'));
    await expect(importTo(other, dir)).rejects.toThrow(/manifest/);
  });

  it('Checksum của mục không khớp tệp (manifest vẫn đúng): chỉ mục đó bị loại, mục khác vẫn nhập', async () => {
    const dir = copyOf('sai-checksum-muc');
    const items = join(dir, 'data', 'items');
    const first = readdirSync(items).find((name) => readdirSync(join(items, name)).some((f) => f.endsWith('.pdf')))!;
    const sums = join(items, first, 'checksums.sha256');
    writeFileSync(sums, readFileSync(sums, 'utf8').replace(/^[0-9a-f]{64}(  .*\.pdf)$/m, `${'0'.repeat(64)}$1`));
    // Viết lại manifest BagIt cho khớp để chỉ còn lỗi ở mức mục.
    const paths = (readdirSync(join(dir, 'data'), { recursive: true }) as string[]).filter((p) => statSync(join(dir, 'data', p)).isFile());
    writeFileSync(join(dir, 'manifest-sha256.txt'), manifestText(await Promise.all(paths.map(async (p) => ({ path: `data/${p.split('\\').join('/')}`, sha256: await sha256File(join(dir, 'data', p)), bytes: 0 })))));
    const result = await importTo(other, dir, { dryRun: true });
    expect(result).toMatchObject({ items: 5, error: 1 });
    expect(result.problems.join('\n')).toMatch(/Sai checksum tệp/);
  });

  it('Khai SHA-256 sai khi nhập qua API: tệp vào kho nhưng bị gắn "checksum_mismatch", không coi là đạt', async () => {
    const job = (await call(other, 'POST', 'imports', { name: 'sai-sha' })).body;
    const xml = buildDublinCore({ kind: 'book', title: 'Mục sai checksum', subtitle: null, language: 'vi', publisher: null, publishedYear: null, abstract: { vi: null, en: null }, contributors: [], subjects: [], isbn: [], issn: [], doi: [] });
    const contents = 'bad.pdf\tbundle:ORIGINAL\tdescription:Toàn văn\n';
    const added = await call(other, 'POST', `imports/${job.id}/items`, { name: 'muc1', dublinCore: xml, contents, files: [{ name: 'bad.pdf', sha256: '1'.repeat(64) }] });
    expect(added.status, added.text).toBe(201);
    expect(added.body).toMatchObject({ status: 'created', files: [{ name: 'bad.pdf', state: 'waiting' }] });
    const content = pdfs[0]!;
    const begun = await call(other, 'POST', `/v1/cataloging/records/${added.body.instanceId}/uploads`, { fileName: 'bad.pdf', size: content.length, label: 'Toàn văn', policy: { level: 'closed' } });
    await call(other, 'PUT', `/v1/cataloging/uploads/${begun.body.id}/parts/1`, content);
    await call(other, 'POST', `/v1/cataloging/uploads/${begun.body.id}/finish`);
    await inSchool(b, () => app.get(Ingestion, { strict: false }).next(quiet, begun.body.id));
    const status = (await call(other, 'GET', `imports/${job.id}`)).body;
    expect(status.items[0].files[0]).toMatchObject({ state: 'checksum_mismatch' });
    const finished = (await call(other, 'POST', `imports/${job.id}/finish`)).body;
    expect(finished.summary).toMatchObject({ mismatch: 1, verified: 0 });
  });

  it('Thiếu SHA-256 của tệp trong contents thì mục bị từ chối', async () => {
    const xml = buildDublinCore({ kind: 'book', title: 'Không checksum', subtitle: null, language: 'vi', publisher: null, publishedYear: null, abstract: { vi: null, en: null }, contributors: [], subjects: [], isbn: [], issn: [], doi: [] });
    const item = (await call(other, 'POST', 'imports/preview-item', { name: 'm', dublinCore: xml, contents: 'x.pdf\tbundle:ORIGINAL\n', files: [] })).body;
    expect(item).toMatchObject({ status: 'error', errors: [expect.stringMatching(/Thiếu SHA-256/)] });
  });

  it('XXE và XML nở: bị chặn, không ghi gì; mục lạ không làm hỏng các mục khác', async () => {
    const job = (await call(other, 'POST', 'imports', { name: 'xxe' })).body;
    const count = async () => (await q(`SELECT count(*)::int AS n FROM catalog.instance WHERE tenant_id = $1`, [b.id]))[0].n;
    const before = await count();
    const evil = [
      '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><dublin_core><dcvalue element="title" qualifier="none">&xxe;</dcvalue></dublin_core>',
      '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><dublin_core><dcvalue element="title" qualifier="none">&b;</dcvalue></dublin_core>',
      '<?xml version="1.0"?><!DOCTYPE d SYSTEM "http://127.0.0.1:1/x.dtd"><dublin_core/>',
    ];
    for (const [index, dublinCore] of evil.entries()) {
      const reply = await call(other, 'POST', `imports/${job.id}/items`, { name: `xxe${index}`, dublinCore, contents: '' });
      expect(reply.body, reply.text).toMatchObject({ status: 'error', errors: [expect.stringMatching(/DOCTYPE/)], instanceId: null });
      expect(JSON.stringify(reply.body)).not.toMatch(/root:|passwd/);
    }
    expect(await count()).toBe(before);
    // Thực thể ngoài không có DOCTYPE, phần tử lạ, XML hỏng, quá lớn, quá nhiều giá trị.
    expect(() => parseDublinCore('<dublin_core>&xxe;</dublin_core>')).toThrow(/hỏng/);
    expect(() => parseDublinCore('<dublin_core><script/></dublin_core>')).toThrow(/không có trong/);
    expect(() => parseDublinCore('<dublin_core><dcvalue element="title"')).toThrow(/hỏng/);
    expect(() => parseDublinCore(`<dublin_core>${'x'.repeat(1_000_001)}</dublin_core>`)).toThrow(/1 MB/);
    expect(() => parseDublinCore(`<dublin_core>${'<dcvalue element="subject">a</dcvalue>'.repeat(1001)}</dublin_core>`)).toThrow(/quá 1000/);
    // Tên tệp thoát thư mục.
    expect(parseItem({ dublinCore: buildDublinCore({ kind: 'book', title: 'x', subtitle: null, language: 'vi', publisher: null, publishedYear: null, abstract: { vi: null, en: null }, contributors: [], subjects: [], isbn: [], issn: [], doi: [] }), contents: '../../etc/passwd\tbundle:ORIGINAL\n' }).errors).toEqual([expect.stringMatching(/không hợp lệ/)]);
    // Một mục hỏng không chặn mục tốt.
    const good = buildDublinCore({ kind: 'book', title: 'Mục tốt sau mục hỏng', subtitle: null, language: 'vi', publisher: null, publishedYear: 2020, abstract: { vi: null, en: null }, contributors: [{ name: 'A', role: 'author' }], subjects: [], isbn: [], issn: [], doi: [] });
    expect((await call(other, 'POST', `imports/${job.id}/items`, { name: 'tot', dublinCore: good, contents: '' })).body).toMatchObject({ status: 'created' });
    expect(await count()).toBe(before + 1);
  });

  it('Giới hạn số mục qua trình duyệt; gửi lại cùng tên mục trả lại mục cũ; trường khác không đụng được', async () => {
    const job = (await call(other, 'POST', 'imports', { name: 'gioi-han' })).body;
    const xml = (title: string) => buildDublinCore({ kind: 'book', title, subtitle: null, language: 'vi', publisher: null, publishedYear: null, abstract: { vi: null, en: null }, contributors: [], subjects: [], isbn: [], issn: [], doi: [] });
    const importer = app.get(BulkImport);
    const run = (body: Record<string, unknown>, limit: number) => inSchool(b, () => importer.addItem(job.id, body, { actorId: other.id }, { limit }));
    expect(await run({ name: 'a', dublinCore: xml('Giới hạn 1'), contents: '' }, 1)).toMatchObject({ status: 'created' });
    expect(await run({ name: 'a', dublinCore: xml('Giới hạn 1'), contents: '' }, 1)).toMatchObject({ seq: 1, status: 'created' }); // gửi lại, cùng mục
    await expect(run({ name: 'b', dublinCore: xml('Giới hạn 2'), contents: '' }, 1)).rejects.toMatchObject({ status: 422 });
    expect((await call(lan, 'GET', `imports/${job.id}`)).status).toBe(404);
    expect((await call(lan, 'POST', `imports/${job.id}/items`, { name: 'x', dublinCore: xml('X'), contents: '' })).status).toBe(404);
    expect((await call(lan, 'POST', `imports/${job.id}/undo`)).status).toBe(404);
  });

  it('Hoàn tác nhập: xoá bản nháp chưa ai đụng, giữ bản đã có tệp số', async () => {
    const job = (await q(`SELECT id FROM preservation.transfer_job WHERE kind = 'import' AND tenant_id = $1 AND name = 'khu-hoi'`, [b.id]))[0];
    const noFile = await q(`SELECT i.id FROM catalog.instance i JOIN preservation.transfer_item t ON t.instance_id = i.id
                             WHERE t.job_id = $1 AND NOT EXISTS (SELECT FROM repository.digital_object o WHERE o.instance_id = i.id)`, [job.id]);
    expect(noFile).toHaveLength(2); // bản ghi đóng và bản chỉ cho nhóm: không có tệp trong gói
    const undone = await call(other, 'POST', `imports/${job.id}/undo`);
    expect(undone.body).toEqual({ removed: 2, kept: 3 });
    expect(await q('SELECT 1 FROM catalog.instance WHERE id = ANY ($1)', [noFile.map((r) => r.id)])).toEqual([]);
    expect((await q('SELECT status FROM preservation.transfer_job WHERE id = $1', [job.id]))[0].status).toBe('undone');
    expect((await call(other, 'POST', `imports/${job.id}/undo`)).status).toBe(409);
    const items = (await call(other, 'GET', `imports/${job.id}`)).body.items;
    expect(items.filter((i: any) => i.status === 'undone')).toHaveLength(2);
  });
});
