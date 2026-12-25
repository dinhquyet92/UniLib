// Lấy lại MỘT trường từ CSDL của bản khôi phục (nguồn) về CSDL đang chạy (đích). Cách dùng: ops/backup/README.md.
//
// Công cụ phá huỷ: xoá mọi dòng của trường ở đích rồi nạp lại từ nguồn. Mặc định chỉ xem trước.
//   * Một giao dịch duy nhất ở đích; lỗi ở bất kỳ bước nào thì không có gì thay đổi.
//   * Bảng được tự phát hiện từ catalog (mọi bảng có tenant_id, phân vùng đi qua bảng cha), cộng tenancy.tenant.
//   * session_replication_role = replica tắt trigger và khoá ngoại (cần superuser), nên công cụ tự kiểm lại:
//     số dòng và checksum từng bảng bằng đúng nguồn, mọi khoá ngoại của trường còn nguyên.
// Chỉ cần Node và psql.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export class RestoreError extends Error {}

/** Bộ đếm chỉ được tăng: quay về số cũ thì cấp lại handle đã phát ra ngoài. */
const COUNTERS = [{ table: 'catalog.handle_counter', column: 'last_value' }];
const TENANT = 'tenancy.tenant';
/** Hàng chờ gửi ra ngoài: dòng còn chờ lúc sao lưu thì nạp lại là gửi (lại), dù có thể đã gửi rồi. */
const OUTGOING = [
  { table: 'platform.outbox', pending: 'published_at IS NULL AND failed_at IS NULL', what: 'sự kiện chưa phát' },
  { table: 'platform.webhook_delivery', pending: "status = 'queued'", what: 'webhook chờ gửi' },
  { table: 'notification.message', pending: "status IN ('queued','sending')", what: 'thư chờ gửi' },
];

const HELP = `Lấy lại một trường từ CSDL bản khôi phục về CSDL đang chạy.

  node ops/backup/lay-lai-truong.mjs --nguon <kết nối> --dich <kết nối> --truong <mã trường>
      [--xac-nhan <mã trường>] [--xuat-dong-so <thư mục mới>] [--lock-timeout 10s]

Không có --xac-nhan thì chỉ xem trước, không ghi gì. --nguon, --dich nhận URL hoặc chuỗi conninfo của psql
(hoặc biến UNILIB_BK_NGUON, UNILIB_BK_DICH); mật khẩu nên để trong ~/.pgpass.
--xuat-dong-so: cho phép bỏ các dòng sổ chỉ-thêm ghi sau thời điểm sao lưu, sau khi xuất chúng ra thư mục này.
`;

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
/** Đường dẫn cho \copy và \g của psql. */
const path = (file) => {
  if (/['\\\n]/.test(file)) throw new RestoreError(`Đường dẫn không được có dấu nháy, gạch chéo ngược: ${file}`);
  return `'${file}'`;
};

// Hai đầu phải cùng cách in giá trị thì checksum mới so được.
const PREAMBLE = `\\pset tuples_only on
\\pset format unaligned
\\pset footer off
SET client_min_messages = warning;
SET datestyle = 'ISO, YMD';
SET timezone = 'UTC';
SET intervalstyle = 'postgres';
SET bytea_output = 'hex';
SET extra_float_digits = 1;
SET standard_conforming_strings = on;
SET search_path = '';
SET statement_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET row_security = off;
`;

/** Chạy một kịch bản psql, trả về các dòng 'J {...}' đã phân tích. */
export function psql(connection, script) {
  const run = spawnSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-d', connection], {
    input: PREAMBLE + script,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, PGCLIENTENCODING: 'UTF8' },
  });
  // EPIPE: psql đã dừng ở câu lỗi trước khi đọc hết kịch bản; thông báo thật nằm ở stderr.
  if (run.error && run.error.code !== 'EPIPE') throw new RestoreError(`Không chạy được psql: ${run.error.message}`);
  if (run.status !== 0 || run.error) throw new RestoreError(run.stderr.trim() || `psql thoát với mã ${run.status}`);
  return run.stdout.split('\n').filter((line) => line.startsWith('J ')).map((line) => JSON.parse(line.slice(2)));
}

