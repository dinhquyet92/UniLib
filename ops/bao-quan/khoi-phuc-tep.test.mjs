// Bài thử công cụ khôi phục một tệp, trên CSDL tạm unilib_bq_* và kho tệp giả trong bộ nhớ:
//   node --test ops/bao-quan/khoi-phuc-tep.test.mjs
// Cần psql và PostgreSQL 18 (mặc định của docker compose); đổi bằng TEST_ADMIN_URL.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { after, before, test } from 'node:test';
import { schemaSql } from '../../scripts/db.mjs';
import { digest, psql, restoreFile, RestoreError } from './khoi-phuc-tep.mjs';

const ADMIN = process.env.TEST_ADMIN_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres';
const database = `unilib_bq_${process.pid}`;
const connection = Object.assign(new URL(ADMIN), { pathname: `/${database}` }).href;
const work = mkdtempSync(join(tmpdir(), 'unilib-bq-thu-'));
const A = '0000000a-0000-0000-0000-000000000000';
const B = '0000000b-0000-0000-0000-000000000000';
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
const GOOD = Buffer.from('%PDF-1.7 nội dung gốc đúng');
const q = (sql) => psql(connection, `${sql}`);
const rows = (sql) => psql(connection, `SELECT 'J ' || coalesce(json_agg(r), '[]')::text FROM (${sql}) r;`)[0];

/** Kho tệp giả: put và get theo (bucket, khoá). `corrupt` làm kho trả sai khi đọc lại. */
function memory({ corrupt = false } = {}) {
  const objects = new Map();
  const puts = [];
  return {
    objects, puts,
    async put(slug, bucket, key, body, length, mediaType) {
      const chunks = [];
      for await (const chunk of body) chunks.push(chunk);
      const content = Buffer.concat(chunks);
      assert.equal(content.length, length);
      puts.push({ slug, bucket, key, mediaType });
      objects.set(`${bucket}/${key}`, content);
    },
    async get(slug, bucket, key) {
      const content = objects.get(`${bucket}/${key}`);
      if (!content) throw new Error('không có');
      return { body: Readable.from([corrupt ? Buffer.from('khác') : content]), length: content.length };
    },
  };
}
const candidate = (name, content) => {
  const path = join(work, name);
  writeFileSync(path, content);
  return path;
};
const state = (id) => rows(`SELECT fixity_state AS state, fixity_checked_at IS NOT NULL AS checked FROM repository.file WHERE id = '${id}'`)[0];
const events = (id) => rows(`SELECT event_type AS type, outcome, outcome_detail AS detail, agent_kind AS agent FROM preservation.event WHERE linking_object = '${id}' ORDER BY event_at, id`);
const audits = (id) => rows(`SELECT action, actor_kind AS actor FROM platform.audit_log WHERE resource = 'files/${id}' ORDER BY at, id`);

let n = 0;
/** Một tệp đang báo hỏng ở trường A (hoặc B). */
function seed({ tenant = A, role = 'original', fixity = 'mismatch' } = {}) {
  const suffix = String(++n).padStart(12, '0');
  const [object, file] = [`bb000000-0000-0000-0000-${suffix}`, `ff000000-0000-0000-0000-${suffix}`];
  q(`INSERT INTO catalog.instance (tenant_id, id, kind, title) VALUES ('${tenant}', '${object}', 'thesis', 'Tài liệu thử ${n}');
     INSERT INTO repository.digital_object (tenant_id, id, instance_id, label) VALUES ('${tenant}', '${object}', '${object}', 'Toàn văn');
     INSERT INTO repository.file (tenant_id, id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status, fixity_state)
     VALUES ('${tenant}', '${file}', '${object}', 1, '${role}', '${object}/1/${role}', 'application/pdf', ${GOOD.length}, decode('${sha(GOOD)}', 'hex'), 'clean', '${fixity}');`);
  return { file, key: `${object}/1/${role}` };
}
const options = (extra) => ({ connection, slug: 'mau1', ...extra });

