import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Database } from '../database/database.js';
import { sql } from '../database/sql.js';
import { DirectoryError, type PlatformDirectory, type TenantRow } from '../tenancy/platform-directory.js';
import { type Tenant, TenantContext } from '../tenancy/tenant-context.js';
import { writeSecret } from './secrets.js';
import { domainsFor, UsageError } from './tenant-names.js';

export interface LoginConfig {
  readonly issuer: string;
  readonly web_client_id: string;
  readonly code_claim: string;
  readonly admin_client_id?: string;
  readonly scope?: string;
  readonly second_factors?: readonly string[];
}

export interface Deps {
  readonly directory: PlatformDirectory;
  readonly db: Database;
  readonly context: TenantContext;
  readonly secretsDir: string;
  /** Tạo bucket và ba khoá S3 của trường (packages/storage). Chạy lại được. */
  readonly provisionStorage: (slug: string) => Promise<void>;
  readonly log: (line: string) => void;
}

export interface CreateOptions {
  readonly slug: string;
  readonly name: string;
  readonly host: string;
  readonly handlePrefix: string | null;
  readonly login?: LoginConfig;
  /** Tệp chứa client secret OIDC (không nhận qua dòng lệnh). */
  readonly oidcWebSecretFile?: string;
  readonly oidcAdminSecretFile?: string;
  readonly replaceSecrets?: boolean;
  readonly admin?: { code: string; name: string };
  readonly unverifiedDomains?: boolean;
  /** Mặc định có; luôn bị bỏ qua nếu chưa có cấu hình đăng nhập hoặc chưa có quản trị trường (không còn sửa được lần đầu). */
  readonly activate?: boolean;
  readonly dryRun?: boolean;
}

const asTenant = (row: TenantRow): Tenant => ({ id: row.id, slug: row.slug });
const inTenant = <T>(deps: Deps, row: TenantRow, fn: () => Promise<T>): Promise<T> => deps.context.run(asTenant(row), fn);

/**
 * Tạo một trường. Chạy lại được: mỗi bước kiểm "đã có" rồi bỏ qua. Trường ở 'provisioning' tới bước cuối nên hỏng giữa chừng
 * không lộ ra Internet (`tenancy.resolve` chỉ trả trường 'active').
 */