const emit = (json) => `SELECT 'J ' || ${json}::text`;

/** Mô tả các bảng có dữ liệu theo trường của một CSDL, đọc từ catalog. */
const CATALOG = `
WITH rel AS (
  SELECT c.oid, format('%I.%I', n.nspname, c.relname) AS name, n.nspname, c.relpersistence,
         EXISTS (SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS by_tenant
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r','p') AND NOT c.relispartition AND c.relpersistence <> 't'
     AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
), wanted AS (
  SELECT * FROM rel WHERE (by_tenant AND relpersistence = 'p') OR name = '${TENANT}'
)
${emit(`jsonb_build_object(
  'skipped', (SELECT coalesce(jsonb_agg(name ORDER BY name), '[]') FROM rel
               WHERE name <> '${TENANT}' AND (NOT by_tenant OR relpersistence <> 'p')),
  'tables', (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'name', w.name,
      'key', CASE WHEN w.name = '${TENANT}' THEN 'id' ELSE 'tenant_id' END,
      'partitioned', (SELECT relkind = 'p' FROM pg_catalog.pg_class WHERE oid = w.oid),
      'appendOnly', EXISTS (SELECT FROM pg_catalog.pg_trigger g WHERE g.tgrelid = w.oid AND g.tgfoid = to_regprocedure('platform.reject_change()')),
      'columns', (SELECT jsonb_agg(jsonb_build_object(
                    'name', quote_ident(a.attname),
                    'type', format_type(a.atttypid, a.atttypmod),
                    'sequence', pg_get_serial_sequence(w.name, a.attname)) ORDER BY a.attname COLLATE "C")
                    FROM pg_catalog.pg_attribute a
                   WHERE a.attrelid = w.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '')
    ) ORDER BY w.name), '[]') FROM wanted w),
  'foreignKeys', (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'name', f.conname, 'child', w.name, 'parent', f.confrelid::regclass::text,
      'childColumns', (SELECT jsonb_agg(quote_ident(a.attname) ORDER BY k.i) FROM unnest(f.conkey) WITH ORDINALITY k(n, i)
                         JOIN pg_catalog.pg_attribute a ON a.attrelid = f.conrelid AND a.attnum = k.n),
      'parentColumns', (SELECT jsonb_agg(quote_ident(a.attname) ORDER BY k.i) FROM unnest(f.confkey) WITH ORDINALITY k(n, i)
                         JOIN pg_catalog.pg_attribute a ON a.attrelid = f.confrelid AND a.attnum = k.n)
    ) ORDER BY w.name, f.conname), '[]')
    FROM pg_catalog.pg_constraint f JOIN wanted w ON w.oid = f.conrelid WHERE f.contype = 'f' AND f.conparentid = 0)
)`)};
`;

const columns = (table, alias) => table.columns.map((c) => (alias ? `${alias}.${c.name}` : c.name)).join(', ');
const where = (table, id, alias) => `${alias ? `${alias}.` : ''}${table.key} = ${quote(id)}`;
const rowHash = (table, alias) => `md5(ROW(${columns(table, alias)})::text)`;
const count = (table, id) => `(SELECT count(*) FROM ${table.name} WHERE ${where(table, id)})`;
/** Số dòng và hai nửa md5 cộng dồn: không phụ thuộc thứ tự, dòng trùng vẫn tính, không tốn bộ nhớ. */
const checksum = (table, id) => `(SELECT concat_ws(':', count(*),
    coalesce(sum(('x' || substr(h, 1, 16))::bit(64)::bigint), 0), coalesce(sum(('x' || substr(h, 17, 16))::bit(64)::bigint), 0))
  FROM (SELECT ${rowHash(table)} AS h FROM ${table.name} WHERE ${where(table, id)}) x)`;

