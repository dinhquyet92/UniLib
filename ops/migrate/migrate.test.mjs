// node --test ops/migrate/   (cần PostgreSQL 18, mặc định 127.0.0.1:5432 của compose; CSDL tạm unilib_mg_*, tự xoá)
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { blocks, difference } from './compare.mjs';
import { lint } from './lint.mjs';
import { check, freeze, markBaseline, run, state } from './migrate.mjs';

process.env.PGHOST ??= '127.0.0.1';
process.env.PGUSER ??= 'postgres';
process.env.PGPASSWORD ??= 'postgres';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const psql = (database, sql, env = {}) => {
  const result = spawnSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', database], { input: sql, encoding: 'utf8', env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
};

// pg_dump cũ hơn máy chủ thì không chạy được: dùng pg_dump trong container của compose.
if (!process.env.PG_DUMP) {
  const server = Number(psql('postgres', 'SHOW server_version_num;').slice(0, -4));
  const local = Number(/(\d+)\./.exec(spawnSync('pg_dump', ['--version'], { encoding: 'utf8' }).stdout ?? '')?.[1] ?? 0);
  if (local < server) process.env.PG_DUMP = `docker compose -f ${join(ROOT, 'compose.yaml')} exec -T postgres pg_dump -U ${process.env.PGUSER}`;
}

const PREFIX = `unilib_mg_t${randomBytes(3).toString('hex')}`;
const databases = [];
let work; // thư mục tạm: schema/ (bản sao lược đồ) và migrations/
let dir;

const createDatabase = (label, sql) => {
  const name = `${PREFIX}_${label}`;
  psql('postgres', `CREATE DATABASE ${name};`);
  databases.push(name);
  if (sql) psql(name, sql);
  return name;
};
const installed = (label) => {
  const name = createDatabase(label, readFileSync(join(dir, 'baseline.sql'), 'utf8'));
  markBaseline(name, { dir });
  return name;
};
const migration = (name, sql, folder = dir) => writeFileSync(join(folder, name), sql);
/** Bản sao thư mục migrations để thử tệp hỏng mà không ảnh hưởng bài khác. */
const copy = () => {
  const folder = mkdtempSync(join(work, 'm-'));
  cpSync(dir, folder, { recursive: true });
  return folder;
};
const edit = (file, find, replacement) => {
  const path = join(work, file);
  const text = readFileSync(path, 'utf8');
  assert.ok(text.includes(find), `không thấy "${find}" trong ${file}`);
  writeFileSync(path, text.replace(find, replacement));
};

const NEW_MODULE = `CREATE SCHEMA thongbao;
CREATE TABLE thongbao.tin (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id         uuid NOT NULL DEFAULT uuidv7(),
  person_id  uuid NOT NULL,
  noi_dung   text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person (tenant_id, id)
);
CREATE VIEW thongbao.tin_moi WITH (security_invoker = true) AS SELECT id, noi_dung FROM thongbao.tin;
`;

before(() => {
  work = mkdtempSync(join(tmpdir(), 'unilib-mg-'));
  dir = join(work, 'migrations');
  mkdirSync(dir);
  cpSync(join(ROOT, 'docs/database/schema'), join(work, 'schema'), { recursive: true });
});
after(() => {
  for (const name of databases) psql('postgres', `DROP DATABASE IF EXISTS ${name} WITH (FORCE);`);
  rmSync(work, { recursive: true, force: true });
});

