// Bài thử công cụ lấy lại một trường, trên CSDL tạm unilib_bk_*:
//   node --test ops/backup/lay-lai-truong.test.mjs
// Cần psql và PostgreSQL 18 (mặc định của docker compose); đổi bằng TEST_ADMIN_URL.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { A, B, bulk, disaster, fingerprint, load, ofTenant, run } from './du-lieu-thu.mjs';
import { restoreTenant } from './lay-lai-truong.mjs';

const ADMIN = process.env.TEST_ADMIN_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres';
const url = (database) => Object.assign(new URL(ADMIN), { pathname: `/${database}` }).href;
const name = (suffix) => `unilib_bk_${process.pid}_${suffix}`;
const created = [];
const work = mkdtempSync(join(tmpdir(), 'unilib-bk-thu-'));
let source;

function database(suffix, template) {
  run(ADMIN, `CREATE DATABASE ${name(suffix)}${template ? ` TEMPLATE ${template}` : ''}`);
  created.push(name(suffix));
  return url(name(suffix));
}
/** Đích: bản sao y của nguồn (như lúc vừa sao lưu xong), trường A đã tạm dừng. */
function live(suffix) {
  const connection = database(suffix, name('nguon'));
  run(connection, `UPDATE tenancy.tenant SET status = 'suspended' WHERE id = '${A}'`);
  return connection;
}
const restore = (destination, options) => restoreTenant({ source, destination, slug: 'mau1', confirm: 'mau1', ...options });
const sameAsSource = (destination) => assert.deepEqual(
  ofTenant(fingerprint(destination, { keepStatus: false }), A), ofTenant(fingerprint(source, { keepStatus: false }), A));

before(() => {
  source = database('nguon');
  load(source, { rows: 40 });
  // Bảng "thêm sau", công cụ chưa biết: identity, cột generated, và một bảng phân vùng.
  run(source, `
    CREATE TABLE platform.them_sau (
      tenant_id uuid NOT NULL REFERENCES tenancy.tenant, so bigint GENERATED ALWAYS AS IDENTITY,
      ten text NOT NULL, hoa text GENERATED ALWAYS AS (upper(ten)) STORED, PRIMARY KEY (tenant_id, so));
    CREATE TABLE platform.chia_nho (tenant_id uuid NOT NULL REFERENCES tenancy.tenant, nam int NOT NULL, PRIMARY KEY (tenant_id, nam))
      PARTITION BY RANGE (nam);
    CREATE TABLE platform.chia_nho_2025 PARTITION OF platform.chia_nho FOR VALUES FROM (2025) TO (2026);
    CREATE TABLE platform.chia_nho_2026 PARTITION OF platform.chia_nho FOR VALUES FROM (2026) TO (2027);
    SELECT tenancy.protect_all();
    INSERT INTO platform.them_sau (tenant_id, ten) SELECT t, 'dòng ' || i FROM unnest(ARRAY['${A}','${B}']::uuid[]) t, generate_series(1, 3) i;
    INSERT INTO platform.chia_nho SELECT t, y FROM unnest(ARRAY['${A}','${B}']::uuid[]) t, (VALUES (2025), (2026)) y(y);
    -- Một tháng cũ của nhật ký, để thử đích thiếu phân vùng.
    CREATE TABLE platform.audit_log_202001 (LIKE platform.audit_log INCLUDING ALL);
    SELECT tenancy.protect('platform.audit_log_202001');
    ALTER TABLE platform.audit_log ATTACH PARTITION platform.audit_log_202001 FOR VALUES FROM ('2020-01-01 00:00+00') TO ('2020-02-01 00:00+00');
    INSERT INTO platform.audit_log (tenant_id, at, actor_kind, action, resource) VALUES ('${A}', '2020-01-15 12:00+00', 'system', 'cu', 'x');
    INSERT INTO catalog.handle_counter (tenant_id, last_value) VALUES ('${A}', 5), ('${B}', 7);`);
});

