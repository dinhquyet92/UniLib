// Diễn tập một lệnh: sao lưu nền + WAL, gây sự cố xoá dữ liệu một trường, khôi phục theo thời điểm ra cụm tạm,
// lấy lại trường bằng lay-lai-truong.mjs, đối chiếu, in thời gian từng bước, rồi dọn sạch.
//   node ops/backup/dien-tap.mjs [--so-dong 20000]
// Tự chứa: hai container postgres:18 riêng (unilib-dientap-*, cổng 5461-5469), không đụng CSDL nào khác.
// Cần Docker, psql, Node 22.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { parseArgs } from 'node:util';
import { A, B, bulk, disaster, fingerprint, load, ofTenant, run } from './du-lieu-thu.mjs';
import { formatReport, restoreTenant } from './lay-lai-truong.mjs';

const IMAGE = 'postgres:18';
const ID = `unilib-dientap-${process.pid}`;
const PASSWORD = randomBytes(12).toString('hex');
const ROWS = Number(parseArgs({ options: { 'so-dong': { type: 'string', default: '20000' } } }).values['so-dong']);
if (!Number.isInteger(ROWS) || ROWS < 1) throw new Error('--so-dong phải là số nguyên dương');

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function docker(...args) {
  const done = spawnSync('docker', args, { encoding: 'utf8' });
  if (done.error) throw done.error;
  if (done.status !== 0) throw new Error(`docker ${args.slice(0, 3).join(' ')}: ${done.stderr.trim()}`);
  return done.stdout.trim();
}

const free = (port) => new Promise((ok) => {
  const server = createServer().once('error', () => ok(false));
  server.listen(port, '127.0.0.1', () => server.close(() => ok(true)));
});
async function freePorts(n) {
  const ports = [];
  for (let port = 5461; port <= 5469 && ports.length < n; port++) if (await free(port)) ports.push(port);
  if (ports.length < n) throw new Error('Không đủ cổng trống trong 5461-5469');
  return ports;
}

const url = (port) => `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/unilib`;

const steps = [];
function step(label, action) {
  process.stdout.write(`- ${label}... `);
  const start = performance.now();
  const result = action();
  const seconds = (performance.now() - start) / 1000;
  steps.push({ label, seconds });
  console.log(`${seconds.toFixed(1)} giây`);
  return result;
}

/** Chờ tới khi check() đúng; container chết thì in nhật ký rồi dừng. */
function until(container, check, seconds = 180) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; sleep(300)) {
    if (docker('inspect', '-f', '{{.State.Running}}', container) !== 'true') break;
    try {
      if (check()) return;
    } catch {
      // chưa sẵn sàng
    }
  }
  const logs = spawnSync('docker', ['logs', '--tail', '40', container], { encoding: 'utf8' });
  throw new Error(`${container} không sẵn sàng:\n${logs.stdout}${logs.stderr}`);
}
const listening = (container) => docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres') !== '';

const equal = (a, b, what) => {
  if (a.length === 0 || a.join('\n') !== b.join('\n')) {
    throw new Error(`Đối chiếu ${what} LỆCH:\n${a.filter((l) => !b.includes(l)).join('\n')}\n--- khác ---\n${b.filter((l) => !a.includes(l)).join('\n')}`);
  }
};

const main = `${ID}-chinh`;
const restored = `${ID}-khoiphuc`;