describe('Soát thô', () => {
  const rejected = [
    'DROP TABLE iam.person;',
    'ALTER TABLE iam.person DROP COLUMN full_name;',
    'ALTER TABLE iam.person RENAME COLUMN full_name TO name;',
    'ALTER TABLE iam.person ALTER COLUMN full_name TYPE varchar(10);',
    'ALTER TABLE iam.person ALTER full_name SET DATA TYPE varchar(10);',
    'ALTER TABLE iam.person ALTER COLUMN email SET NOT NULL;',
    'ALTER TABLE iam.person ADD COLUMN x text NOT NULL;',
    'ALTER TABLE iam.person ADD x int NOT NULL CHECK (x > 0), ADD y text DEFAULT \'a\';',
    'ALTER TABLE iam.person SET SCHEMA public;',
    'TRUNCATE iam.person;',
    'DELETE FROM iam.person;',
    "DO $$ BEGIN IF true THEN DROP TABLE iam.person; END IF; END $$;",
    "-- an-toan: chỉ cho câu đầu\nSELECT 1; DROP TABLE iam.person;",
    'SELECT 1; -- an-toan: lời này nằm cuối câu trước\nDROP TABLE iam.person;',
    'COMMIT;',
    'BEGIN; SELECT 1; END;',
    '\\! echo',
    'CREATE INDEX CONCURRENTLY i ON iam.person (full_name);',
    "SELECT 'chưa đóng;",
    'SELECT 1; /* chưa đóng',
    'DO $$ chưa đóng',
    '-- chỉ có chú thích',
  ];
  const accepted = [
    'ALTER TABLE iam.person ADD COLUMN x text;',
    "ALTER TABLE iam.person ADD COLUMN x text NOT NULL DEFAULT '', ADD type int;",
    'ALTER TABLE iam.person ALTER COLUMN full_name DROP NOT NULL;',
    'ALTER TABLE iam.person ADD CONSTRAINT c CHECK (email IS NOT NULL) NOT VALID;',
    "COMMENT ON TABLE iam.person IS 'DROP TABLE; COMMIT;';",
    '-- DROP TABLE\n/* RENAME /* lồng */ */ SELECT 1;',
    'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN DELETE FROM a; DROP TABLE b; END $$;',
    'CREATE TABLE a.b (x uuid REFERENCES c ON DELETE CASCADE);',
    '-- an-toan: nới CHECK, bản cũ vẫn ghi được\nALTER TABLE t DROP CONSTRAINT t_state_check;',
  ];
  it('Từ chối', () => {
    for (const sql of rejected) assert.notDeepEqual(lint(sql, 'expand'), [], sql);
  });
  it('Cho qua', () => {
    for (const sql of accepted) assert.deepEqual(lint(sql, 'expand'), [], sql);
    assert.deepEqual(lint('ALTER TABLE iam.person DROP COLUMN x;', 'contract'), []);
    assert.notDeepEqual(lint('COMMIT;', 'contract'), []);
  });
});

describe('So lược đồ', () => {
  const table = (...columns) => `--\n-- Name: t; Type: TABLE; Schema: a; Owner: x\n--\n\nCREATE TABLE a.t (\n${columns.join(',\n')}\n);\n`;
  it('Bỏ qua thứ tự cột, không bỏ qua cột khác', () => {
    assert.equal(difference(table('    a int', '    b text'), table('    b text', '    a int')), '');
    assert.match(difference(table('    a int'), table('    a bigint')), /a int[\s\S]*a bigint/);
    assert.equal(blocks(table('    a int'))[0].key, 'TABLE a.t');
  });
});