/** Đọc bản khôi phục trong một ảnh chụp: số dòng, checksum, phân vùng cần có, và dữ liệu ra tệp. */
function exportSource(source, slug, work) {
  const [{ superuser, tenant, instance }] = psql(source, `${emit(`jsonb_build_object(
    'superuser', (SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user),
    'instance', concat_ws('/', pg_postmaster_start_time(), current_database()),
    'tenant', (SELECT jsonb_build_object('id', id) FROM tenancy.tenant WHERE slug = ${quote(slug)}))`)};`);
  if (!superuser) throw new RestoreError('Tài khoản ở nguồn phải là superuser (hoặc BYPASSRLS), nếu không sẽ đọc thiếu dòng');
  if (!tenant) throw new RestoreError(`Bản khôi phục không có trường mã "${slug}"`);
  const [catalog] = psql(source, CATALOG);
  const id = tenant.id;
  const script = ['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'];
  catalog.tables.forEach((table, i) => {
    table.file = join(work, `${i}.copy`);
    script.push(`${emit(`jsonb_build_object('i', ${i}, 'checksum', ${checksum(table, id)})`)};`);
    script.push(`\\copy (SELECT ${columns(table)} FROM ${table.name} WHERE ${where(table, id)}) TO ${path(table.file)}`);
    if (table.partitioned) {
      script.push(`${emit(`jsonb_build_object('i', ${i}, 'partition', format('%I.%I', n.nspname, c.relname),
          'parent', h.inhparent::regclass::text, 'bound', pg_get_expr(c.relpartbound, c.oid))`)}
        FROM (SELECT DISTINCT tableoid AS oid FROM ${table.name} WHERE ${where(table, id)}) p
        JOIN pg_catalog.pg_class c ON c.oid = p.oid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_catalog.pg_inherits h ON h.inhrelid = c.oid ORDER BY c.relname;`);
    }
  });
  script.push('COMMIT;');
  const partitions = [];
  for (const row of psql(source, script.join('\n'))) {
    const table = catalog.tables[row.i];
    if (row.checksum) {
      table.checksum = row.checksum;
      table.rows = Number(row.checksum.split(':')[0]);
    } else {
      if (row.parent !== table.name) throw new RestoreError(`Phân vùng nhiều tầng chưa hỗ trợ: ${row.partition}`);
      partitions.push(row);
    }
  }
  return { id, instance, tables: catalog.tables, partitions };
}

/** Đọc đích và ghép với nguồn. Lược đồ lệch nhau thì dừng: không đoán cách nạp. */
function matchDestination(destination, source, slug) {
  const [{ superuser, instance, tenant, slugOwner }] = psql(destination, `${emit(`jsonb_build_object(
    'superuser', (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user),
    'instance', concat_ws('/', pg_postmaster_start_time(), current_database()),
    'tenant', (SELECT jsonb_build_object('status', status, 'slug', slug) FROM tenancy.tenant WHERE id = ${quote(source.id)}),
    'slugOwner', (SELECT id FROM tenancy.tenant WHERE slug = ${quote(slug)}))`)};`);
  if (!superuser) throw new RestoreError('Tài khoản ở đích phải là superuser: cần session_replication_role');
  if (instance === source.instance) throw new RestoreError('Nguồn và đích là cùng một CSDL');
  if (slugOwner && slugOwner !== source.id) throw new RestoreError(`Ở đích, mã "${slug}" đang thuộc một trường khác (${slugOwner})`);

  const [catalog] = psql(destination, CATALOG);
  const problems = [];
  const tables = [];
  const names = [...new Set([...source.tables, ...catalog.tables].map((t) => t.name))].sort();
  for (const name of names) {
    const from = source.tables.find((t) => t.name === name);
    const to = catalog.tables.find((t) => t.name === name);
    if (!from) {
      const [{ n }] = psql(destination, `${emit(`jsonb_build_object('n', ${count(to, source.id)})`)};`);
      if (n > 0) problems.push(`Bảng ${name} chỉ có ở đích và đang có ${n} dòng của trường`);
    } else if (!to) {
      if (from.rows > 0) problems.push(`Bảng ${name} chỉ có ở nguồn và có ${from.rows} dòng của trường`);
    } else {
      const shape = (t) => t.columns.map((c) => `${c.name} ${c.type}`).join(', ');
      if (shape(from) !== shape(to)) problems.push(`Bảng ${name} khác cột:\n  nguồn: ${shape(from)}\n  đích:  ${shape(to)}`);
      tables.push({ ...to, file: from.file, checksum: from.checksum, rows: from.rows, appendOnly: to.appendOnly || from.appendOnly });
    }
  }
  if (problems.length) {
    throw new RestoreError(`Lược đồ nguồn và đích không khớp. Chạy migration còn thiếu lên cụm tạm rồi làm lại.\n${problems.join('\n')}`);
  }
  const matched = new Set(tables.map((t) => t.name));
  return {
    tables,
    skipped: catalog.skipped,
    tenant,
    foreignKeys: catalog.foreignKeys.filter((key) => matched.has(key.child)),
  };
}