function drill(mainPort, restorePort) {
  const live = url(mainPort);
  const copy = url(restorePort);

  step('Dựng cụm chính có lưu WAL liên tục', () => {
    docker('volume', 'create', ID);
    docker('run', '--rm', '--name', `${ID}-chuanbi`, '-v', `${ID}:/saoluu`, IMAGE, 'bash', '-c',
      'mkdir -p /saoluu/wal /saoluu/base && chown -R postgres:postgres /saoluu');
    docker('run', '-d', '--name', main, '-p', `127.0.0.1:${mainPort}:5432`, '-v', `${ID}:/saoluu`,
      '-e', `POSTGRES_PASSWORD=${PASSWORD}`, '-e', 'POSTGRES_DB=unilib', IMAGE,
      '-c', 'wal_level=replica', '-c', 'archive_mode=on', '-c', 'archive_command=test ! -f /saoluu/wal/%f && cp %p /saoluu/wal/%f');
    until(main, () => listening(main));
  });
  step(`Nạp lược đồ, 2 trường, thêm ${ROWS} bạn đọc/sách/lượt mượn mỗi trường`, () => load(live, { rows: ROWS }));
  const size = run(live, "SELECT pg_size_pretty(pg_database_size(current_database()))");
  step('Sao lưu nền (pg_basebackup)', () =>
    docker('exec', '-u', 'postgres', main, 'pg_basebackup', '-D', '/saoluu/base', '-X', 'stream', '-c', 'fast'));

  step('Ghi thêm sau bản sao lưu nền (chỉ có trong WAL)', () => {
    bulk(live, A, 200, 'sau-nen');
    bulk(live, B, 200, 'sau-nen');
  });
  const truth = ofTenant(fingerprint(live, { keepStatus: false }), A);
  const target = run(live, "SET timezone = 'UTC'; SELECT clock_timestamp()");
  sleep(1000);

  step('SỰ CỐ: xoá dữ liệu trường mau1', () => {
    disaster(live, A);
    bulk(live, B, 100, 'sau-su-co'); // trường khác vẫn làm việc, không được mất
    run(live, `UPDATE tenancy.tenant SET status = 'suspended' WHERE id = '${A}'`);
    const segment = run(live, 'SELECT pg_walfile_name(pg_switch_wal())');
    until(main, () => run(live, `SELECT coalesce(last_archived_wal >= '${segment}', false) FROM pg_stat_archiver`) === 't');
  });
  const others = ofTenant(fingerprint(live), B);
  console.log(`  thời điểm khôi phục: ${target}`);
  const incident = performance.now();

  step('Khôi phục theo thời điểm ra cụm tạm', () => {
    const settings = [
      "restore_command = 'cp /saoluu/wal/%f %p'",
      `recovery_target_time = '${target}'`,
      "recovery_target_action = 'promote'",
    ].join('\n');
    docker('run', '-d', '--name', restored, '-p', `127.0.0.1:${restorePort}:5432`, '-v', `${ID}:/saoluu:ro`,
      '-e', `CAU_HINH=${settings}`, '--entrypoint', 'bash', IMAGE, '-c',
      'set -e; mkdir -p "$PGDATA"; cp -a /saoluu/base/. "$PGDATA"/; printf "%s\\n" "$CAU_HINH" >> "$PGDATA/postgresql.auto.conf"; '
      + 'touch "$PGDATA/recovery.signal"; chown -R postgres:postgres "$PGDATA"; chmod 700 "$PGDATA"; exec docker-entrypoint.sh postgres');
    until(restored, () => listening(restored) && run(copy, 'SELECT pg_is_in_recovery()') === 'f');
  });
  step('Kiểm bản khôi phục có đúng trường mau1 trước sự cố', () =>
    equal(truth, ofTenant(fingerprint(copy, { keepStatus: false }), A), 'bản khôi phục'));

  const options = { source: copy, destination: live, slug: 'mau1' };
  step('Xem trước (dry run)', () => restoreTenant(options));
  const report = step('Lấy lại trường mau1 (một giao dịch)', () => restoreTenant({ ...options, confirm: 'mau1' }));
  step('Đối chiếu độc lập: mau1 đúng như trước sự cố, mau2 không đổi', () => {
    equal(truth, ofTenant(fingerprint(live, { keepStatus: false }), A), 'mau1');
    equal(others, ofTenant(fingerprint(live), B), 'mau2');
  });
  const rto = (performance.now() - incident) / 1000;

  console.log(`\n${formatReport(report)}\n`);
  console.log(`Kích thước CSDL: ${size}`);
  console.log('Thời gian từng bước:');
  for (const { label, seconds } of steps) console.log(`  ${seconds.toFixed(1).padStart(7)} giây  ${label}`);
  const parts = Object.entries(report.timings).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ');
  console.log(`  (trong đó công cụ: ${parts} giây)`);
  console.log(`\nRTO đo được, từ lúc bắt đầu khôi phục tới khi đối chiếu xong: ${rto.toFixed(1)} giây.`);
  console.log('Chưa tính: phát hiện sự cố, quyết định, tải bản sao lưu từ kho xa, dựng lại chỉ mục, mở lại trường.');
  console.log('DIỄN TẬP ĐẠT');
}

function cleanup() {
  for (const name of [main, restored, `${ID}-chuanbi`]) spawnSync('docker', ['rm', '-f', '-v', name]);
  spawnSync('docker', ['volume', 'rm', '-f', ID]);
  const left = docker('ps', '-a', '--filter', `name=${ID}`, '--format', '{{.Names}}')
    + docker('volume', 'ls', '--filter', `name=${ID}`, '--format', '{{.Name}}');
  console.log(left ? `CÒN SÓT, dọn tay: ${left}` : 'Đã dọn container và volume diễn tập.');
}

// Có trình nghe thì Ctrl-C không giết Node ngay: lệnh con dừng, ném lỗi, và phần dọn dẹp vẫn chạy.
process.on('SIGINT', () => {});
process.on('SIGTERM', () => {});
const ports = await freePorts(2);
try {
  drill(...ports);
} catch (error) {
  console.error(`\nDIỄN TẬP HỎNG: ${error.message}`);
  process.exitCode = 1;
} finally {
  cleanup();
}