describe('Đóng băng, chạy, kiểm', () => {
  let db;

  it('Chưa đóng băng: check không có gì để so; chưa đóng băng thì không đánh dấu được', () => {
    assert.match(check({ dir, schema: work }), /Chưa đóng băng/);
    assert.throws(() => markBaseline('postgres', { dir }), /Chưa đóng băng/);
  });

  it('Đóng băng một lần, cài từ baseline rồi đánh dấu một lần', () => {
    freeze({ dir, schema: work });
    assert.throws(() => freeze({ dir, schema: work }), /Đã đóng băng/);
    db = installed('that');
    assert.throws(() => markBaseline(db, { dir }), /đã đánh dấu/);
    assert.deepEqual(run(db, { dir }), []);
    assert.equal(psql(db, "SELECT has_table_privilege('unilib_app', 'tenancy.schema_migration', 'SELECT');"), 'f');
  });

  it('CSDL chưa đánh dấu hoặc chưa cài thì bị từ chối', () => {
    const raw = createDatabase('chua', readFileSync(join(dir, 'baseline.sql'), 'utf8'));
    assert.throws(() => run(raw, { dir }), /chưa đánh dấu baseline/);
    assert.throws(() => run(createDatabase('trong'), { dir }), /chưa cài lược đồ/);
  });

  it('Mở rộng chạy mặc định, thu gọn chạy riêng; chạy lại không làm gì', () => {
    migration('0001-them-ghi-chu.sql', "ALTER TABLE iam.person ADD COLUMN internal_note text;\nALTER TABLE iam.person ADD COLUMN old_note text;\n");
    migration('0002-module-thong-bao.sql', NEW_MODULE);
    migration('0003-bo-ghi-chu-cu.sql', '-- phase: contract\nALTER TABLE iam.person DROP COLUMN old_note;\n');
    // Cột đặt giữa bảng ở lược đồ, cuối bảng khi ALTER: check phải coi là giống.
    edit('schema/10-iam.sql', 'CREATE TABLE iam.person (\n', 'CREATE TABLE iam.person (\n  internal_note text,\n');
    // Số 98 để tệp giả không trùng số của module thật (trùng số là migrate.mjs từ chối).
    writeFileSync(join(work, 'schema/98-thongbao.sql'), NEW_MODULE);

    assert.deepEqual(run(db, { dir }), ['0001-them-ghi-chu.sql', '0002-module-thong-bao.sql']);
    assert.deepEqual(run(db, { dir }), []);
    // Schema mới: được bảo vệ và được cấp quyền; bảng thêm sau vào schema đó cũng có quyền.
    assert.equal(psql(db, `SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'thongbao.tin'::regclass;`), 't');
    assert.equal(psql(db, `SELECT has_schema_privilege('unilib_app','thongbao','USAGE') AND has_table_privilege('unilib_app','thongbao.tin','INSERT');`), 't');
    assert.deepEqual(run(db, { dir, phase: 'contract' }), ['0003-bo-ghi-chu-cu.sql']);
    assert.equal(psql(db, `SELECT count(*) FROM information_schema.columns WHERE table_schema='iam' AND table_name='person' AND column_name='old_note';`), '0');
    const { applied, problems } = state(db, dir);
    assert.equal(applied.size, 4);
    assert.deepEqual(problems, []);
  });

  it('check: khớp khi lược đồ và migration cùng đổi, báo đúng đối tượng khi lệch', () => {
    assert.match(check({ dir, schema: work }), /Khớp/);
    appendFileSync(join(work, 'schema/98-thongbao.sql'), 'CREATE INDEX tin_person ON thongbao.tin (tenant_id, person_id);\n');
    assert.throws(() => check({ dir, schema: work }), /INDEX thongbao\.tin_person[\s\S]*chỉ ở lược đồ/);
    migration('0004-chi-muc-tin.sql', 'CREATE INDEX tin_person ON thongbao.tin (tenant_id, person_id);\n');
    assert.match(check({ dir, schema: work }), /Khớp/);
  });

  it('check: tệp mở rộng dựa vào tệp thu gọn đứng trước bị phát hiện', () => {
    const folder = copy();
    migration('0005-bo.sql', '-- phase: contract\nDROP INDEX thongbao.tin_person;\n', folder);
    migration('0006-tao-lai.sql', 'CREATE INDEX tin_person ON thongbao.tin (tenant_id, person_id);\n', folder);
    assert.throws(() => check({ dir: folder, schema: work }), /already exists/);
  });

  it('Bị từ chối và hoàn tác trọn tệp', () => {
    const target = installed('tu_choi');
    const refused = (sql, pattern) => {
      const folder = copy();
      migration('0005-thu.sql', sql, folder);
      assert.throws(() => run(target, { dir: folder }), pattern, sql);
    };
    refused('ALTER TABLE iam.person DROP COLUMN full_name;', /không được DROP/);
    refused('CREATE TABLE iam.khong_truong (id int);', /tenant_id/);
    refused('CREATE VIEW iam.ho WITH (security_barrier) AS SELECT full_name FROM iam.person;', /security_invoker iam\.ho/);
    refused('CREATE SCHEMA hong;\nCREATE MATERIALIZED VIEW hong.m AS SELECT 1 AS x;', /hong\.m/);
    refused('ALTER TABLE iam.person ADD COLUMN nua text;\nSELECT 1/0;', /division by zero/);
    // 0001-0004 đã chạy trước tệp hỏng và ở lại; tệp hỏng không để lại gì.
    assert.equal(psql(target, `SELECT count(*) FROM tenancy.schema_migration WHERE name LIKE '0005%';`), '0');
    assert.equal(psql(target, `SELECT count(*) FROM information_schema.columns WHERE column_name = 'nua';`), '0');
    assert.equal(psql(target, `SELECT to_regnamespace('hong') IS NULL AND to_regclass('iam.khong_truong') IS NULL;`), 't');
  });

  it('Tệp đã chạy bị sửa, bị mất, chèn số cũ hay trùng số đều bị phát hiện', () => {
    const changed = copy();
    appendFileSync(join(changed, '0001-them-ghi-chu.sql'), '-- sửa\n');
    assert.match(state(db, changed).problems.join(), /0001-them-ghi-chu\.sql đã bị sửa/);
    assert.throws(() => run(db, { dir: changed }), /đã bị sửa/);

    const lost = copy();
    rmSync(join(lost, '0002-module-thong-bao.sql'));
    assert.throws(() => run(db, { dir: lost }), /không còn tệp/);

    const base = copy();
    appendFileSync(join(base, 'baseline.sql'), '-- sửa\n');
    assert.throws(() => run(db, { dir: base }), /baseline\.sql đã bị sửa/);

    run(db, { dir });
    migration('0006-sau.sql', 'SELECT 1;');
    run(db, { dir });
    const late = copy();
    migration('0005-muon.sql', 'SELECT 1;', late);
    assert.throws(() => run(db, { dir: late }), /số nhỏ hơn/);
    migration('0006-trung.sql', 'SELECT 1;', late);
    assert.throws(() => run(db, { dir: late }), /Trùng số/);
    rmSync(join(dir, '0006-sau.sql'));
    psql(db, `DELETE FROM tenancy.schema_migration WHERE name = '0006-sau.sql';`);
  });

  it('Thu gọn không chạy khi mở rộng đứng trước còn chờ; --to giới hạn số', () => {
    const target = installed('thu_tu');
    assert.throws(() => run(target, { dir, phase: 'contract' }), /còn chờ/);
    assert.deepEqual(run(target, { dir, to: '0001' }), ['0001-them-ghi-chu.sql']);
  });

  it('Phải là chủ CSDL đã cài, dù là superuser khác', () => {
    const role = `${PREFIX}_r`;
    psql('postgres', `CREATE ROLE ${role} LOGIN SUPERUSER PASSWORD 'x';`);
    const saved = [process.env.PGUSER, process.env.PGPASSWORD];
    try {
      [process.env.PGUSER, process.env.PGPASSWORD] = [role, 'x'];
      assert.throws(() => run(db, { dir }), /tài khoản đã cài CSDL/);
    } finally {
      [process.env.PGUSER, process.env.PGPASSWORD] = saved;
      psql('postgres', `DROP ROLE ${role};`);
    }
  });

  /** Giữ một phiên psql mở với lệnh đã chạy, trả hàm đóng. */
  const hold = (database, sql) =>
    new Promise((resolve, reject) => {
      const child = spawn('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', database], { stdio: ['pipe', 'pipe', 'inherit'] });
      child.on('error', reject);
      child.stdout.on('data', (data) => {
        if (String(data).includes('da_giu')) resolve(() => new Promise((done) => { child.on('close', done); child.stdin.end(); }));
      });
      child.stdin.write(`${sql}\nSELECT 'da_giu';\n`);
    });

  it('lock_timeout: bảng đang bị khoá thì bỏ cuộc, không xếp hàng chặn mọi người', async () => {
    const target = installed('khoa');
    const release = await hold(target, 'BEGIN; LOCK TABLE iam.person IN ACCESS SHARE MODE;');
    try {
      const started = Date.now();
      assert.throws(() => run(target, { dir, lockTimeout: '500ms' }), /lock timeout/);
      assert.ok(Date.now() - started < 5_000);
    } finally {
      await release();
    }
    assert.equal(run(target, { dir }).length, 3);
  });

  it('Advisory lock: tiến trình thứ hai bị từ chối', async () => {
    const target = installed('dong_thoi');
    const release = await hold(target, "SELECT pg_advisory_lock(hashtext('unilib.migrate'));");
    try {
      assert.throws(() => run(target, { dir }), /tiến trình migrate khác/);
    } finally {
      await release();
    }
    assert.equal(run(target, { dir }).length, 3);
  });
});
