#!/usr/bin/env node
// Migration sau khi đóng băng lược đồ (docs/database/migrations/README.md). Chỉ cần Node, psql và pg_dump.
//   node ops/migrate/migrate.mjs status   --db <CSDL>
//   node ops/migrate/migrate.mjs run      --db <CSDL> [--phase expand|contract] [--to 0007] [--lock-timeout 5s]
//   node ops/migrate/migrate.mjs freeze                      chụp docs/database/schema thành baseline.sql
//   node ops/migrate/migrate.mjs baseline --db <CSDL>        đánh dấu CSDL vừa cài từ baseline.sql
//   node ops/migrate/migrate.mjs check                       baseline + mọi migration = docs/database/schema?
// Thêm --dir <thư mục migrations>, --schema <thư mục docs/database> khi thử. Kết nối lấy từ PGHOST, PGPORT, PGUSER,
// PGPASSWORD như psql; phải nối thẳng PostgreSQL, không qua PgBouncer (khoá advisory theo phiên). PG_DUMP đổi lệnh
// pg_dump, ví dụ "docker compose exec -T postgres pg_dump -U postgres".
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { files, schemaSql } from '../../scripts/db.mjs';
import { difference } from './compare.mjs';
import { lint } from './lint.mjs';

const DATABASE_DOCS = fileURLToPath(new URL('../../docs/database/', import.meta.url));
const BASELINE = 'baseline.sql';
const TABLE = 'tenancy.schema_migration';
const PHASES = ['expand', 'contract'];
const BUSINESS_SCHEMA = `nspname NOT IN ('tenancy','public','information_schema') AND nspname !~ '^pg_'`;

export class MigrateError extends Error {}
const fail = (message) => {
  throw new MigrateError(message);
};

const checksum = (text) => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;

function psql(database, script) {
  const { status, error, stdout, stderr } = spawnSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', database], {
    input: script,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (error) fail(`Không chạy được psql: ${error.message}`);
  if (status !== 0) fail(stderr.trim());
  return stdout.trim();
}
const rows = (database, select) => JSON.parse(psql(database, `SELECT coalesce(json_agg(q), '[]') FROM (${select}) q;`));

/** Các tệp NNNN-<tên>.sql theo số, kèm pha đọc từ dòng "-- phase: contract" ở đầu tệp. */
export function migrations(dir) {
  const names = readdirSync(dir).filter((name) => name.endsWith('.sql') && name !== BASELINE).sort();
  const odd = names.filter((name) => !/^\d{4}-[a-z0-9]+(-[a-z0-9]+)*\.sql$/.test(name));
  if (odd.length) fail(`Tên tệp migration phải có dạng 0001-them-cot.sql: ${odd.join(', ')}`);
  const twice = names.filter((name, i) => name.slice(0, 4) === names[i - 1]?.slice(0, 4));
  if (twice.length) fail(`Trùng số migration (hai nhánh cùng lấy một số?): ${twice.join(', ')}. Đổi sang số còn trống`);
  return names.map((name) => {
    const sql = readFileSync(join(dir, name), 'utf8');
    const head = /^(?:[ \t]*(?:--.*)?\r?\n)*/.exec(sql)[0];
    const phase = /^[ \t]*--[ \t]*phase:[ \t]*(\S*)/im.exec(head)?.[1] ?? 'expand';
    if (!PHASES.includes(phase)) fail(`${name}: pha "${phase}" không hợp lệ (expand hoặc contract)`);
    return { name, number: name.slice(0, 4), phase, sql, checksum: checksum(sql) };
  });
}

function lintAll(list) {
  const problems = list.flatMap((file) => lint(file.sql, file.phase).map((problem) => `${file.name}: ${problem}`));
  if (problems.length) {
    fail(`Tệp migration bị từ chối:\n${problems.join('\n')}\n(Câu cố ý: thêm dòng "-- an-toan: <lý do>" ngay trước nó.)`);
  }
}

/**
 * Runner phải là chủ bảng: quyền mặc định (ALTER DEFAULT PRIVILEGES) chỉ áp cho bảng do đúng tài khoản đó tạo. Và phải
 * đi qua được RLS: bảng FORCE ROW LEVEL SECURITY thì lệnh chép dữ liệu của chủ thường sửa 0 dòng mà không báo gì.
 */