export async function createTenant(deps: Deps, options: CreateOptions): Promise<void> {
  const { directory, log } = deps;
  const { slug } = options;
  if (options.dryRun) {
    const existing = await directory.find(slug);
    log(`[thử] ${existing ? `trường ${slug} đã có (${existing.status}), chạy lại các bước còn thiếu` : `sẽ tạo trường ${slug} "${options.name}"`}`);
    for (const { domain, app } of domainsFor(options.host)) log(`[thử] tên miền ${domain} (${app})`);
    log('[thử] sẽ: nhận diện mặc định, kho tệp, khoá webhook, cấu hình đăng nhập (nếu có --oidc-*), quản trị trường (nếu có --admin-ma), kích hoạt');
    return;
  }

  const { tenant: row, created } = await directory.ensure(slug, options.name, options.handlePrefix);
  log(`Danh bạ: ${created ? 'đã tạo' : 'đã có'} trường ${slug} (${row.status})`);
  if (row.status !== 'provisioning' && row.status !== 'active') throw new DirectoryError(`Trường ${slug} đang ở trạng thái ${row.status}, không tạo lại được`);

  await directory.addDomains(row.id, domainsFor(options.host), !options.unverifiedDomains);
  log(`Tên miền: ${domainsFor(options.host).map(({ domain }) => domain).join(', ')}${options.unverifiedDomains ? ' (CHƯA xác minh: chưa phục vụ cho tới khi xác minh)' : ''}`);

  await deps.provisionStorage(slug);
  log('Kho tệp: bucket và ba khoá S3 sẵn sàng');

  const webhook = await writeSecret(join(deps.secretsDir, slug, 'webhook-key'), randomBytes(24).toString('hex'));
  log(`Bí mật: webhook-key ${webhook}`);
  for (const [name, file] of [['oidc-web', options.oidcWebSecretFile], ['oidc-admin', options.oidcAdminSecretFile]] as const) {
    if (!file) continue;
    const value = (await readFile(file, 'utf8')).replace(/\r?\n$/, '');
    if (!value) throw new UsageError(`Tệp ${file} rỗng`);
    log(`Bí mật: ${name} ${await writeSecret(join(deps.secretsDir, slug, name), value, options.replaceSecrets)}`);
  }

  const state = await inTenant(deps, row, async () => {
    await deps.db.transaction(async (tx) => {
      await tx.query(sql`SELECT platform.ensure_audit_partitions()`);
      await tx.query(sql`
        INSERT INTO platform.brand (version, status, published_at, school_name, library_name, primary_color, accent_color, heading_font, corner)
        SELECT 1, 'published', now(), jsonb_build_object('vi', ${options.name}::text), '{"vi": "Thư viện UniLib"}', '#6b1426', '#e8c987', 'serif', 'square'
         WHERE NOT EXISTS (SELECT FROM platform.brand)`);
    });
    log('Nhận diện mặc định (phong cách A): có');

    let hasLogin = (await deps.db.transaction((tx) => tx.query<{ n: number }>(sql`SELECT count(*)::int AS n FROM tenancy.my_integration WHERE kind = 'oidc'`)))[0]!.n > 0;
    if (!hasLogin && options.login) {
      if (row.status !== 'provisioning') throw new DirectoryError('Trường đã mở, không đặt cấu hình đăng nhập lần đầu được nữa; quản trị trường tự sửa trên màn hình');
      await deps.db.transaction((tx) => tx.query(sql`SELECT tenancy.seed_login_config(${JSON.stringify(options.login)}::jsonb)`));
      hasLogin = true;
      log('Cấu hình đăng nhập: đã đặt');
    } else log(`Cấu hình đăng nhập: ${hasLogin ? 'đã có' : 'CHƯA có (chạy `unilib-admin tenant login-init` rồi `tenant activate`)'}`);

    if (options.admin) {
      await deps.db.transaction(async (tx) => {
        await tx.query(sql`
          INSERT INTO iam.person (external_id, full_name, source) VALUES (${options.admin!.code}, ${options.admin!.name}, 'local')
          ON CONFLICT (tenant_id, external_id) DO NOTHING`);
        await tx.query(sql`
          INSERT INTO iam.role_grant (person_id, role, library_id, granted_by)
          SELECT id, 'tenant_admin', NULL, NULL FROM iam.person WHERE external_id = ${options.admin!.code}
          ON CONFLICT DO NOTHING`);
      });
      log(`Quản trị trường: ${options.admin.code} có vai trò tenant_admin (lần đăng nhập đầu tự nối tài khoản theo mã)`);
    }
    const [admins] = await deps.db.transaction((tx) => tx.query<{ n: number }>(sql`SELECT count(*)::int AS n FROM iam.role_grant WHERE role = 'tenant_admin'`));
    return { hasLogin, hasAdmin: admins!.n > 0 };
  });

  if (row.status === 'active') return log('Trường đã hoạt động từ trước');
  const wantActivate = options.activate !== false;
  if (!wantActivate) return log('Chưa kích hoạt (--khong-kich-hoat)');
  if (!state.hasLogin || !state.hasAdmin) {
    return log(`CHƯA kích hoạt: thiếu ${[!state.hasLogin && 'cấu hình đăng nhập', !state.hasAdmin && 'quản trị trường'].filter(Boolean).join(' và ')}. Bổ sung rồi chạy \`unilib-admin tenant activate --truong ${slug}\`. (Kích hoạt xong thì không đặt cấu hình đăng nhập lần đầu được nữa.)`);
  }
  await activate(deps, row);
}