before(() => {
  psql(ADMIN, `CREATE DATABASE ${database};`);
  psql(connection, schemaSql());
  q(`INSERT INTO tenancy.tenant (id, slug, name, status, handle_prefix) VALUES
       ('${A}', 'mau1', 'Trường mẫu 1', 'active', '20.500.99999'), ('${B}', 'mau2', 'Trường mẫu 2', 'active', '20.500.99998');`);
});
after(() => {
  rmSync(work, { recursive: true, force: true });
  psql(ADMIN, `DROP DATABASE IF EXISTS ${database} WITH (FORCE);`);
});

test('Mặc định chỉ xem trước: tính SHA-256 ứng viên, không ghi kho, không ghi CSDL', async () => {
  const { file } = seed();
  const storage = memory();
  const report = await restoreFile(options({ fileId: file, candidate: candidate('dung.pdf', GOOD), storage }));
  assert.deepEqual([report.applied, report.verdict, report.candidate], [false, 'match', sha(GOOD)]);
  assert.match(report.message, /--xac-nhan/);
  assert.equal(storage.puts.length, 0);
  assert.deepEqual(await state(file), { state: 'mismatch', checked: false });
  assert.deepEqual(await events(file), []);
});

test('Ứng viên sai SHA-256 hoặc sai cỡ bị từ chối, kể cả khi đã xác nhận', async () => {
  const { file } = seed();
  const storage = memory();
  for (const [name, content] of [['sai.pdf', Buffer.from('nội dung khác hẳn')], ['ngan.pdf', GOOD.subarray(0, 5)], ['rong.pdf', Buffer.alloc(0)]]) {
    await assert.rejects(restoreFile(options({ fileId: file, candidate: candidate(name, content), confirm: file, storage })), (error) => {
      assert.ok(error instanceof RestoreError);
      assert.match(error.message, /Từ chối.*Không ghi gì/);
      return true;
    });
  }
  assert.equal(storage.puts.length, 0);
  assert.deepEqual(await state(file), { state: 'mismatch', checked: false });
  assert.deepEqual(await events(file), []);
});

test('Xác nhận đúng mã tệp và ứng viên đúng: ghi vào đúng khoá, đọc lại khớp, tệp về ok, có sự kiện restore, audit, dòng kiểm', async () => {
  const { file, key } = seed();
  const storage = memory();
  const report = await restoreFile(options({ fileId: file, candidate: candidate('dung.pdf', GOOD), confirm: file, storage }));
  assert.deepEqual([report.applied, report.verdict], [true, 'restored']);
  assert.deepEqual(storage.puts, [{ slug: 'mau1', bucket: 'originals', key, mediaType: 'application/pdf' }]);
  assert.deepEqual(await state(file), { state: 'ok', checked: true });
  assert.deepEqual(await events(file), [{ type: 'restore', outcome: 'success', detail: 'Khôi phục từ bản ứng viên có SHA-256 đúng, đã đọc lại kiểm tra', agent: 'system' }]);
  assert.deepEqual(await audits(file), [{ action: 'repository.file.fixity_restored', actor: 'system' }]);
  assert.deepEqual(rows(`SELECT outcome, attempt, bucket FROM preservation.fixity_check WHERE file_id = '${file}'`), [{ outcome: 'ok', attempt: 2, bucket: 'originals' }]);
  // sha256 trong CSDL không bị đụng tới.
  assert.equal(rows(`SELECT encode(sha256, 'hex') AS h FROM repository.file WHERE id = '${file}'`)[0].h, sha(GOOD));
  // Đã ok thì không còn gì để khôi phục.
  await assert.rejects(restoreFile(options({ fileId: file, candidate: candidate('dung.pdf', GOOD), confirm: file, storage })), /không báo hỏng/);
});