function assertInstaller(database) {
  const [found] = rows(database, `
    SELECT pg_get_userbyid(c.relowner) AS owner, current_user AS me, r.rolsuper OR r.rolbypassrls AS bypass
      FROM pg_class c JOIN pg_roles r ON r.rolname = current_user WHERE c.oid = to_regclass('tenancy.tenant')`);
  if (!found) fail(`CSDL "${database}" chưa cài lược đồ UniLib (không có tenancy.tenant)`);
  if (found.owner !== found.me || !found.bypass) {
    fail(`Phải chạy bằng tài khoản đã cài CSDL ("${found.owner}", superuser hoặc BYPASSRLS), đang là "${found.me}"`);
  }
}

/** Đối chiếu bảng theo dõi với tệp trên đĩa. */
export function state(database, dir) {
  assertInstaller(database);
  if (psql(database, `SELECT to_regclass('${TABLE}') IS NULL;`) === 't') {
    fail(`CSDL "${database}" chưa đánh dấu baseline. Cài từ ${BASELINE} rồi chạy lệnh "baseline"`);
  }
  const applied = new Map(rows(database, `SELECT name, phase, checksum, applied_at FROM ${TABLE}`).map((r) => [r.name, r]));
  if (!applied.has(BASELINE)) fail(`Bảng ${TABLE} không có dòng baseline`);
  const list = migrations(dir);
  const problems = [];
  const baseline = join(dir, BASELINE);
  if (!existsSync(baseline)) problems.push(`Mất tệp ${BASELINE}`);
  else if (checksum(readFileSync(baseline, 'utf8')) !== applied.get(BASELINE).checksum) problems.push(`${BASELINE} đã bị sửa`);
  for (const name of applied.keys()) {
    if (name !== BASELINE && !list.some((file) => file.name === name)) problems.push(`Đã chạy ${name} nhưng không còn tệp`);
  }
  for (const file of list) {
    const done = applied.get(file.name);
    if (done && done.checksum !== file.checksum) problems.push(`${file.name} đã bị sửa sau khi chạy`);
  }
  return { list, applied, problems };
}

function plan(database, dir, phase, to) {
  const { list, applied, problems } = state(database, dir);
  if (problems.length) fail(problems.join('\n'));
  const pending = list.filter((file) => !applied.has(file.name) && (!to || file.number <= to));
  const chosen = phase === 'all' ? pending : pending.filter((file) => file.phase === phase);
  for (const file of chosen) {
    const later = list.find((other) => applied.has(other.name) && other.phase === file.phase && other.number > file.number);
    if (later) fail(`${file.name} có số nhỏ hơn tệp đã chạy ${later.name}. Đổi nó sang số lớn nhất`);
    const first = file.phase === 'contract' && phase === 'contract' && pending.find((o) => o.phase === 'expand' && o.number < file.number);
    if (first) fail(`Chưa chạy được ${file.name}: tệp mở rộng ${first.name} đứng trước còn chờ`);
  }
  return chosen;
}

