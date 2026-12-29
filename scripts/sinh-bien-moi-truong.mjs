// Sinh docs/van-hanh/bien-moi-truong.md từ mã: mọi biến môi trường mà apps/*/src và packages/*/src đọc.
//   node scripts/sinh-bien-moi-truong.mjs          ghi lại tệp
//   node scripts/sinh-bien-moi-truong.mjs --kiem   không ghi; hỏng nếu tệp trong git đã cũ hoặc có biến chưa mô tả
// Mô tả lấy từ chú thích `/** ... */` đứng ngay trên dòng đọc biến; biến nào chưa có thì khai ở
// scripts/bien-moi-truong.mo-ta.json (tên -> mô tả). Cả hai nơi đều không có thì --kiem hỏng.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'docs/van-hanh/bien-moi-truong.md');
const EXTRA = join(ROOT, 'scripts/bien-moi-truong.mo-ta.json');
// Biến của môi trường chạy, không phải của UniLib.
const SKIP = new Set(['NODE_ENV', 'HOME', 'PATH', 'TMPDIR', 'CI', 'PWD', 'TZ', 'LANG', 'NODE_OPTIONS', 'NEXT_RUNTIME', 'NEXT_PHASE', 'NODE_EXTRA_CA_CERTS', 'SECRETS_DIR_UNUSED']);
const PATTERNS = [/\bprocess\.env\.([A-Z][A-Z0-9_]+)/g, /\bprocess\.env\[['"]([A-Z][A-Z0-9_]+)['"]\]/g, /\benv\.([A-Z][A-Z0-9_]+)/g, /\bneed\(['"]([A-Z][A-Z0-9_]+)['"]\)/g];
const SERVICES = { 'apps/api': 'api, worker', 'apps/web': 'web', 'apps/admin': 'admin', 'apps/media-gateway': 'media-gateway', 'apps/sip-bridge': 'sip-bridge', 'apps/file-processor': 'file-processor', 'packages/ops': 'cổng ops (mọi dịch vụ)', 'packages/telemetry': 'mọi dịch vụ (OpenTelemetry)' };

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (['node_modules', 'dist', '.next', 'test', 'tests'].includes(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.(test|generated)\.|\.d\.ts$/.test(name)) yield path;
  }
}

function collect() {
  const vars = new Map();
  for (const base of ['apps', 'packages']) {
    for (const app of readdirSync(join(ROOT, base))) {
      const src = join(ROOT, base, app, 'src');
      if (!existsSync(src)) continue;
      for (const file of walk(src)) {
        const lines = readFileSync(file, 'utf8').split('\n');
        const rel = relative(ROOT, file);
        lines.forEach((line, i) => {
          for (const pattern of PATTERNS) {
            for (const [, name] of line.matchAll(pattern)) {
              if (SKIP.has(name)) continue;
              const entry = vars.get(name) ?? { name, where: new Set(), doc: null, fallback: null, required: false };
              entry.where.add(`${base}/${app}`);
              const above = [lines[i - 1] ?? '', line].join(' ');  // chú thích ngay dòng trên hoặc cùng dòng
              const doc = /^\s*\/\*\*\s*([^*]+?)\s*\*\/|\/\*\*\s*([^*]+?)\s*\*\/\s*$/.exec(above)?.slice(1).find(Boolean);
              if (doc && !entry.doc) entry.doc = doc.replace(/\s+/g, ' ');
              const fb = new RegExp(`${name}\\s*(?:\\|\\||\\?\\?)\\s*('[^']*'|"[^"]*"|\`[^\`]*\`|\\d+|null)`).exec(line)?.[1];
              if (fb && !entry.fallback) entry.fallback = fb.replace(/^['"`]|['"`]$/g, '');
              if (new RegExp(`need\\(['"]${name}['"]\\)|Thiếu biến môi trường`).test(line)) entry.required = true;
              vars.set(name, entry);
            }
          }
        });
      }
    }
  }
  return [...vars.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function render() {
  const extra = existsSync(EXTRA) ? JSON.parse(readFileSync(EXTRA, 'utf8')) : {};
  const rows = collect();
  const missing = rows.filter((r) => !r.doc && !extra[r.name]).map((r) => r.name);
  const stale = Object.keys(extra).filter((name) => !rows.some((r) => r.name === name));
  const lines = [
    '# Biến môi trường',
    '',
    '<!-- Tệp do scripts/sinh-bien-moi-truong.mjs sinh ra. Đừng sửa tay: sửa chú thích `/** */` ở mã hoặc scripts/bien-moi-truong.mo-ta.json rồi chạy lại. -->',
    '',
    'Mỗi biến một dòng. "Dịch vụ" là ứng dụng có đọc biến đó (api và worker cùng ảnh). Mặc định chỉ ghi khi mã có giá trị dự phòng rõ ràng ở cùng dòng; biến không có mặc định mà thiếu thì dịch vụ báo lỗi hoặc tắt tính năng liên quan. Mọi biến chứa bí mật có thể đặt qua `<TÊN>_FILE` (xem [cài đặt](cai-dat.md)). Ảnh Docker còn từ chối khởi động khi `S3_ENDPOINT`, `CLAMD_HOST`, `API_URL`, `VALKEY_URL`, `DATABASE_URL`, `OPENSEARCH_URL` trỏ về máy này, trừ khi `ALLOW_HTTP=1`.',
    '',
    '| Biến | Dịch vụ | Mặc định | Ý nghĩa |',
    '|---|---|---|---|',
  ];
  for (const r of rows) {
    const services = [...new Set([...r.where].map((w) => SERVICES[w] ?? w.replace(/^(apps|packages)\//, '')))].join('; ');
    const text = (r.doc ?? extra[r.name] ?? 'chưa mô tả').replaceAll('|', '\\|');
    lines.push(`| \`${r.name}\` | ${services} | ${r.fallback !== null ? `\`${r.fallback}\`` : r.required ? '(bắt buộc)' : '(không)'} | ${text} |`);
  }
  return { text: `${lines.join('\n')}\n`, missing, stale };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { text, missing, stale } = render();
  if (process.argv.includes('--kiem')) {
    const problems = [];
    if (missing.length) problems.push(`Biến chưa có mô tả (thêm chú thích /** */ ở mã hoặc khai ở scripts/bien-moi-truong.mo-ta.json): ${missing.join(', ')}`);
    if (stale.length) problems.push(`Mô tả của biến không còn trong mã (xoá khỏi scripts/bien-moi-truong.mo-ta.json): ${stale.join(', ')}`);
    if (!existsSync(OUT) || readFileSync(OUT, 'utf8') !== text) problems.push('docs/van-hanh/bien-moi-truong.md đã cũ: chạy `node scripts/sinh-bien-moi-truong.mjs` rồi đưa tệp vào commit');
    if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
    console.log('Bảng biến môi trường: đạt');
  } else {
    writeFileSync(OUT, text);
    console.log(`Đã ghi ${relative(ROOT, OUT)} (${text.split('\n').length - 9} biến)${missing.length ? `; chưa mô tả: ${missing.join(', ')}` : ''}`);
  }
}