async function activate(deps: Deps, row: TenantRow): Promise<void> {
  if (!(await deps.directory.transition(row.slug, ['provisioning'], 'active'))) throw new DirectoryError(`Trường ${row.slug} không còn ở trạng thái provisioning`);
  await inTenant(deps, row, () => deps.db.transaction((tx) => tx.query(sql`
    INSERT INTO platform.audit_log (actor_kind, action, resource, detail)
    VALUES ('system', 'tenancy.tenant.created', ${`tenant/${row.slug}`}, ${JSON.stringify({ by: 'unilib-admin' })}::jsonb)`)));
  deps.log(`Đã kích hoạt ${row.slug}. DNS: trỏ ${(await deps.directory.domains(row.id)).map(({ domain }) => domain).join(', ')} về máy chủ rồi \`unilib-admin proxy-config\``);
}

/** Mở trường sau khi đã bổ sung đăng nhập và quản trị (lệnh `tenant activate`). */
export async function activateTenant(deps: Deps, slug: string, skipChecks: boolean): Promise<void> {
  const row = await deps.directory.find(slug);
  if (!row) throw new UsageError(`Không có trường "${slug}"`);
  if (row.status !== 'provisioning') throw new DirectoryError(`Trường ${slug} đang ở trạng thái ${row.status}, không phải provisioning`);
  if (!skipChecks) {
    const [state] = await inTenant(deps, row, () => deps.db.transaction((tx) => tx.query<{ login: number; admins: number }>(sql`
      SELECT (SELECT count(*)::int FROM tenancy.my_integration WHERE kind = 'oidc') AS login,
             (SELECT count(*)::int FROM iam.role_grant WHERE role = 'tenant_admin') AS admins`)));
    if (!state!.login || !state!.admins) throw new DirectoryError(`Chưa đủ để mở: ${!state!.login ? 'thiếu cấu hình đăng nhập' : 'thiếu quản trị trường'}`);
  }
  await activate(deps, row);
}

export async function setLogin(deps: Deps, slug: string, login: LoginConfig): Promise<void> {
  const row = await deps.directory.find(slug);
  if (!row) throw new UsageError(`Không có trường "${slug}"`);
  if (row.status !== 'provisioning') throw new DirectoryError('Chỉ đặt cấu hình đăng nhập lần đầu khi trường còn ở provisioning; sau đó quản trị trường tự sửa trên màn hình');
  await inTenant(deps, row, () => deps.db.transaction((tx) => tx.query(sql`SELECT tenancy.seed_login_config(${JSON.stringify(login)}::jsonb)`)));
  deps.log('Đã đặt cấu hình đăng nhập.');
}

/** Cứu hộ khi mất hết quản trị trường: thêm một tenant_admin (người có hồ sơ cùng mã thì chỉ cấp vai trò). */
export async function addAdmin(deps: Deps, slug: string, code: string, name: string): Promise<void> {
  const row = await deps.directory.find(slug);
  if (!row) throw new UsageError(`Không có trường "${slug}"`);
  await inTenant(deps, row, () => deps.db.transaction(async (tx) => {
    await tx.query(sql`INSERT INTO iam.person (external_id, full_name, source) VALUES (${code}, ${name}, 'local') ON CONFLICT (tenant_id, external_id) DO NOTHING`);
    await tx.query(sql`
      INSERT INTO iam.role_grant (person_id, role, library_id, granted_by) SELECT id, 'tenant_admin', NULL, NULL FROM iam.person WHERE external_id = ${code}
      ON CONFLICT DO NOTHING`);
    await tx.query(sql`INSERT INTO platform.audit_log (actor_kind, action, resource, detail)
      VALUES ('system', 'tenancy.admin.added', ${`person/${code}`}, ${JSON.stringify({ by: 'unilib-admin' })}::jsonb)`);
  }));
  deps.log(`Đã cấp tenant_admin cho ${code} ở ${slug}. Vai trò này không kèm quyền xem dữ liệu nghiệp vụ.`);
}

