import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ParseArgsOptionsConfig, parseArgs } from 'node:util';
import { NestFactory } from '@nestjs/core';
import { loadFileEnv } from '@unilib/ops/env';
import { provisionTenant } from '@unilib/storage';
import { Database } from './database/database.js';
import { DirectoryError, openPlatformDirectory } from './tenancy/platform-directory.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { TenantContext } from './tenancy/tenant-context.js';
import { renderCaddyfile } from './van-hanh/proxy-config.js';
import { initSecrets } from './van-hanh/secrets.js';
import { activateTenant, addAdmin, checkTenant, closeTenant, createTenant, type Deps, type LoginConfig, setLogin, setSuspended } from './van-hanh/tenant-commands.js';
import { checkHandlePrefix, checkHost, checkSlug, UsageError } from './van-hanh/tenant-names.js';

const HELP = `unilib-admin: tạo và quản lý trường. Mọi lệnh có --thu (chỉ in việc sẽ làm) ở nơi áp dụng được.

  node dist/unilib-admin.js <lệnh> [cờ]

  init-secrets                      tạo khoá chủ trong SECRETS_DIR, KHÔNG ghi đè tệp đã có
  tenant create  --truong <mã> --ten <tên> --ten-mien <miền> [--tien-to-handle 20.500.xxxxx]
                 [--oidc-issuer <url> --oidc-web-client <id> --oidc-code-claim <tên claim>
                  [--oidc-admin-client <id> --oidc-second-factor <tên>] [--oidc-scope <chuỗi>]
                  [--tep-oidc-web <tệp>] [--tep-oidc-admin <tệp>] [--thay-bi-mat]]
                 [--admin-ma <mã> --admin-ten <họ tên>] [--chua-xac-minh] [--khong-kich-hoat] [--thu]
  tenant login-init --truong <mã> --oidc-... (như trên)   đặt đăng nhập lần đầu cho trường còn 'provisioning'
  tenant admin-add  --truong <mã> --admin-ma <mã> --admin-ten <họ tên>
  tenant activate   --truong <mã> [--bo-qua-kiem]
  tenant suspend|resume --truong <mã>
  tenant close      --truong <mã>           bắt đầu rời đi (closing); xuất dữ liệu bằng dist/export.js
  tenant list | tenant check --truong <mã>
  proxy-config                      in Caddyfile cho mọi trường đang hoạt động

Biến môi trường: PLATFORM_DATABASE_URL (tài khoản thuộc unilib_platform), DATABASE_URL (thuộc unilib_worker), SECRETS_DIR,
S3_ENDPOINT, S3_ADMIN_KEY, S3_ADMIN_SECRET (chỉ tenant create). Mỗi biến có thể đọc từ tệp qua <TÊN>_FILE.
`;

const OIDC = {
  'oidc-issuer': { type: 'string' }, 'oidc-web-client': { type: 'string' }, 'oidc-code-claim': { type: 'string' },
  'oidc-admin-client': { type: 'string' }, 'oidc-second-factor': { type: 'string', multiple: true }, 'oidc-scope': { type: 'string' },
} satisfies ParseArgsOptionsConfig;
const OPTIONS = {
  truong: { type: 'string' }, ten: { type: 'string' }, 'ten-mien': { type: 'string' }, 'tien-to-handle': { type: 'string' },
  ...OIDC, 'tep-oidc-web': { type: 'string' }, 'tep-oidc-admin': { type: 'string' }, 'thay-bi-mat': { type: 'boolean' },
  'admin-ma': { type: 'string' }, 'admin-ten': { type: 'string' },
  'chua-xac-minh': { type: 'boolean' }, 'khong-kich-hoat': { type: 'boolean' }, 'bo-qua-kiem': { type: 'boolean' }, thu: { type: 'boolean' },
} satisfies ParseArgsOptionsConfig;

type Values = Record<string, string | boolean | (string | boolean)[] | undefined>;
const str = (v: Values, name: string): string | undefined => (typeof v[name] === 'string' ? (v[name] as string) : undefined);
const flag = (v: Values, name: string): boolean => v[name] === true;
const list = (v: Values, name: string): string[] => (Array.isArray(v[name]) ? (v[name] as unknown[]).filter((x): x is string => typeof x === 'string') : []);

function loginFrom(v: Values): LoginConfig | undefined {
  const [issuer, web, claim, admin, scope] = ['oidc-issuer', 'oidc-web-client', 'oidc-code-claim', 'oidc-admin-client', 'oidc-scope'].map((n) => str(v, n));
  if (!issuer && !web && !claim) return undefined;
  if (!issuer || !web || !claim) throw new UsageError('Đăng nhập cần đủ --oidc-issuer, --oidc-web-client, --oidc-code-claim');
  const factors = list(v, 'oidc-second-factor');
  if (admin && !factors.length) throw new UsageError('Có --oidc-admin-client thì phải khai --oidc-second-factor (bước hai cho quản trị)');
  return { issuer, web_client_id: web, code_claim: claim, ...(admin ? { admin_client_id: admin, second_factors: factors } : {}), ...(scope ? { scope } : {}) };
}