// Bảng vừa nạp chưa có thống kê nên planner tưởng gần rỗng và chọn nested loop, thành bậc hai theo số dòng
// (đo được: 19 giây thay vì dưới 1 giây ở 20.000 lượt mượn). Mọi phép so trong công cụ đều nối được bằng hash.
const HASH_JOINS = 'SET LOCAL enable_nestloop = off;';

/** Phần đầu dùng chung: nạp tệp vào bảng tạm và so với đích. */
function stage(tables, id) {
  const lines = [HASH_JOINS];
  tables.forEach((table, i) => {
    const temp = `pg_temp.bk_${i}`;
    lines.push(`CREATE TEMP TABLE bk_${i} ON COMMIT DROP AS SELECT ${columns(table)} FROM ${table.name} WHERE false;`);
    lines.push(`\\copy ${temp} (${columns(table)}) FROM ${path(table.file)}`);
    const live = `SELECT ${rowHash(table)} FROM ${table.name} WHERE ${where(table, id)}`;
    const backup = `SELECT ${rowHash(table)} FROM ${temp}`;
    lines.push(`${emit(`jsonb_build_object('i', ${i}, 'live', ${count(table, id)},
      'lost', (SELECT count(*) FROM (${live} EXCEPT ALL ${backup}) x),
      'back', (SELECT count(*) FROM (${backup} EXCEPT ALL ${live}) x))`)};`);
  });
  return lines;
}

const raise = (condition, message, ...args) => `DO $bk$ BEGIN
  IF ${condition} THEN RAISE EXCEPTION ${quote(message)}${args.map((a) => `, ${a}`).join('')}; END IF;
END $bk$;`;

/** Dòng có ở đích mà bản khôi phục không có. */
const onlyLive = (table, i, id) => `${table.name} d WHERE ${where(table, id, 'd')}
  AND NOT EXISTS (SELECT FROM pg_temp.bk_${i} s WHERE ${rowHash(table, 's')} = ${rowHash(table, 'd')})`;