after(() => {
  for (const db of created) run(ADMIN, `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  rmSync(work, { recursive: true, force: true });
});

test('xem trước: in số dòng, không ghi gì, báo lý do sẽ từ chối', () => {
  const destination = database('xemtruoc', name('nguon'));
  disaster(destination, A);
  const before = fingerprint(destination);
  const report = restoreTenant({ source, destination, slug: 'mau1' });
  assert.equal(report.applied, false);
  const person = report.tables.find((t) => t.name === 'iam.person');
  assert.equal(person.live, 0);
  assert.equal(person.back, person.source);
  assert.ok(person.source > 40);
  assert.match(report.blockers.join(), /suspended/);
  assert.deepEqual(fingerprint(destination), before);
});

test('cảnh báo những thứ đang chờ gửi trong bản sao lưu sẽ được gửi lại', () => {
  const backup = database('chogui', name('nguon'));
  run(backup, `INSERT INTO platform.outbox (tenant_id, type, subject, data) VALUES ('${A}', 'vn.edu.unilib.loan.created.v1', 'loans/x', '{}')`);
  const report = restoreTenant({ source: backup, destination: live('chogui_dich'), slug: 'mau1' });
  assert.match(report.warnings.join('\n'), /sự kiện chưa phát/);
});

test('từ chối khi trường còn hoạt động, xác nhận sai, hay nguồn trùng đích; không ghi gì', () => {
  const destination = database('tuchoi', name('nguon'));
  disaster(destination, A);
  const before = fingerprint(destination);
  assert.throws(() => restore(destination), /suspended/);
  assert.throws(() => restore(destination, { confirm: 'mau2' }), /xac-nhan/);
  assert.throws(() => restore(source), /cùng một CSDL/);
  assert.throws(() => restore(destination, { slug: 'khongco', confirm: 'khongco' }), /không có trường/);
  assert.deepEqual(fingerprint(destination), before);
});

test('sau sự cố: trường A về đúng bản sao lưu, mọi dòng của trường khác giữ nguyên', () => {
  const destination = live('suco');
  disaster(destination, A);
  bulk(destination, B, 25, 'sau'); // trường khác vẫn làm việc sau thời điểm sao lưu
  run(destination, `UPDATE iam.person SET full_name = 'đổi sau sao lưu' WHERE tenant_id = '${B}' AND external_id = 'sau-1';
    UPDATE catalog.handle_counter SET last_value = 99 WHERE tenant_id = '${B}';`);
  const others = ofTenant(fingerprint(destination), B);
  const report = restore(destination);
  assert.equal(report.applied, true);
  sameAsSource(destination);
  assert.deepEqual(ofTenant(fingerprint(destination), B), others);
  assert.equal(run(destination, `SELECT status FROM tenancy.tenant WHERE id = '${A}'`), 'suspended');
  // Bảng thêm sau: identity giữ nguyên số, cột generated được tính lại, phân vùng đi qua bảng cha.
  assert.equal(run(destination, `SELECT string_agg(so || ':' || hoa, ',' ORDER BY so) FROM platform.them_sau WHERE tenant_id = '${A}'`),
    '1:DÒNG 1,2:DÒNG 2,3:DÒNG 3');
  assert.equal(run(destination, `SELECT count(*) FROM platform.chia_nho WHERE tenant_id = '${A}'`), '2');
});

test('dòng sổ chỉ-thêm ghi sau sao lưu: từ chối, hoặc xuất ra tệp rồi mới bỏ; bộ đếm handle không lùi', () => {
  const destination = live('so');
  bulk(destination, A, 7, 'moi');
  run(destination, `UPDATE catalog.handle_counter SET last_value = 9 WHERE tenant_id = '${A}'`);
  const before = fingerprint(destination);
  assert.throws(() => restore(destination), /chỉ-thêm.*circulation\.ledger: 7.*platform\.audit_log: 7/s);
  assert.deepEqual(fingerprint(destination), before);

  const exportDir = join(work, 'so');
  const report = restore(destination, { exportDir });
  assert.equal(report.applied, true);
  const lines = (table) => readFileSync(join(exportDir, `${table}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines('circulation.ledger').length, 7);
  assert.ok(lines('platform.audit_log').every((row) => row.action === 'thu.moi' && row.tenant_id === A));
  assert.equal(report.exported.length, 2);
  assert.equal(run(destination, `SELECT last_value FROM catalog.handle_counter WHERE tenant_id = '${A}'`), '9');
  assert.deepEqual(ofTenant(fingerprint(destination), B), ofTenant(before, B));
  // Ngoài bộ đếm (cố ý không lùi), trường A đúng bằng nguồn.
  run(destination, `UPDATE catalog.handle_counter SET last_value = 5 WHERE tenant_id = '${A}'`);
  sameAsSource(destination);
});

