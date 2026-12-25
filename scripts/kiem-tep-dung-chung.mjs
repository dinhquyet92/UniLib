// Báo nhánh đang sửa tệp dùng chung, nơi hai nhánh làm cùng lúc dễ conflict (docs/quy-trinh-song-song.md).
// Chỉ nhắc, không chặn: có lý do thì cứ sửa và ghi vào mục "Tệp dùng chung đã sửa" của pull request.
//   node scripts/kiem-tep-dung-chung.mjs [nhánh đích, mặc định origin/develop]
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REGISTER = 'khai trong thư mục của tính năng, xem mục 2 của docs/quy-trinh-song-song.md';
const COORDINATOR = 'người điều phối cập nhật khi gộp develop vào main';
const OWN_DOC = 'viết ở docs/dac-ta/<tên>.md của tính năng';
const CORE = 'phần nền, báo người điều phối trước khi sửa';
/** Danh sách tệp dùng chung duy nhất của kho. Mẫu và việc nên làm thay cho sửa nó. */
export const SHARED = [
  [/^apps\/api\/src\/(app|worker|manifest)\.ts$/, REGISTER],
  [/^apps\/api\/src\/(jobs|auth|database|tenancy)\//, CORE],
  [/^apps\/api\/src\/modules\/[^/]+\/public\.ts$/, 'module đã có thì xuất thêm ở public/<chủ đề>.ts; module mới của mình thì bỏ qua lời nhắc này'],
  [/^apps\/admin\/src\/(components\/shell\.tsx|app\/page\.tsx|lib\/feature\.ts)$/, REGISTER],
  [/^apps\/web\/src\/(app\/tai-khoan\/page\.tsx|lib\/account-section\.ts)$/, REGISTER],
  [/^apps\/admin\/test\/tron-luong\.mjs$/, 'thêm tệp ở apps/admin/test/tinh-nang/, trình chạy tự thấy'],
  [/^docs\/database\/schema\/(00|99)-/, CORE],
  [/^docs\/database\/verify\/(00|99)-/, 'phần nền; riêng danh sách hàm SECURITY DEFINER ở tệp 99 thì sửa được khi có người duyệt hàm đó'],
  [/^(README|AGENTS|CLAUDE)\.md$/, COORDINATOR],
  [/^docs\/12-tien-do\.md$/, COORDINATOR],
  [/^docs\/(02-chuc-nang|03-du-lieu)\.md$/, OWN_DOC],
  [/^(package\.json|compose\.yaml|scripts\/|\.github\/)/, CORE],
];

/** Tệp dùng chung trong danh sách này, kèm việc nên làm thay. */
export const sharedAmong = (paths) => paths.flatMap((path) => {
  const rule = SHARED.find(([pattern]) => pattern.test(path));
  return rule ? [{ path, instead: rule[1] }] : [];
});

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** Mọi tệp khác với điểm tách nhánh, kể cả phần chưa commit. */
export function changedSince(target) {
  const base = git('merge-base', target, 'HEAD').trim();
  const list = git('-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', base) + git('-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard');
  return { base, paths: [...new Set(list.split('\n').filter(Boolean))].sort() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.chdir(fileURLToPath(new URL('..', import.meta.url)));
  const target = process.argv[2] ?? 'origin/develop';
  try {
    const found = sharedAmong(changedSince(target).paths);
    if (found.length === 0) console.log(`Tệp dùng chung: không sửa tệp nào so với ${target}`);
    else console.log(`Tệp dùng chung đã sửa so với ${target}, hãy ghi vào pull request:\n${found.map(({ path, instead }) => `  ${path}\n    ${instead}`).join('\n')}`);
  } catch (error) {
    console.error(`Không so được với ${target}, hãy chạy git fetch trước: ${error.stderr || error.message}`);
    process.exit(1);
  }
}