function applyScript({ source, target, exportDir, lockTimeout }) {
  const { id } = source;
  const { tables } = target;
  const index = (name) => tables.findIndex((t) => t.name === name);
  const lines = [
    'BEGIN;',
    `SET LOCAL lock_timeout = ${quote(lockTimeout)};`,
    // Khoá dòng trường trước tiên: mọi lệnh thêm dòng của trường này phải kiểm khoá ngoại tới đây nên sẽ chờ.
    `SELECT FROM tenancy.tenant WHERE id = ${quote(id)} FOR UPDATE;`,
    raise(`EXISTS (SELECT FROM tenancy.tenant WHERE id = ${quote(id)} AND status <> 'suspended')`,
      "Trường ở đích phải ở trạng thái 'suspended' (hoặc không còn dòng tenant)"),
    ...stage(tables, id),
  ];

  tables.forEach((table, i) => {
    if (!table.appendOnly) return;
    if (!exportDir) {
      lines.push(raise(`EXISTS (SELECT FROM ${onlyLive(table, i, id)})`,
        `Sổ chỉ-thêm ${table.name} có dòng ghi sau thời điểm sao lưu; dùng --xuat-dong-so <thư mục mới>`));
    } else {
      lines.push(`SELECT to_jsonb(d)::text FROM ${onlyLive(table, i, id)} \\g ${path(join(exportDir, `${table.name}.jsonl`))}`);
    }
  });
  if (exportDir) lines.push('\\! sync'); // tệp phải xuống đĩa trước khi xoá

  // Phân vùng mà dữ liệu cần nhưng đích không có (đã gỡ vì quá hạn, hoặc đích dựng lại).
  for (const { partition, parent, bound } of source.partitions) {
    if (!tables.some((t) => t.name === parent)) continue;
    lines.push(`SELECT to_regclass(${quote(partition)}) IS NULL AS missing \\gset`,
      '\\if :missing',
      `CREATE TABLE ${partition} (LIKE ${parent} INCLUDING ALL);`,
      `SELECT tenancy.protect(${quote(partition)}::regclass) \\g /dev/null`,
      `ALTER TABLE ${parent} ATTACH PARTITION ${partition} ${bound};`,
      `${emit(`jsonb_build_object('created', ${quote(partition)})`)};`,
      '\\endif');
  }

  const counters = COUNTERS.filter((c) => index(c.table) >= 0);
  counters.forEach((c, n) => lines.push(
    `CREATE TEMP TABLE counter_${n} ON COMMIT DROP AS SELECT * FROM ${c.table} WHERE tenant_id = ${quote(id)};`));

  lines.push('SET LOCAL session_replication_role = replica;');
  for (const table of tables) lines.push(`DELETE FROM ${table.name} WHERE ${where(table, id)};`);
  tables.forEach((table, i) => {
    // Điều kiện theo trường giữ cho tệp có lẫn gì cũng không chạm được trường khác.
    lines.push(`INSERT INTO ${table.name} (${columns(table)}) OVERRIDING SYSTEM VALUE
      SELECT ${columns(table)} FROM pg_temp.bk_${i} WHERE ${where(table, id)};`);
  });

  // Đối chiếu trong cùng giao dịch: lệch thì rollback.
  for (const table of tables) {
    lines.push(raise(`${checksum(table, id)} IS DISTINCT FROM ${quote(table.checksum)}`,
      `Đối chiếu lệch ở ${table.name}: nguồn %, đích %`, quote(table.checksum), checksum(table, id)));
  }
  for (const key of target.foreignKeys) {
    const child = tables[index(key.child)];
    const notNull = key.childColumns.map((c) => `c.${c} IS NOT NULL`).join(' AND ');
    const match = key.childColumns.map((c, i) => `p.${key.parentColumns[i]} = c.${c}`).join(' AND ');
    lines.push(raise(`EXISTS (SELECT FROM ${child.name} c WHERE ${where(child, id, 'c')} AND ${notNull}
        AND NOT EXISTS (SELECT FROM ${key.parent} p WHERE ${match}))`,
      `Khoá ngoại ${key.name} của ${child.name} trỏ tới dòng không tồn tại`));
  }

  // Sau đối chiếu: trường ở lại 'suspended' để người vận hành kiểm rồi mới mở.
  lines.push(`UPDATE tenancy.tenant SET status = 'suspended', closing_at = NULL WHERE id = ${quote(id)};`);
  counters.forEach((c, n) => {
    const table = tables[index(c.table)];
    lines.push(`INSERT INTO ${c.table} (${columns(table)}) SELECT ${columns(table)} FROM pg_temp.counter_${n}
      ON CONFLICT (tenant_id) DO UPDATE SET ${c.column} = greatest(${c.table.split('.')[1]}.${c.column}, excluded.${c.column});`);
  });
  for (const table of tables) {
    for (const { name, sequence } of table.columns.filter((c) => c.sequence)) {
      lines.push(`SELECT setval(${quote(sequence)}, m) FROM (SELECT max(${name}) AS m FROM ${table.name}) x, ${sequence} s WHERE m > s.last_value \\g /dev/null`);
    }
  }
  lines.push('COMMIT;');
  return lines.join('\n');
}