/** Tạm dừng, tiếp tục. Chỉ chạm tenancy.tenant. API nhớ tên miền 60 giây nên hiệu lực chậm tới một phút. */
export async function setSuspended(deps: Deps, slug: string, suspend: boolean): Promise<void> {
  const row = await deps.directory.find(slug);
  if (!row) throw new UsageError(`Không có trường "${slug}"`);
  if (!(await deps.directory.transition(slug, [suspend ? 'active' : 'suspended'], suspend ? 'suspended' : 'active'))) {
    throw new DirectoryError(`Trường ${slug} đang ${row.status}; ${suspend ? 'chỉ tạm dừng được trường đang active' : 'chỉ tiếp tục được trường đang suspended'}`);
  }
  deps.log(suspend ? `Đã tạm dừng ${slug}. Chờ ít nhất 5 phút cho API quên tên miền (nhớ 60 giây) và giao dịch dở xong.` : `Đã tiếp tục ${slug}; hiệu lực trong khoảng một phút.`);
}

/** Bước (a) của rời đi: đặt 'closing'. Các bước xuất dữ liệu, xoá hẳn: xem `dist/export.js` và docs/09 mục 9.6. */
export async function closeTenant(deps: Deps, slug: string): Promise<void> {
  const row = await deps.directory.find(slug);
  if (!row) throw new UsageError(`Không có trường "${slug}"`);
  if (!(await deps.directory.close(slug))) throw new DirectoryError(`Trường ${slug} đang ${row.status}; chỉ đóng được trường active hoặc suspended`);
  deps.log(`Đã đặt ${slug} sang closing (không thể mở lại bằng lệnh này). Sau 5 phút: node dist/export.js --truong ${slug} --thu-muc <thư mục mới>; sau 30 ngày mới xoá hẳn được (tenancy.purge_tenant, bằng tài khoản superuser).`);
}

export interface CheckRow { readonly item: string; readonly ok: boolean; readonly note?: string }

/** Soát một trường: danh bạ, tên miền, khoá S3, nhận diện, đăng nhập, quản trị. Chỉ đọc. */
export async function checkTenant(deps: Deps, slug: string): Promise<CheckRow[]> {
  const row = await deps.directory.find(slug);
  if (!row) throw new UsageError(`Không có trường "${slug}"`);
  const rows: CheckRow[] = [{ item: 'trạng thái', ok: row.status === 'active', note: row.status }];
  const domains = await deps.directory.domains(row.id);
  rows.push({ item: 'tên miền (web, admin, media, repo)', ok: ['web', 'admin', 'media', 'repo'].every((app) => domains.some((d) => d.app === app && d.verified)), note: domains.map((d) => `${d.domain}${d.verified ? '' : ' (chưa xác minh)'}`).join(', ') });
  for (const file of ['s3-upload', 's3-worker', 's3-media', 'webhook-key', 'oidc-web']) {
    const ok = await readFile(join(deps.secretsDir, slug, file)).then(() => true, () => false);
    rows.push({ item: `bí mật ${file}`, ok });
  }
  const [state] = await inTenant(deps, row, () => deps.db.transaction((tx) => tx.query<{ brand: number; login: number; admins: number }>(sql`
    SELECT (SELECT count(*)::int FROM platform.brand WHERE status = 'published') AS brand,
           (SELECT count(*)::int FROM tenancy.my_integration WHERE kind = 'oidc') AS login,
           (SELECT count(*)::int FROM iam.role_grant WHERE role = 'tenant_admin') AS admins`)));
  rows.push({ item: 'nhận diện đã công bố', ok: state!.brand > 0 }, { item: 'cấu hình đăng nhập', ok: state!.login > 0 }, { item: 'có tenant_admin', ok: state!.admins > 0 });
  return rows;
}
