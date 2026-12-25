import { readdir, readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';

const src = new URL('../src/', import.meta.url);
const files = (await readdir(src, { recursive: true })).filter((f) => f.endsWith('.ts'));
const sources = await Promise.all(files.map(async (f) => ({ file: f, text: await readFile(new URL(f, src), 'utf8') })));

it('Mã nghiệp vụ không chạm thẳng vào kết nối CSDL', () => {
  const offenders = sources
    .filter(({ file }) => !file.startsWith('database/') && !file.startsWith('tenancy/'))
    .filter(({ text }) => /from ['"]pg['"]|import\(['"]pg['"]\)|database\/pool/.test(text))
    .map(({ file }) => file);
  expect(sources.length).toBeGreaterThan(5);
  expect(offenders).toEqual([]);
});

// Phần công khai: public.ts, hoặc public/<chủ đề>.ts cho phần thêm sau, để nhiều nhánh không cùng sửa một tệp.
it('Module này không import phần bên trong của module khác', () => {
  const offenders = sources.flatMap(({ file, text }) => {
    const own = /^modules\/([^/]+)\//.exec(file)?.[1];
    if (!own) return [];
    return [...text.matchAll(/from ['"]\.\.\/(?:\.\.\/modules\/)?([\w-]+)\/([^'"]+)['"]/g)]
      .filter(([, other, path]) => other !== own && !/^public(\/[\w-]+)?\.js$/.test(path!))
      .map((match) => `${file}: ${match[0]}`);
  });
  expect(offenders).toEqual([]);
});