/** Cảnh báo về những thứ sẽ "sống lại" khi quay về thời điểm sao lưu. */
function warnings(source, destination, id, tables, diff) {
  const found = [];
  for (const { table, pending, what } of OUTGOING) {
    if (!tables.some((t) => t.name === table)) continue;
    const [{ n }] = psql(source, `${emit(`jsonb_build_object('n', (SELECT count(*) FROM ${table} WHERE tenant_id = ${quote(id)} AND ${pending}))`)};`);
    if (n > 0) found.push(`${n} ${what} trong bản sao lưu (${table}) sẽ được gửi khi mở trường, kể cả cái đã gửi sau thời điểm sao lưu: xem lại trước khi mở (README).`);
  }
  const back = (name) => diff.find((d) => tables[d.i].name === name)?.back ?? 0;
  if (back('iam.role_grant')) found.push('Quyền đã thu hồi hoặc sửa sau thời điểm sao lưu có thể sống lại (iam.role_grant): rà lại phân quyền.');
  if (back('tenancy.domain') || back('tenancy.integration')) found.push('Tên miền hoặc cấu hình đăng nhập quay về bản cũ (tenancy.domain, tenancy.integration).');
  const person = tables.findIndex((t) => t.name === 'iam.person');
  if (person >= 0 && tables[person].columns.some((c) => c.name === 'status')) {
    const [{ n }] = psql(destination, `BEGIN;
      ${stage([tables[person]], id).slice(0, 3).join('\n')}
      ${emit(`jsonb_build_object('n', (SELECT count(*) FROM iam.person p JOIN pg_temp.bk_0 s ON s.id = p.id
        WHERE p.tenant_id = ${quote(id)} AND p.status = 'erased' AND s.status <> 'erased'))`)};
      ROLLBACK;`);
    if (n > 0) found.push(`${n} hồ sơ đã xoá dữ liệu cá nhân (erased) sau thời điểm sao lưu sẽ sống lại: PHẢI xoá lại sau khi nạp.`);
  }
  return found;
}

/**
 * Trả về { applied, id, tables: [{name, source, live, lost, back, appendOnly}], blockers, warnings, partitions, exported }.
 * confirm phải bằng slug thì mới ghi.
 */
export function restoreTenant({ source, destination, slug, confirm, exportDir, lockTimeout = '10s', log = () => {} }) {
  if (!/^[a-z][a-z0-9]{1,20}$/.test(slug ?? '')) throw new RestoreError(`Mã trường không hợp lệ: ${slug}`);
  if (confirm !== undefined && confirm !== slug) throw new RestoreError('--xac-nhan phải bằng đúng mã trường của --truong');
  const apply = confirm === slug;
  const work = mkdtempSync(join(tmpdir(), 'unilib-bk-'));
  const mask = process.umask(0o077); // dữ liệu cá nhân
  const timings = {};
  const timed = (name, step) => {
    const start = performance.now();
    const result = step();
    timings[name] = (performance.now() - start) / 1000;
    return result;
  };
  try {
    const from = timed('xuat', () => exportSource(source, slug, work));
    const target = timed('soKhop', () => matchDestination(destination, from, slug));
    const { id } = from;
    const diff = timed('xemTruoc', () => psql(destination, ['BEGIN;', ...stage(target.tables, id), 'ROLLBACK;'].join('\n')));
    const tables = diff.map(({ i, live, lost, back }) => ({
      name: target.tables[i].name, appendOnly: target.tables[i].appendOnly, source: target.tables[i].rows, live, lost, back,
    }));
    const blockers = [];
    if (target.tenant && target.tenant.status !== 'suspended') {
      blockers.push(`Trường ở đích đang '${target.tenant.status}': phải chuyển sang 'suspended' trước`);
    }
    const appended = tables.filter((t) => t.appendOnly && t.lost > 0);
    if (appended.length && !exportDir) {
      blockers.push(`Sẽ mất dòng sổ chỉ-thêm ghi sau thời điểm sao lưu (${appended.map((t) => `${t.name}: ${t.lost}`).join(', ')}). `
        + 'Thêm --xuat-dong-so <thư mục mới> để xuất ra tệp rồi chấp nhận bỏ khỏi CSDL');
    }
    const report = {
      applied: false, id, slug, tables, blockers, partitions: [], exported: [], skipped: target.skipped,
      tenantMissing: !target.tenant,
      warnings: warnings(source, destination, id, target.tables, diff),
      timings,
    };
    if (!apply) return report;
    if (blockers.length) throw new RestoreError(`Từ chối, chưa ghi gì:\n- ${blockers.join('\n- ')}`);

    let folder;
    if (exportDir) {
      folder = resolve(exportDir);
      if (existsSync(folder)) throw new RestoreError(`Thư mục ${folder} đã có; chọn thư mục mới`);
      mkdirSync(folder, { mode: 0o700 });
    }
    log('Đang ghi trong một giao dịch...');
    const rows = timed('nap', () => psql(destination, applyScript({ source: from, target, exportDir: folder, lockTimeout })));
    report.partitions = rows.filter((r) => r.created).map((r) => r.created);
    if (folder) {
      for (const name of readdirSync(folder)) {
        const file = join(folder, name);
        if (statSync(file).size === 0) unlinkSync(file);
        else report.exported.push(file);
      }
    }
    report.applied = true;
    return report;
  } finally {
    process.umask(mask);
    rmSync(work, { recursive: true, force: true });
  }
}

