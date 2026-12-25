import { text } from 'node:stream/consumers';
import { ConfigError, loadConfig } from './config.js';
import { hashPassword } from './password.js';
import { startServer } from './server.js';

const [argument, ...rest] = process.argv.slice(2);

async function main(): Promise<void> {
  if (!argument || rest.length) throw new ConfigError('Cách dùng: node dist/main.js <tệp cấu hình.json> | node dist/main.js hash-password');
  if (argument === 'hash-password') {
    if (process.stdin.isTTY) process.stderr.write('Nhập mật khẩu rồi Enter, sau đó Ctrl+D:\n');
    const password = (await text(process.stdin)).replace(/\r?\n$/, '');
    if (!password || /[\r\n|]/.test(password)) throw new ConfigError('Mật khẩu phải nằm trên một dòng, không rỗng, không có "|"');
    console.log(await hashPassword(password));
    return;
  }
  const server = await startServer(loadConfig(argument));
  console.log(`SIP2 nghe ở ${server.host.includes(':') ? `[${server.host}]` : server.host}:${server.port}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void server.close().then(() => process.exit(0)));
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
