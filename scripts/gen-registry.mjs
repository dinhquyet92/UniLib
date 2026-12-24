// Sinh danh sách module (API) và tính năng (ứng dụng thủ thư, cổng web) từ thư mục, để thêm một phần mới chỉ cần thêm
// tệp, không ai phải sửa chung một danh sách (docs/quy-trinh-song-song.md). Tệp sinh ra không đưa vào git.
//   node scripts/gen-registry.mjs [api] [admin] [web]    không ghi tên thì làm cả ba
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HEAD = '// Tệp do scripts/gen-registry.mjs sinh ra. Đừng sửa tay, đừng đưa vào git.\n';

/** Mỗi đích: quét thư mục con của `from`, lấy tệp `entry`, ghi `to`. strict: thư mục nào cũng phải có tệp đó. */
const TARGETS = {
  api: {
    from: 'apps/api/src/modules', entry: 'manifest.ts', to: 'apps/api/src/modules.generated.ts', strict: true,
    render: (names) => [
      `import type { Manifest } from './manifest.js';`,
      ...names.map((name) => `import * as ${ident(name)} from './modules/${name}/manifest.js';`),
      '', `export const MANIFESTS: Readonly<Record<string, Manifest>> = {`,
      ...names.map((name) => `  '${name}': ${ident(name)},`), '};',
    ],
  },
  admin: {
    from: 'apps/admin/src/features', entry: 'feature.ts', to: 'apps/admin/src/features.generated.ts', strict: true,
    render: (names) => [
      `import type { Feature } from './lib/feature';`,
      ...names.map((name) => `import ${ident(name)} from './features/${name}/feature';`),
      '', `export const FEATURES: readonly Feature[] = [${names.map(ident).join(', ')}];`,
    ],
  },
  web: {
    from: 'apps/web/src/features', entry: 'account-section.tsx', to: 'apps/web/src/account-sections.generated.ts', strict: false,
    render: (names) => [
      `import type { AccountSection } from './lib/account-section';`,
      ...names.map((name) => `import * as ${ident(name)} from './features/${name}/account-section';`),
      '', `export const ACCOUNT_SECTIONS: readonly AccountSection[] = [${names.map(ident).join(', ')}];`,
    ],
  },
};

const ident = (name) => `_${name.replaceAll('-', '_')}`;

/** Trả về nội dung tệp sinh cho một đích. root: thư mục gốc của kho (bài thử dùng thư mục tạm). */
export function render(target, root = ROOT) {
  const { from, entry, strict, render: lines } = TARGETS[target];
  const folders = readdirSync(join(root, from), { withFileTypes: true }).filter((f) => f.isDirectory()).map((f) => f.name).sort();
  const odd = folders.filter((name) => !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name));
  if (odd.length) throw new Error(`Tên thư mục trong ${from} chỉ gồm chữ thường không dấu, số và gạch nối: ${odd.join(', ')}`);
  const ready = folders.filter((name) => existsSync(join(root, from, name, entry)));
  const missing = folders.filter((name) => !ready.includes(name));
  if (strict && missing.length) throw new Error(`Thiếu ${entry} trong ${missing.map((name) => `${from}/${name}`).join(', ')}`);
  return `${HEAD}${lines(ready).join('\n')}\n`;
}

/** Xoá mọi tệp đã sinh, để kiểm tra chạy như trên bản tải mới về. */
export function clean(root = ROOT) {
  for (const { to } of Object.values(TARGETS)) rmSync(join(root, to), { force: true });
}

/** Chỉ ghi khi nội dung đổi, để công cụ đang theo dõi tệp không phải dựng lại vô ích. */
export function generate(target, root = ROOT) {
  const file = join(root, TARGETS[target].to);
  const text = render(target, root);
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const chosen = process.argv.slice(2);
  try {
    for (const target of chosen.length ? chosen : Object.keys(TARGETS)) {
      if (!Object.hasOwn(TARGETS, target)) throw new Error(`Không có đích "${target}". Chọn: ${Object.keys(TARGETS).join(', ')}`);
      generate(target);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