/** Một phiên psql, một khoá advisory; mỗi tệp một giao dịch gồm cả việc bảo vệ, kiểm và ghi sổ. */
function script(chosen, lockTimeout) {
  const one = (file) => `
BEGIN;
SET LOCAL lock_timeout = ${literal(lockTimeout)};
-- Đọc lại dưới khoá: tiến trình khác có thể vừa chạy xong tệp này.
SELECT NOT EXISTS (SELECT FROM ${TABLE} WHERE name = ${literal(file.name)}) AS pending \\gset
\\if :pending
\\unset pending
\\echo chạy ${file.name}
CREATE TEMP TABLE migrate_schema_before ON COMMIT DROP AS SELECT nspname FROM pg_namespace;
${file.sql}
;
RESET ROLE;
RESET search_path;
SELECT tenancy.protect_all() \\g /dev/null
-- Schema mới: cấp quyền đúng như docs/database/schema/99-bao-ve.sql. Schema cũ đã có quyền mặc định.
DO $migrate$ DECLARE s name; bad text;
BEGIN
  FOR s IN SELECT nspname FROM pg_namespace WHERE ${BUSINESS_SCHEMA}
              AND nspname NOT IN (SELECT nspname FROM pg_temp.migrate_schema_before) LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO unilib_app', s);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO unilib_app', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO unilib_app', s);
  END LOOP;
  SELECT string_agg(x, ', ') INTO bad FROM (
    SELECT 'bảng chưa bảo vệ ' || table_ref AS x FROM tenancy.unprotected_table
    UNION ALL SELECT 'view thiếu security_invoker ' || view_ref FROM tenancy.unsafe_view) q;
  IF bad IS NOT NULL THEN RAISE EXCEPTION '%', bad; END IF;
END $migrate$;
INSERT INTO ${TABLE} (name, phase, checksum) VALUES (${literal(file.name)}, ${literal(file.phase)}, ${literal(file.checksum)});
\\endif
COMMIT;
RESET ALL;
`;
  return `SELECT pg_try_advisory_lock(hashtext('unilib.migrate')) AS got \\gset
\\if :got
\\else
DO $$ BEGIN RAISE EXCEPTION 'Đang có tiến trình migrate khác chạy trên CSDL này'; END $$;
\\endif
\\unset got
${chosen.map(one).join('')}`;
}

export function run(database, { dir, phase = 'expand', to, lockTimeout = '5s' }) {
  if (![...PHASES, 'all'].includes(phase)) fail(`--phase phải là expand hoặc contract`);
  if (to && !/^\d{4}$/.test(to)) fail('--to phải là số bốn chữ số');
  const chosen = plan(database, dir, phase, to);
  lintAll(chosen);
  if (!chosen.length) return [];
  psql(database, script(chosen, lockTimeout));
  // psql thoát 0 cả khi cuối kịch bản còn giao dịch dở, nên phải đọc lại sổ.
  const { applied } = state(database, dir);
  const lost = chosen.filter((file) => !applied.has(file.name));
  if (lost.length) fail(`Không ghi được vào sổ, coi như chưa chạy: ${lost.map((f) => f.name).join(', ')}`);
  return chosen.map((file) => file.name);
}

/** Lược đồ hiện tại thành một tệp SQL, đúng cách bài thử API nạp. */
function currentSchema(root) {
  if (resolve(root) === resolve(DATABASE_DOCS)) return schemaSql();
  return `BEGIN;\n${files('schema', root).map((file) => readFileSync(file, 'utf8')).join('\n')}\nCOMMIT;\n`;
}

export function freeze({ dir, schema }) {
  const target = join(dir, BASELINE);
  if (existsSync(target)) fail(`Đã đóng băng rồi: ${target}. Thay đổi mới là một tệp NNNN-<tên>.sql`);
  if (migrations(dir).length) fail('Đã có tệp migration trước khi đóng băng: gộp vào docs/database/schema rồi xoá chúng');
  const header = `-- UniLib: lược đồ đóng băng ngày ${new Date().toISOString().slice(0, 10)}. KHÔNG SỬA tệp này; thay đổi là tệp NNNN-<tên>.sql.
-- Cài mới: psql -X -v ON_ERROR_STOP=1 -d <CSDL> -f baseline.sql && node ops/migrate/migrate.mjs baseline --db <CSDL>
`;
  writeFileSync(target, header + currentSchema(schema), { flag: 'wx' });
  return target;
}

export function markBaseline(database, { dir }) {
  const file = join(dir, BASELINE);
  if (!existsSync(file)) fail(`Chưa đóng băng: không có ${file}`);
  assertInstaller(database);
  psql(database, `BEGIN;
SELECT pg_advisory_xact_lock(hashtext('unilib.migrate')) \\g /dev/null
CREATE TABLE IF NOT EXISTS ${TABLE} (
  name        text PRIMARY KEY,
  phase       text NOT NULL CHECK (phase IN ('baseline','expand','contract')),
  checksum    text NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  applied_by  name NOT NULL DEFAULT current_user
);
DO $$ BEGIN
  IF EXISTS (SELECT FROM ${TABLE}) THEN RAISE EXCEPTION 'CSDL này đã đánh dấu baseline'; END IF;
END $$;
INSERT INTO ${TABLE} (name, phase, checksum) VALUES ('${BASELINE}', 'baseline', ${literal(checksum(readFileSync(file, 'utf8')))});
COMMIT;`);
}

