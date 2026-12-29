// Cập nhật danh sách robot của COUNTER: node apps/api/src/modules/analytics/robots/cap-nhat.mjs [tệp JSON đã tải sẵn]
// Tải COUNTER_Robots_list.json, kiểm từng mẫu biên dịch được, rồi ghi lại list.ts. Xem git diff trước khi commit.
import { readFile, writeFile } from 'node:fs/promises';

const SOURCE = 'https://raw.githubusercontent.com/atmire/COUNTER-Robots/master/COUNTER_Robots_list.json';
/** Trình duyệt thường: mẫu nào bắt trúng là danh sách hỏng, không ghi. */
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const file = process.argv[2];
let text;
if (file) text = await readFile(file, 'utf8');
else {
  const response = await fetch(SOURCE, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Không tải được danh sách: ${response.status}`);
  text = await response.text();
}
const list = JSON.parse(text);
if (!Array.isArray(list) || list.length < 100 || !list.every((row) => typeof row?.pattern === 'string' && row.pattern)) throw new Error('Danh sách sai dạng');
const patterns = [...new Set(list.map(({ pattern }) => pattern))];
for (const pattern of patterns) if (new RegExp(pattern, 'i').test(BROWSER)) throw new Error(`Mẫu bắt trúng trình duyệt thường: ${pattern}`);
const newest = list.map((row) => row.last_changed ?? '').sort().at(-1);
await writeFile(new URL('./list.ts', import.meta.url), `// Sinh bởi cap-nhat.mjs, không sửa tay. Nguồn: ${SOURCE}
// Giấy phép MIT, xem LICENSE cùng thư mục.
/** Ngày tải về, và ngày sửa mới nhất ghi trong danh sách. */
export const ROBOTS_VERSION = { fetched: '${new Date().toISOString().slice(0, 10)}', lastChanged: '${newest}' } as const;
export const ROBOT_PATTERNS: readonly string[] = [
${patterns.map((pattern) => `  ${JSON.stringify(pattern)},`).join('\n')}
];
`);
console.log(`Đã ghi ${patterns.length} mẫu, sửa mới nhất ${newest}`);