test('Bản đọc đi vào bucket serving; tệp mất (missing) cũng khôi phục được', async () => {
  const { file, key } = seed({ role: 'reading', fixity: 'missing' });
  const storage = memory();
  await restoreFile(options({ fileId: file, candidate: candidate('dung.pdf', GOOD), confirm: file, storage }));
  assert.deepEqual(storage.puts.map((p) => [p.bucket, p.key]), [['serving', key]]);
  assert.equal((await state(file)).state, 'ok');
});

test('Xác nhận sai mã tệp: từ chối ngay, không đọc gì', async () => {
  const { file } = seed();
  const other = seed().file;
  const storage = memory();
  await assert.rejects(restoreFile(options({ fileId: file, candidate: candidate('dung.pdf', GOOD), confirm: other, storage })), /--xac-nhan phải bằng đúng mã tệp/);
  assert.equal(storage.puts.length, 0);
});

test('Kho trả sai khi đọc lại: báo lỗi, tệp vẫn báo hỏng, có sự kiện thất bại', async () => {
  const { file } = seed();
  const storage = memory({ corrupt: true });
  await assert.rejects(restoreFile(options({ fileId: file, candidate: candidate('dung.pdf', GOOD), confirm: file, storage })), /đọc lại từ kho KHÔNG khớp/);
  assert.deepEqual(await state(file), { state: 'mismatch', checked: false });
  assert.deepEqual((await events(file)).map((e) => [e.type, e.outcome]), [['restore', 'failure']]);
  assert.deepEqual(await audits(file), []);
});

test('Không còn ứng viên: đánh dấu mất cần lý do và xác nhận; mặc định chỉ xem trước', async () => {
  const { file } = seed({ fixity: 'missing' });
  await assert.rejects(restoreFile(options({ fileId: file, markLost: true })), /cần --ly-do/);
  const preview = await restoreFile(options({ fileId: file, markLost: true, reason: 'Tác giả không còn bản' }));
  assert.equal(preview.applied, false);
  assert.equal((await state(file)).state, 'missing');
  const done = await restoreFile(options({ fileId: file, markLost: true, reason: 'Tác giả không còn bản', confirm: file }));
  assert.deepEqual([done.applied, done.verdict], [true, 'lost']);
  assert.equal((await state(file)).state, 'lost');
  assert.match((await events(file))[0].detail, /đánh dấu mất: Tác giả không còn bản/);
  assert.deepEqual(await audits(file), [{ action: 'repository.file.fixity_marked_lost', actor: 'system' }]);
});

test('Tệp lost vẫn khôi phục được khi tìm thấy bản đúng', async () => {
  const { file } = seed({ fixity: 'lost' });
  await restoreFile(options({ fileId: file, candidate: candidate('dung.pdf', GOOD), confirm: file, storage: memory() }));
  assert.equal((await state(file)).state, 'ok');
});

test('Tệp trường khác, mã trường sai, mã tệp sai: không thấy', async () => {
  const mine = seed().file;
  const theirs = seed({ tenant: B }).file;
  const storage = memory();
  const ok = candidate('dung.pdf', GOOD);
  await assert.rejects(restoreFile(options({ fileId: theirs, candidate: ok, confirm: theirs, storage })), /Không có tệp này ở trường đã chọn/);
  await assert.rejects(restoreFile(options({ slug: 'khongco', fileId: mine, candidate: ok, storage })), /Không có trường đang hoạt động/);
  await assert.rejects(restoreFile(options({ fileId: 'khong-phai-uuid', candidate: ok, storage })), /Mã tệp không hợp lệ/);
  await assert.rejects(restoreFile(options({ slug: "mau1'; --", fileId: mine, candidate: ok, storage })), /Mã trường không hợp lệ/);
  assert.equal(storage.puts.length, 0);
  assert.equal((await state(theirs)).state, 'mismatch');
});

test('digest băm theo luồng', async () => {
  assert.deepEqual(await digest(Readable.from([Buffer.from('ab'), Buffer.from('c')])), { sha256: sha(Buffer.from('abc')), size: 3 });
});