function dump(database) {
  const [command, ...args] = (process.env.PG_DUMP || 'pg_dump').split(/\s+/).filter(Boolean);
  const { status, error, stdout, stderr } = spawnSync(command, [...args, '--schema-only', `--exclude-table=${TABLE}`, '-d', database], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (error) fail(`Không chạy được ${command}: ${error.message}`);
  if (status !== 0) {
    fail(`${stderr.trim()}\npg_dump phải cùng bản chính với máy chủ trở lên; đặt PG_DUMP, ví dụ "docker compose exec -T postgres pg_dump -U postgres"`);
  }
  return stdout;
}

function withDatabases(names, fn) {
  const created = [];
  try {
    for (const name of names) {
      psql('postgres', `CREATE DATABASE ${name};`);
      created.push(name);
    }
    return fn(...names);
  } finally {
    for (const name of created) psql('postgres', `DROP DATABASE ${name} WITH (FORCE);`);
  }
}

export function check({ dir, schema }) {
  const list = migrations(dir);
  if (!existsSync(join(dir, BASELINE))) {
    if (list.length) fail(`Có tệp migration nhưng chưa đóng băng (không có ${BASELINE})`);
    return 'Chưa đóng băng: chưa có gì để so';
  }
  lintAll(list);
  const base = `unilib_mg_${process.pid}_${Date.now().toString(36)}`;
  return withDatabases([`${base}_s`, `${base}_m`, `${base}_e`], (wanted, ordered, expandFirst) => {
    psql(wanted, currentSchema(schema));
    const expected = dump(wanted);
    const build = (database, phases) => {
      psql(database, readFileSync(join(dir, BASELINE), 'utf8'));
      markBaseline(database, { dir });
      for (const phase of phases) run(database, { dir, phase });
      const found = difference(expected, dump(database));
      if (found) fail(`baseline + migration khác docs/database/schema (thứ tự: ${phases.join(' rồi ')}):\n${found}`);
    };
    build(ordered, ['all']);
    // Máy thật chạy hết mở rộng trước, thu gọn sau: một tệp mở rộng lỡ dựa vào tệp thu gọn đứng trước sẽ hỏng ở đây.
    if (list.some((f) => f.phase === 'contract')) build(expandFirst, ['expand', 'contract']);
    return `Khớp: ${BASELINE} + ${list.length} migration = docs/database/schema`;
  });
}

function main(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      dir: { type: 'string', default: join(DATABASE_DOCS, 'migrations') },
      schema: { type: 'string', default: DATABASE_DOCS },
      phase: { type: 'string', default: 'expand' },
      to: { type: 'string' },
      'lock-timeout': { type: 'string', default: '5s' },
    },
  });
  const [command] = positionals;
  const options = { ...values, lockTimeout: values['lock-timeout'] };
  const database = () => values.db ?? fail('Thiếu --db <tên CSDL>');

  if (command === 'freeze') return console.log(`Đã đóng băng: ${freeze(options)}`);
  if (command === 'check') return console.log(check(options));
  if (command === 'baseline') {
    markBaseline(database(), options);
    return console.log('Đã đánh dấu baseline');
  }
  if (command === 'run') {
    if (!PHASES.includes(options.phase)) fail('--phase phải là expand hoặc contract');
    const done = run(database(), options);
    return console.log(done.length ? `Đã chạy:\n${done.join('\n')}` : `Không còn tệp ${options.phase} nào chờ`);
  }
  if (command === 'status') {
    const { list, applied, problems } = state(database(), options.dir);
    for (const file of list) {
      const done = applied.get(file.name);
      console.log(`${done ? `đã chạy ${done.applied_at}` : 'đang chờ'}\t${file.phase}\t${file.name}`);
    }
    console.log(`${list.filter((f) => applied.has(f.name)).length}/${list.length} tệp đã chạy sau ${BASELINE}`);
    if (problems.length) fail(problems.join('\n'));
    return undefined;
  }
  return fail('Dùng: migrate.mjs status|run|baseline --db <CSDL> | freeze | check');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof MigrateError ? error.message : error.stack);
    process.exit(1);
  }
}
