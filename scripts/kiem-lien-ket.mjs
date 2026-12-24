// Tìm liên kết tương đối hỏng trong mọi tệp Markdown của kho. Chỉ xét tệp có tồn tại không, không xét neo (#...).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const list = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '*.md'], { encoding: 'utf8' });
const broken = list.split('\0').filter((file) => file && existsSync(file)).flatMap((file) =>
  [...readFileSync(file, 'utf8').matchAll(/\]\(([^)#:]+)(?:#[^)]*)?\)/g)]
    .filter(([, target]) => !existsSync(join(dirname(file), target)))
    .map(([, target]) => `${file}: liên kết hỏng: ${target}`));
if (broken.length) {
  console.error(broken.join('\n'));
  process.exit(1);
}
console.log('Liên kết trong tài liệu: đạt');
