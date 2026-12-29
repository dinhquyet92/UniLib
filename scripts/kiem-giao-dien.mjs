// Kiểm quy tắc giao diện thống nhất (docs/dac-ta/giao-dien-thong-nhat.md, mục 8). Chạy trong `pnpm kiem-tra`.
//   node scripts/kiem-giao-dien.mjs
// Lỗi (làm hỏng bước): mã màu #rgb trong CSS của ứng dụng; loading.tsx đặt ở tuyến có redirect() hoặc notFound();
// ứng dụng thiếu error.tsx ở gốc. Chỉ cảnh báo: cỡ chữ ngoài thang (còn nhiều chỗ cũ, sửa dần khi chạm tới màn hình đó).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const APPS = ['apps/web', 'apps/admin'];
const SCALE = new Set([14, 15, 17, 20, 26]); // --t-xs đến --t-xl; --t-2xl dùng clamp

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

export function check(root = ROOT) {
  const errors = [];
  let offScale = 0;
  for (const app of APPS) {
    const src = join(root, app, 'src');
    const files = [...walk(src)];
    if (!existsSync(join(src, 'app/error.tsx'))) errors.push(`${app}/src/app/error.tsx: thiếu trang lỗi chung`);
    for (const file of files) {
      const name = relative(root, file);
      if (file.endsWith('.css')) {
        const text = readFileSync(file, 'utf8');
        for (const [index, line] of text.split('\n').entries()) {
          if (/#[0-9a-fA-F]{3,8}\b/.test(line)) errors.push(`${name}:${index + 1}: mã màu viết cứng, dùng biến của @unilib/ui (packages/ui/tokens.css)`);
          for (const [, size] of line.matchAll(/font-size:\s*(\d+)px/g)) if (!SCALE.has(Number(size))) offScale++;
        }
      }
      if (file.endsWith('/loading.tsx')) {
        const dir = join(file, '..');
        for (const other of files.filter((f) => f.startsWith(`${dir}/`) && /\.tsx?$/.test(f))) {
          if (/\b(redirect|notFound|permanentRedirect)\s*\(/.test(readFileSync(other, 'utf8'))) {
            errors.push(`${name}: loading.tsx làm Next gửi mã 200 trước khi chạy trang, mà ${relative(root, other)} gọi redirect() hoặc notFound(). Bỏ loading.tsx, hoặc dùng <Suspense> trong nội dung`);
          }
        }
      }
    }
  }
  return { errors, offScale };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { errors, offScale } = check();
  if (offScale) console.log(`Cảnh báo: ${offScale} chỗ font-size ngoài thang (14, 15, 17, 20, 26). Sửa khi chạm tới màn hình đó.`);
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
  console.log('Giao diện: đạt');
}