const need = (name: string): string => process.env[name] || (() => { throw new UsageError(`Thiếu biến môi trường ${name}`); })();

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') return void process.stdout.write(HELP);
  loadFileEnv();
  const log = (line: string) => console.log(line);
  const secretsDir = resolve(process.env.SECRETS_DIR || '/run/secrets/unilib');

  if (command === 'init-secrets') {
    for (const { file, result } of await initSecrets(secretsDir)) log(`${file}: ${result}`);
    return;
  }

  const sub: string | undefined = command === 'tenant' ? rest[0] : undefined;
  const flags: string[] = command === 'tenant' ? rest.slice(1) : rest;
  const values: Values = parseArgs({ args: flags, options: OPTIONS, strict: true }).values;
  const platformUrl = need('PLATFORM_DATABASE_URL');
  const { directory, close } = openPlatformDirectory(platformUrl);
  try {
    if (command === 'proxy-config') {
      const sites = (await directory.list()).filter((t) => t.status === 'active');
      return void process.stdout.write(renderCaddyfile(sites));
    }
    if (command !== 'tenant') throw new UsageError(`Lệnh lạ "${command}". Chạy với --help.`);
    if (sub === 'list') {
      for (const t of await directory.list()) log(`${t.slug}\t${t.status}\t${t.name}\t${t.domains.map((d) => `${d.domain}${d.verified ? '' : '(chưa xác minh)'}`).join(' ')}`);
      return;
    }
    const slug = checkSlug(str(values, 'truong'));
    if (sub === 'suspend' || sub === 'resume' || sub === 'close') {
      const deps = { directory, log } as unknown as Deps; // các lệnh này chỉ chạm danh bạ
      if (sub === 'close') return await closeTenant(deps, slug);
      return await setSuspended(deps, slug, sub === 'suspend');
    }

    // Từ đây cần cả tài khoản worker để ghi vào trường.
    if (!process.env.DATABASE_URL) need('DATABASE_URL');
    const app = await NestFactory.createApplicationContext(TenancyModule, { logger: ['error', 'warn'], abortOnError: false });
    try {
      const deps: Deps = {
        directory, log, secretsDir, db: app.get(Database), context: app.get(TenantContext),
        provisionStorage: (s) => provisionTenant(s, {
          endpoint: need('S3_ENDPOINT'), admin: { accessKeyId: need('S3_ADMIN_KEY'), secretAccessKey: need('S3_ADMIN_SECRET') }, secretsDir,
        }),
      };
      if (sub === 'create') {
        const name = str(values, 'ten');
        if (!name) throw new UsageError('Thiếu --ten');
        const code = str(values, 'admin-ma');
        const admin = code ? { code, name: str(values, 'admin-ten') ?? code } : undefined;
        return await createTenant(deps, {
          slug, name, host: checkHost(str(values, 'ten-mien')), handlePrefix: checkHandlePrefix(str(values, 'tien-to-handle')),
          login: loginFrom(values), oidcWebSecretFile: str(values, 'tep-oidc-web'), oidcAdminSecretFile: str(values, 'tep-oidc-admin'),
          replaceSecrets: flag(values, 'thay-bi-mat'), admin, unverifiedDomains: flag(values, 'chua-xac-minh'), activate: !flag(values, 'khong-kich-hoat'), dryRun: flag(values, 'thu'),
        });
      }
      if (sub === 'login-init') {
        const login = loginFrom(values);
        if (!login) throw new UsageError('Thiếu --oidc-issuer, --oidc-web-client, --oidc-code-claim');
        return await setLogin(deps, slug, login);
      }
      if (sub === 'admin-add') {
        const [code, name] = [str(values, 'admin-ma'), str(values, 'admin-ten')];
        if (!code || !name) throw new UsageError('Thiếu --admin-ma hoặc --admin-ten');
        return await addAdmin(deps, slug, code, name);
      }
      if (sub === 'activate') return await activateTenant(deps, slug, flag(values, 'bo-qua-kiem'));
      if (sub === 'check') {
        let bad = 0;
        for (const { item, ok, note } of await checkTenant(deps, slug)) { if (!ok) bad += 1; log(`${ok ? 'đạt ' : 'THIẾU'}  ${item}${note ? `: ${note}` : ''}`); }
        if (bad) process.exitCode = 1;
        return;
      }
      throw new UsageError(`Lệnh con lạ "tenant ${sub}". Chạy với --help.`);
    } finally {
      await app.close();
    }
  } finally {
    await close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    const known = error instanceof UsageError || error instanceof DirectoryError;
    console.error(known ? (error as Error).message : error);
    process.exitCode = known ? 2 : 1;
  });
}
export { main };
