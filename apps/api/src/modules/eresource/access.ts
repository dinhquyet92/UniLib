import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import type { Features } from '../events/public/features.js';
import type { Licences } from './licence.js';
import { type Mode, MODES, locationFor, normaliseDomain, normalisePrefix, OpenError, targetOf } from './proxy.js';

export const PROXY_FEATURE = 'eresource_proxy';
const MAX_DOMAINS = 20;
type Raw = Record<string, unknown>;

/** Cấu hình truy cập ngoài và đường mở cơ sở dữ liệu qua proxy. */
export class Access {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
    private readonly licences: Licences,
  ) {}

  async overview() {
    const enabled = await this.features.isOn(PROXY_FEATURE);
    return this.db.transaction(async (tx) => {
      const [config] = await tx.query<{ loginPrefix: string; enabled: boolean }>(sql`SELECT login_prefix AS "loginPrefix", enabled FROM eresource.proxy_config`);
      const resources = await tx.query<{ id: string; name: string; url: string | null; mode: Mode; domains: string[]; opens30: number }>(sql`
        SELECT r.id, r.name, r.url, coalesce(a.mode, 'open') AS mode,
               coalesce((SELECT array_agg(d.host ORDER BY d.host) FROM eresource.resource_domain d WHERE (d.tenant_id, d.resource_id) = (r.tenant_id, r.id)), '{}') AS domains,
               coalesce((SELECT sum(c.count)::int FROM eresource.open_count c WHERE (c.tenant_id, c.resource_id) = (r.tenant_id, r.id)
                           AND c.day > (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 30), 0) AS "opens30"
          FROM eresource.resource r LEFT JOIN eresource.resource_access a ON (a.tenant_id, a.resource_id) = (r.tenant_id, r.id)
         ORDER BY r.name`);
      return { featureOn: enabled, config: config ?? null, resources };
    });
  }

  async saveConfig(body: Raw, user: Principal) {
    await this.licences.requireOn();
    const actor = actorOf(user);
    const prefix = normalisePrefix(body.loginPrefix);
    const enabled = body.enabled === true;
    if (!prefix) throw invalid({ loginPrefix: 'Tiền tố phải bắt đầu bằng https://, không có ?, # hay user:pass@' });
    return this.db.transaction(async (tx) => {
      await tx.query(sql`
        INSERT INTO eresource.proxy_config (login_prefix, enabled, updated_by) VALUES (${prefix}, ${enabled}, ${actor})
        ON CONFLICT (tenant_id) DO UPDATE SET login_prefix = EXCLUDED.login_prefix, enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`);
      await audit(tx, actor, 'eresource.proxy.config', 'eresource:proxy', { loginPrefix: prefix, enabled });
      return { loginPrefix: prefix, enabled };
    });
  }

  async saveAccess(resourceId: string, body: Raw, user: Principal) {
    await this.licences.requireOn();
    const actor = actorOf(user);
    const errors: Record<string, string> = {};
    const mode = body.mode;
    if (typeof mode !== 'string' || !(MODES as readonly string[]).includes(mode)) errors.mode = 'Chế độ không hợp lệ';
    const domains: string[] = [];
    const given = Array.isArray(body.domains) ? body.domains : null;
    if (!given || given.length > MAX_DOMAINS) errors.domains = `Khai tối đa ${MAX_DOMAINS} tên miền`;
    else {
      for (const value of given) {
        const host = normaliseDomain(value);
        if (!host) errors.domains = `“${String(value).slice(0, 60)}” không phải tên miền hợp lệ (chỉ ghi tên miền, không có http://, đường dẫn hay cổng)`;
        else if (!domains.includes(host)) domains.push(host);
      }
    }
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query(sql`SELECT 1 FROM eresource.resource WHERE id = ${resourceId} FOR UPDATE`);
      if (!row) throw new NotFoundException();
      await tx.query(sql`
        INSERT INTO eresource.resource_access (resource_id, mode) VALUES (${resourceId}, ${mode as string})
        ON CONFLICT (tenant_id, resource_id) DO UPDATE SET mode = EXCLUDED.mode`);
      await tx.query(sql`DELETE FROM eresource.resource_domain WHERE resource_id = ${resourceId}`);
      if (domains.length) await tx.query(sql`INSERT INTO eresource.resource_domain (resource_id, host) SELECT ${resourceId}, unnest(${domains}::text[])`);
      await audit(tx, actor, 'eresource.access.update', `eresource:${resourceId}`, { mode, domains });
      return { mode, domains };
    });
  }

  /**
   * Địa chỉ để chuyển bạn đọc tới. Chỉ dùng URL lưu trong CSDL; chỉ tài khoản đang hoạt động (đã qua @Access('member')) và còn kỳ đăng ký.
   * Đếm lượt mở ẩn danh: không ghi ai mở.
   */
  async open(resourceId: string): Promise<string> {
    if (!(await this.features.isOn(PROXY_FEATURE))) throw new ConflictException({ code: 'feature_off', message: 'Truy cập ngoài khuôn viên đang tắt' });
    return this.db.transaction(async (tx) => {
      const [resource] = await tx.query<{ url: string | null; mode: Mode; domains: string[]; active: boolean; prefix: string | null; proxyOn: boolean | null }>(sql`
        SELECT r.url, coalesce(a.mode, 'open') AS mode,
               coalesce((SELECT array_agg(d.host) FROM eresource.resource_domain d WHERE (d.tenant_id, d.resource_id) = (r.tenant_id, r.id)), '{}') AS domains,
               EXISTS (SELECT FROM eresource.subscription s WHERE (s.tenant_id, s.resource_id) = (r.tenant_id, r.id)
                          AND (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date BETWEEN s.starts_on AND s.ends_on) AS active,
               (SELECT p.login_prefix FROM eresource.proxy_config p) AS prefix, (SELECT p.enabled FROM eresource.proxy_config p) AS "proxyOn"
          FROM eresource.resource r LEFT JOIN eresource.resource_access a ON (a.tenant_id, a.resource_id) = (r.tenant_id, r.id)
         WHERE r.id = ${resourceId}`);
      if (!resource) throw new NotFoundException();
      if (!resource.active) throw new ForbiddenException({ code: 'subscription_ended', message: 'Cơ sở dữ liệu này hiện không còn kỳ đăng ký' });
      try {
        if (resource.mode === 'campus') throw new OpenError('campus_only', 'Cơ sở dữ liệu này chỉ truy cập được trong khuôn viên trường');
        if (resource.mode === 'proxy' && !resource.proxyOn) throw new OpenError('proxy_off', 'Proxy của trường chưa được bật');
        const location = locationFor(resource.mode, targetOf(resource.url, resource.domains), resource.prefix);
        await tx.query(sql`
          INSERT INTO eresource.open_count (resource_id, day, count) VALUES (${resourceId}, (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 1)
          ON CONFLICT (tenant_id, resource_id, day) DO UPDATE SET count = eresource.open_count.count + 1`);
        return location;
      } catch (error) {
        if (error instanceof OpenError) throw new ConflictException({ code: error.code, message: error.message });
        throw error;
      }
    });
  }
}
