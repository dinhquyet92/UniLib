// Quét phụ thuộc và bí mật ở máy (CI GitHub có thể không chạy được). Dùng bởi `pnpm kiem-tra --day-du`.
//   node scripts/quet-bao-mat.mjs [--nghiem]     --nghiem: bước thiếu công cụ cũng tính là hỏng (kiem-tra --day-du dùng cờ này)
// Mỗi bước in "đạt", "HỎNG" hoặc "BỎ QUA" (kèm lý do); không bao giờ im lặng khi không quét được.
//  1. pnpm audit --prod: lỗ hổng đã biết trong phụ thuộc chạy thật (cần mạng tới registry).
//  2. gitleaks (ảnh Docker ghim digest): bí mật trong cây làm việc và toàn bộ lịch sử git của nhánh.
//  3. osv-scanner (nếu có sẵn trên máy): nguồn thứ hai cho pnpm-lock.yaml. Tuỳ chọn: thiếu thì BỎ QUA, không làm hỏng.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const strict = process.argv.includes('--nghiem');
const GITLEAKS = 'zricethezav/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f'; // v8.30.1
const results = [];
const run = (command, args, options = {}) => spawnSync(command, args, { encoding: 'utf8', ...options });

function record(name, state, note = '') {
  results.push({ name, state });
  console.log(`${state === 'đạt' ? '  đạt ' : state === 'HỎNG' ? '  HỎNG' : '  BỎ QUA'}: ${name}${note ? ` (${note})` : ''}`);
}

// 1. Phụ thuộc
{
  const { status, stdout, stderr, error } = run('pnpm', ['audit', '--prod']);
  if (error || (status !== 0 && /ENOTFOUND|ECONN|ETIMEDOUT|fetch failed|403|407/.test(`${stdout}${stderr}`))) record('pnpm audit --prod', 'BỎ QUA', 'không tới được registry');
  else if (status === 0) record('pnpm audit --prod', 'đạt', 'không có lỗ hổng đã biết');
  else { console.log(stdout || stderr); record('pnpm audit --prod', 'HỎNG'); }
}

// 2. Bí mật
{
  const docker = run('docker', ['info'], { stdio: 'ignore' });
  const have = docker.status === 0 && (run('docker', ['image', 'inspect', GITLEAKS], { stdio: 'ignore' }).status === 0 || run('docker', ['pull', GITLEAKS], { stdio: 'ignore' }).status === 0);
  if (!have) record('gitleaks', 'BỎ QUA', 'không có docker hoặc không kéo được ảnh');
  else {
    const mount = ['--rm', '-v', `${process.cwd()}:/repo:ro`, '-w', '/repo'];
    // Cờ đã thử với v8.30.1: `git` quét lịch sử, `dir` quét cây làm việc; --redact không in giá trị bí mật ra màn hình.
    const history = run('docker', ['run', ...mount, GITLEAKS, 'git', '--no-banner', '--redact', '--config', '/repo/.gitleaks.toml', '--exit-code', '1', '/repo']);
    const tree = run('docker', ['run', ...mount, GITLEAKS, 'dir', '--no-banner', '--redact', '--config', '/repo/.gitleaks.toml', '--exit-code', '1', '/repo']);
    for (const [name, r] of [['gitleaks (lịch sử git)', history], ['gitleaks (cây làm việc)', tree]]) {
      if (r.status === 0) record(name, 'đạt', 'không thấy bí mật');
      else { console.log(r.stdout || r.stderr); record(name, 'HỎNG'); }
    }
  }
}

// 3. osv-scanner
{
  const r = run('osv-scanner', ['scan', 'source', '--lockfile', 'pnpm-lock.yaml']);
  if (r.error) record('osv-scanner', 'BỎ QUA', 'chưa cài trên máy này (tuỳ chọn, đã có pnpm audit)');
  else if (r.status === 0) record('osv-scanner', 'đạt');
  else { console.log(r.stdout || r.stderr); record('osv-scanner', 'HỎNG'); }
}

const bad = results.filter((r) => r.state === 'HỎNG').length;
// Tuỳ chọn osv-scanner thiếu thì không tính; hai bước còn lại thiếu mà --nghiem thì hỏng.
const skipped = results.filter((r) => r.state === 'BỎ QUA' && !r.name.startsWith('osv-scanner')).length;
if (bad || (strict && skipped)) {
  console.error(bad ? `\nHỎNG: ${bad} bước quét báo vấn đề.` : '\nHỎNG: có bước quét bị bỏ qua mà đang chạy --day-du.');
  process.exit(1);
}
console.log('\nQuét bảo mật: xong');
