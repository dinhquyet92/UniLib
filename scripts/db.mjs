// Lược đồ CSDL nằm ở docs/database/schema/, mỗi module một tệp, nạp theo thứ tự tên; kiểm tra ở docs/database/verify/.
//   pnpm db:schema                     in cả lược đồ thành một tệp SQL
//   pnpm db:apply <tên CSDL>           nạp vào CSDL trống đã có
//   pnpm db:verify [40] [55-thong-bao] kiểm tra trên một CSDL tạm rồi xoá; ghi số hay tên tệp thì chỉ chạy tệp đó
//   pnpm db:verify --db <tên CSDL>     kiểm tra trên CSDL đã nạp lược đồ, không để lại gì
// Kết nối quản trị lấy từ PGHOST, PGPORT, PGUSER, PGPASSWORD như psql.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../docs/database/', import.meta.url));

/** Các tệp của một thư mục, đúng thứ tự nạp. */
export function files(kind, root = ROOT) {
  const names = readdirSync(join(root, kind)).filter((name) => name.endsWith('.sql')).sort();
  const odd = names.filter((name) => !/^\d\d-[a-z0-9]+(-[a-z0-9]+)*\.sql$/.test(name));
  if (odd.length) throw new Error(`Tên tệp trong ${kind}/ phải có dạng 55-thong-bao.sql: ${odd.join(', ')}`);
  const twice = names.filter((name, i) => name.slice(0, 2) === names[i - 1]?.slice(0, 2));
  if (twice.length) throw new Error(`Số đã có tệp khác trong ${kind}/ dùng: ${twice.join(', ')}. Hãy chọn số còn trống`);
  return names.map((name) => join(root, kind, name));
}

/** Cả lược đồ trong một giao dịch, cho nơi không dùng psql (bài thử API). */
export const schemaSql = () => `BEGIN;\n${files('schema').map((file) => readFileSync(file, 'utf8')).join('\n')}\nCOMMIT;\n`;

/** Kịch bản psql chạy các tệp kiểm tra. only: số hoặc tên tệp; tệp 00 luôn chạy trước. */
export function verifyScript(only = [], root = ROOT) {
  const [base, ...rest] = files('verify', root);
  const number = (file) => file.split('/').at(-1).slice(0, 2);
  const missing = files('schema', root).filter((file) => ![base, ...rest].some((check) => number(check) === number(file)));
  if (missing.length) throw new Error(`Thiếu tệp kiểm tra cùng số trong verify/ cho: ${missing.map((file) => file.split('/').at(-1)).join(', ')}`);
  // Tệp 99 so ranh giới trên dữ liệu mà mọi tệp trước để lại, nên không chạy riêng được.
  const chosen = only.length === 0 || only.some((name) => name.startsWith('99')) ? rest : only.map((name) => {
    const found = rest.find((file) => number(file) === name || file.endsWith(`/${name.replace(/\.sql$/, '')}.sql`));
    if (!found) throw new Error(`Không có tệp kiểm tra "${name}" trong verify/`);
    return found;
  });
  const reset = [
    'RESET ROLE;', 'SET LOCAL ROLE unilib_app;', 'RESET timezone;',
    `SET LOCAL app.tenant_id = '0000000a-0000-0000-0000-000000000000';`, `SET LOCAL app.person_id = '';`, `SET LOCAL app.section_ids = '';`,
  ];
  return ['\\pset tuples_only on', '\\pset format unaligned', 'BEGIN;', load(base), ...chosen.flatMap((file) => [...reset, load(file)]), 'ROLLBACK;', ''].join('\n');
}
const load = (file) => `\\i '${file.replaceAll("'", "''")}'`;

function psql(database, script) {
  const { status, error, stderr } = spawnSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-d', database], { input: script, encoding: 'utf8' });
  if (error) throw new Error(`Không chạy được psql: ${error.message}`);
  if (status !== 0) throw new Error(stderr.split('\n').filter((line) => !/NOTICE: {2}OK /.test(line)).join('\n').trim());
  return stderr;
}
const apply = (database) => psql(database, `BEGIN;\n${files('schema').map(load).join('\n')}\nCOMMIT;\n`);

function verify(database, only) {
  const passed = psql(database, verifyScript(only)).match(/NOTICE: {2}OK {3}/g)?.length ?? 0;
  if (passed === 0) throw new Error('Không có kiểm tra nào chạy');
  console.log(`Kiểm tra lược đồ: ${passed} kiểm tra đạt`);
}

function main([command, ...args]) {
  if (command === 'schema') return process.stdout.write(schemaSql());
  if (command === 'apply' && args.length === 1) return void apply(args[0]);
  if (command !== 'verify') throw new Error('Dùng: pnpm db:schema | pnpm db:apply <tên CSDL> | pnpm db:verify [--db <tên CSDL>] [số hoặc tên tệp]');
  if (args[0] === '--db') return verify(args[1], args.slice(2));
  const temporary = `unilib_kiem_${process.pid}`;
  psql('postgres', `CREATE DATABASE ${temporary};`);
  try {
    apply(temporary);
    verify(temporary, args);
  } finally {
    psql('postgres', `DROP DATABASE ${temporary} WITH (FORCE);`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
