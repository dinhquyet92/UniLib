// Mọi kiểm tra trước khi đẩy, thay cho CI khi GitHub Actions không chạy được. Hỏng ở bước nào thì dừng ở bước đó.
//   pnpm kiem-tra            chạy đủ, bắt buộc trước khi mở pull request
//   pnpm kiem-tra --nhanh    trong lúc làm: kiểu, lược đồ và bài thử của phần đã đổi; không build, không thử trọn luồng
//   pnpm kiem-tra --day-du   thêm bài thử của công cụ migration và lấy lại một trường, quét phụ thuộc và bí mật (cần Docker, mạng)
//   pnpm kiem-tra --dich <nhánh>    so với nhánh khác origin/develop
// Cần Docker, psql và Chrome (hoặc CHROMIUM_PATH). Kết nối PostgreSQL mặc định là của compose.yaml.
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { clean } from './gen-registry.mjs';
import { changedSince } from './kiem-tep-dung-chung.mjs';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const { values: { nhanh, dich, 'day-du': dayDu } } = parseArgs({ options: { nhanh: { type: 'boolean', default: false }, 'day-du': { type: 'boolean', default: false }, dich: { type: 'string', default: 'origin/develop' } } });

const env = { PGHOST: '127.0.0.1', PGPORT: '5432', PGUSER: 'postgres', PGPASSWORD: 'postgres', ...process.env };
env.TEST_ADMIN_URL ??= `postgres://${encodeURIComponent(env.PGUSER)}:${encodeURIComponent(env.PGPASSWORD)}@${env.PGHOST}:${env.PGPORT}/postgres`;
const IMAGE = env.FILE_PROCESSOR_IMAGE ?? 'unilib/file-processor:dev';
// `migrate.mjs check` cần pg_dump cùng bản chính với máy chủ trở lên: với PostgreSQL của compose thì dùng luôn bản trong đó.
if (!env.PG_DUMP && ['127.0.0.1', 'localhost'].includes(env.PGHOST) && env.PGPORT === '5432') env.PG_DUMP = `docker compose exec -T postgres pg_dump -U ${env.PGUSER}`;

const done = [];
function step(name, command, ...args) {
  console.log(`\n== ${name}`);
  const start = Date.now();
  const { status, error } = spawnSync(command, args, { stdio: 'inherit', env });
  if (error || status !== 0) failed(name, error);
  pass(name, start);
}
const pass = (name, start) => done.push(`${name} (${Math.round((Date.now() - start) / 1000)} giây)`);
function failed(name, error) {
  console.error(`\nHỎNG ở bước "${name}"${error ? `: ${error.message}` : ''}. Đã đạt: ${done.join(', ') || 'chưa có'}`);
  process.exit(1);
}

/** Các bước không phụ thuộc nhau chạy cùng lúc. Chờ xong hết rồi mới báo, để không bỏ dở việc dọn dẹp của bước nào. */
async function together(steps) {
  console.log(`\n== Chạy cùng lúc: ${steps.map(([name]) => name).join(', ')}`);
  const results = await Promise.all(steps.map(([name, command, ...args]) => new Promise((resolve) => {
    const start = Date.now();
    const output = [];
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
    child.stdout.on('data', (data) => output.push(data));
    child.stderr.on('data', (data) => output.push(data));
    child.on('error', (error) => resolve({ name, output, error }));
    child.on('close', (code) => {
      console.log(`${code === 0 ? 'Đạt' : 'Hỏng'}: ${name}`);
      if (code === 0) pass(name, start);
      resolve({ name, output, ok: code === 0 });
    });
  })));
  for (const { name, output } of [...results].sort((a, b) => Number(b.ok ?? false) - Number(a.ok ?? false))) console.log(`\n-- ${name}\n${Buffer.concat(output)}`);
  const bad = results.filter(({ ok }) => !ok);
  if (bad.length) failed(bad.map(({ name }) => name).join('", "'), bad[0].error);
}

step('Tệp dùng chung', 'node', 'scripts/kiem-tep-dung-chung.mjs', dich);
step('Liên kết trong tài liệu', 'node', 'scripts/kiem-lien-ket.mjs');
step('Quy tắc giao diện', 'node', 'scripts/kiem-giao-dien.mjs');
step('Bảng biến môi trường', 'node', 'scripts/sinh-bien-moi-truong.mjs', '--kiem');
step('Dịch vụ', 'docker', 'compose', 'up', '-d', '--wait');
if (spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status !== 0) step('Ảnh bộ xử lý tệp', 'docker', 'build', '-t', IMAGE, 'apps/file-processor');
else if (changedSince(dich).paths.some((path) => path.startsWith('apps/file-processor/'))) console.log(`Nhánh có sửa apps/file-processor: nhớ dựng lại ảnh ${IMAGE}, bước này không tự dựng khi ảnh đã có`);
clean(); // tệp sinh còn sót từ lần trước che mất lỗi mà máy khác và CI sẽ gặp
step('Thư viện', 'pnpm', 'install', '--frozen-lockfile');
step('Kiểu', 'pnpm', 'typecheck');
step('Lược đồ', 'pnpm', 'db:verify');
// Lược đồ đã đóng băng: baseline.sql không sửa, mọi thay đổi ở schema/ phải có migration đưa tới đúng như vậy.
step('Bản gốc lược đồ không bị sửa', 'git', 'diff', '--exit-code', '--stat', '--diff-filter=MDR', dich, '--', 'docs/database/migrations/baseline.sql');
step('Migration khớp lược đồ', 'node', 'ops/migrate/migrate.mjs', 'check');
if (nhanh) {
  const { base, paths } = changedSince(dich);
  // vitest lần theo import, không thấy tệp SQL và gói đã build, nên đổi các phần đó thì chạy hết.
  const all = paths.some((path) => /^(packages|scripts|docs\/database|apps\/file-processor)\/|^(pnpm-lock\.yaml|compose\.yaml)$/.test(path));
  await together(['packages/auth', 'apps/media-gateway', 'apps/api'].map((place) =>
    [`Bài thử ${place}`, 'pnpm', '-C', place, 'exec', 'vitest', 'run', ...(all ? [] : ['--changed', base, '--passWithNoTests'])]));
} else {
  step('Build', 'pnpm', 'build');
  // Không gọi `pnpm test` vì nó dựng lại packages/, giẫm lên bước trọn luồng đang chạy bản build đó.
  await together([['Bài thử', 'pnpm', '-r', 'test'], ['Trọn luồng', 'scripts/thu-chay.sh']]);
}
if (dayDu) {
  // Chậm hoặc cần mạng nên không nằm trong bản mặc định; chạy trước khi đưa develop lên main hoặc khi đổi công cụ vận hành.
  step('Công cụ migration', 'node', '--test', 'ops/migrate/migrate.test.mjs');
  step('Lấy lại một trường', 'node', '--test', 'ops/backup/lay-lai-truong.test.mjs');
  step('Quét phụ thuộc và bí mật', 'node', 'scripts/quet-bao-mat.mjs', '--nghiem');
}
console.log(`\nĐẠT ${nhanh ? '(bản nhanh, chưa đủ để mở pull request)' : 'mọi kiểm tra'}:\n${done.map((name) => `  ${name}`).join('\n')}`);