test('trường đã bị xoá cả dòng tenant; phân vùng nhật ký thiếu ở đích được tạo lại', () => {
  const destination = live('mat');
  disaster(destination, A);
  run(destination, `BEGIN; SET LOCAL session_replication_role = replica;
    DELETE FROM tenancy.integration WHERE tenant_id = '${A}'; DELETE FROM tenancy.domain WHERE tenant_id = '${A}';
    DELETE FROM tenancy.tenant WHERE id = '${A}'; COMMIT;
    DROP TABLE platform.audit_log_202001;`);
  const others = ofTenant(fingerprint(destination), B);
  const report = restore(destination);
  assert.equal(report.tenantMissing, true);
  assert.deepEqual(report.partitions, ['platform.audit_log_202001']);
  sameAsSource(destination);
  assert.deepEqual(ofTenant(fingerprint(destination), B), others);
  assert.equal(run(destination, 'SELECT count(*) FROM tenancy.unprotected_table'), '0');
});

test('lỗi giữa chừng (tên miền đã thuộc trường khác) thì không có gì thay đổi', () => {
  const destination = live('trung');
  run(destination, `UPDATE tenancy.domain SET tenant_id = '${B}', is_primary = false WHERE domain = 'lib.mau1.example'`);
  disaster(destination, A);
  const before = fingerprint(destination);
  assert.throws(() => restore(destination), /duplicate key/);
  assert.deepEqual(fingerprint(destination), before);
});

test('đối chiếu lệch trong giao dịch thì rollback', () => {
  const destination = live('lech');
  // Trigger ENABLE ALWAYS vẫn chạy ở chế độ replica: giả lập dữ liệu bị đổi trên đường nạp.
  run(destination, `CREATE FUNCTION public.doi_ten() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.full_name := NEW.full_name || '!'; RETURN NEW; END $$;
    CREATE TRIGGER doi_ten BEFORE INSERT ON iam.person FOR EACH ROW EXECUTE FUNCTION public.doi_ten();
    ALTER TABLE iam.person ENABLE ALWAYS TRIGGER doi_ten;`);
  const before = fingerprint(destination);
  assert.throws(() => restore(destination), /Đối chiếu lệch ở iam\.person/);
  assert.deepEqual(fingerprint(destination), before);
});

test('khoá ngoại được kiểm lại vì trigger khoá ngoại bị tắt', () => {
  const destination = live('fk');
  // Một bảng chung (không theo trường) mà đích thiếu dòng: chỉ lần kiểm lại mới thấy.
  run(source, `CREATE TABLE platform.danh_muc (ma int PRIMARY KEY);
    CREATE TABLE platform.tro_toi (tenant_id uuid NOT NULL REFERENCES tenancy.tenant, ma int NOT NULL REFERENCES platform.danh_muc);
    INSERT INTO platform.danh_muc VALUES (1); INSERT INTO platform.tro_toi VALUES ('${A}', 1);`);
  run(destination, `CREATE TABLE platform.danh_muc (ma int PRIMARY KEY);
    CREATE TABLE platform.tro_toi (tenant_id uuid NOT NULL REFERENCES tenancy.tenant, ma int NOT NULL REFERENCES platform.danh_muc);`);
  try {
    const before = fingerprint(destination);
    assert.throws(() => restore(destination), /Khoá ngoại tro_toi_ma_fkey/);
    assert.deepEqual(fingerprint(destination), before);
  } finally {
    run(source, 'DROP TABLE platform.tro_toi, platform.danh_muc');
  }
});

test('lược đồ nguồn và đích lệch cột thì dừng', () => {
  const destination = live('cot');
  run(destination, 'ALTER TABLE iam.person ADD COLUMN moi text');
  assert.throws(() => restore(destination), /không khớp.*\n.*iam\.person khác cột/s);
});

test('dòng lệnh: mặc định chỉ xem trước, lỗi thì mã thoát khác 0', () => {
  const destination = live('cli');
  const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('lay-lai-truong.mjs', import.meta.url)),
    '--nguon', source, '--dich', destination, '--truong', 'mau1', ...args], { encoding: 'utf8' });
  const preview = cli();
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Chỉ xem trước, chưa ghi gì/);
  const wrong = cli('--xac-nhan', 'nham');
  assert.equal(wrong.status, 1);
  const done = cli('--xac-nhan', 'mau1');
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /ĐÃ NẠP, đối chiếu khớp/);
});