export function formatReport(report) {
  const lines = [`Trường "${report.slug}" (${report.id})${report.tenantMissing ? ' — đích không còn dòng tenant' : ''}`, ''];
  const width = Math.max(...report.tables.map((t) => t.name.length), 4);
  const row = (name, ...cells) => `${name.padEnd(width)}${cells.map((c) => String(c).padStart(11)).join('')}`;
  lines.push(row('Bảng', 'nguồn', 'đích', 'sẽ bỏ', 'sẽ đưa về'));
  const shown = report.tables.filter((t) => t.source || t.live);
  for (const t of shown) lines.push(row(t.name, t.source, t.live, t.lost, t.back) + (t.appendOnly ? '  (chỉ-thêm)' : ''));
  const sum = (key) => shown.reduce((n, t) => n + t[key], 0);
  lines.push(row('TỔNG', sum('source'), sum('live'), sum('lost'), sum('back')));
  lines.push('', '"sẽ bỏ": dòng ở đích không có trong bản khôi phục (mới hoặc đã sửa sau thời điểm sao lưu).');
  if (report.skipped.length) lines.push(`Không đụng tới (không theo trường): ${report.skipped.join(', ')}`);
  for (const warning of report.warnings) lines.push(`CẢNH BÁO: ${warning}`);
  if (report.applied) {
    if (report.partitions.length) lines.push(`Đã tạo phân vùng thiếu: ${report.partitions.join(', ')}`);
    if (report.exported.length) lines.push(`Đã xuất dòng sổ bị bỏ (chứa dữ liệu cá nhân): ${report.exported.join(', ')}`);
    lines.push('', "ĐÃ NẠP, đối chiếu khớp. Trường vẫn 'suspended': kiểm tra, dựng lại chỉ mục, rồi mới mở lại (README).");
  } else {
    for (const blocker of report.blockers) lines.push(`SẼ TỪ CHỐI: ${blocker}`);
    lines.push('', `Chỉ xem trước, chưa ghi gì. Muốn ghi thì thêm --xac-nhan ${report.slug}`);
  }
  return lines.join('\n');
}

function main() {
  const { values } = parseArgs({
    options: {
      nguon: { type: 'string' }, dich: { type: 'string' }, truong: { type: 'string' }, 'xac-nhan': { type: 'string' },
      'xuat-dong-so': { type: 'string' }, 'lock-timeout': { type: 'string' }, help: { type: 'boolean' },
    },
  });
  const source = values.nguon ?? process.env.UNILIB_BK_NGUON;
  const destination = values.dich ?? process.env.UNILIB_BK_DICH;
  if (values.help) return console.log(HELP);
  if (!source || !destination || !values.truong) throw new RestoreError(`Thiếu --nguon, --dich hoặc --truong\n\n${HELP}`);
  console.log(formatReport(restoreTenant({
    source, destination, slug: values.truong, confirm: values['xac-nhan'], exportDir: values['xuat-dong-so'],
    lockTimeout: values['lock-timeout'], log: console.log,
  })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof RestoreError || error.code?.startsWith('ERR_PARSE_ARGS') ? error.message : error);
    process.exitCode = 1;
  }
}
