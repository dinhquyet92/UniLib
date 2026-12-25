import { ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import type { DomainEvent } from '@unilib/contracts/event';
import { isIP } from 'node:net';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { isPublicAddress } from '../../outbound/safe-get.js';
import { audit, invalid } from '../catalog/public.js';
import { EventConsumer } from './public/consumer.js';
import type { WebhookEvent } from './public/webhooks.js';
import type { WebhookKeys } from './webhook-keys.js';

type Raw = Readonly<Record<string, unknown>>;
interface Wanted {
  readonly name: string;
  readonly url: string;
  readonly types: string[];
}
const MAX_ENDPOINTS = 20;
export const PING = 'vn.edu.unilib.webhook.ping.v1';

/** Máy chủ trong mạng của trường mà người vận hành đã khai, được phép dù có địa chỉ nội bộ. */
export async function privateHosts(tx: Tx): Promise<Set<string>> {
  const rows = await tx.query<{ host: string }>(sql`
    SELECT lower(h) AS host FROM tenancy.my_integration, jsonb_array_elements_text(
      CASE jsonb_typeof(config->'webhook_hosts') WHEN 'array' THEN config->'webhook_hosts' ELSE '[]' END) h`);
  return new Set(rows.map(({ host }) => host));
}

/** Nơi nhận webhook của trường, và xếp hàng sự kiện cho từng nơi. Gửi đi là việc của WebhookSender. */
export class Webhooks {
  private readonly events = new Map<string, WebhookEvent>();

  constructor(
    private readonly db: Database,
    private readonly keys: WebhookKeys,
    private readonly allowHttp: boolean,
  ) {}

  /** Chỉ EventsModule gọi, lúc khởi động. */
  register(event: WebhookEvent): void {
    if (this.events.has(event.type)) throw new Error(`Hai module cùng khai webhook "${event.type}"`);
    this.events.set(event.type, event);
  }

  @EventConsumer({ name: 'webhook', types: ['vn.edu.unilib.*.*.v*'] })
  async enqueue({ id, type }: DomainEvent): Promise<void> {
    if (!this.events.has(type)) return;
    await this.db.transaction((tx) =>
      tx.query(sql`
        INSERT INTO platform.webhook_delivery (event_id, endpoint_id)
        SELECT ${id}, id FROM platform.webhook_endpoint WHERE enabled AND ${type} = ANY (types) ON CONFLICT DO NOTHING`));
  }

  async list() {
    const ready = (await this.keys.ring()) !== null;
    return this.db.transaction(async (tx) => {
      const endpoints = await tx.query<{ id: string }>(sql`
        SELECT id, name, url, types, enabled, created_at AS "createdAt", CASE WHEN old_key_until > now() THEN old_key_until END AS "oldKeyUntil"
          FROM platform.webhook_endpoint ORDER BY id`);
      const counts = await tx.query<{ id: string; waiting: number; sent: number; failed: number }>(sql`
        SELECT endpoint_id AS id, count(*) FILTER (WHERE status = 'queued')::int AS waiting,
               count(*) FILTER (WHERE status = 'sent' AND finished_at > now() - interval '7 days')::int AS sent,
               count(*) FILTER (WHERE status = 'failed')::int AS failed
          FROM platform.webhook_delivery GROUP BY endpoint_id`);
      // Chỉ loại sự kiện và lỗi, không có nội dung: xem nội dung là việc của bên nhận.
      const errors = await tx.query<{ id: string; type: string; message: string; count: number }>(sql`
        SELECT * FROM (
          SELECT d.endpoint_id AS id, o.type, d.last_error AS message, count(*)::int AS count,
                 row_number() OVER (PARTITION BY d.endpoint_id ORDER BY count(*) DESC, o.type, d.last_error) AS nth
            FROM platform.webhook_delivery d JOIN platform.outbox o ON o.id = d.event_id
           WHERE d.last_error IS NOT NULL AND d.status <> 'sent' GROUP BY d.endpoint_id, o.type, d.last_error) e WHERE nth <= 5 ORDER BY nth`);
      return {
        ready,
        events: [...this.events.values()].map(({ type, label }) => ({ type, label })),
        endpoints: endpoints.map((endpoint) => {
          const { waiting = 0, sent = 0, failed = 0 } = counts.find(({ id }) => id === endpoint.id) ?? {};
          return {
            ...endpoint, waiting, sent, failed,
            errors: errors.filter(({ id }) => id === endpoint.id).map(({ type, message, count }) => ({ label: this.events.get(type)?.label ?? 'Gửi thử', message, count })),
          };
        }),
      };
    });
  }

  async create(input: Raw, by: string): Promise<{ id: string; secret: string }> {
    const ring = await this.ring();
    return this.db.transaction(async (tx) => {
      const { name, url, types } = await this.check(tx, input);
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended('platform.webhook_endpoint ' || tenancy.current_tenant(), 0))`);
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO platform.webhook_endpoint (name, url, types, created_by)
        SELECT ${name}, ${url}, ${types}::text[], ${by} WHERE (SELECT count(*) FROM platform.webhook_endpoint) < ${MAX_ENDPOINTS} RETURNING id`);
      if (!row) throw new ConflictException({ code: 'too_many', message: `Mỗi trường khai tối đa ${MAX_ENDPOINTS} nơi nhận` });
      await audit(tx, by, 'platform.webhook.created', row.id, { name, url, types });
      return { id: row.id, secret: ring(row.id, 1) };
    });
  }

  async update(id: string, input: Raw, by: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const { name, url, types } = await this.check(tx, input);
      if (typeof input.enabled !== 'boolean') throw invalid({ enabled: 'Hãy chọn bật hoặc tắt' });
      const rows = await tx.query(sql`
        UPDATE platform.webhook_endpoint SET name = ${name}, url = ${url}, types = ${types}::text[], enabled = ${input.enabled} WHERE id = ${id} RETURNING 1 AS ok`);
      if (!rows.length) throw new NotFoundException();
      await audit(tx, by, 'platform.webhook.updated', id, { name, url, types, enabled: input.enabled });
    });
  }

  async remove(id: string, by: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ name: string; url: string }>(sql`DELETE FROM platform.webhook_endpoint WHERE id = ${id} RETURNING name, url`);
      if (!row) throw new NotFoundException();
      await audit(tx, by, 'platform.webhook.deleted', id, row);
    });
  }

  /** Khoá mới dùng ngay; trong 7 ngày vẫn ký thêm bằng khoá cũ để bên nhận kịp đổi. */
  async rotate(id: string, by: string): Promise<{ secret: string }> {
    const ring = await this.ring();
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ version: number }>(sql`
        UPDATE platform.webhook_endpoint SET key_version = key_version + 1, old_key_until = now() + interval '7 days'
         WHERE id = ${id} RETURNING key_version AS version`);
      if (!row) throw new NotFoundException();
      await audit(tx, by, 'platform.webhook.key_rotated', id, { version: row.version });
      return { secret: ring(id, row.version) };
    });
  }

  /** Gửi một sự kiện thử, không có dữ liệu nào của thư viện. Đánh dấu đã giao để không consumer nào khác nhận. */
  async ping(id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const rows = await tx.query(sql`
        WITH event AS (
          INSERT INTO platform.outbox (type, subject, data, published_at)
          SELECT ${PING}, 'webhooks/' || id, '{}', now() FROM platform.webhook_endpoint WHERE id = ${id} AND enabled RETURNING id)
        SELECT id FROM event`);
      const event = rows[0] as { id: string } | undefined;
      if (!event) throw new NotFoundException();
      await tx.query(sql`INSERT INTO platform.webhook_delivery (event_id, endpoint_id) VALUES (${event.id}, ${id})`);
    });
  }

  /** Xếp hàng lại mọi sự kiện đã bỏ của một nơi nhận. */
  async replay(id: string, by: string): Promise<{ count: number }> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ found: boolean; count: number }>(sql`
        WITH again AS (
          UPDATE platform.webhook_delivery SET status = 'queued', attempts = 0, finished_at = NULL, next_attempt_at = now(), expires_at = now() + interval '24 hours'
           WHERE endpoint_id = ${id} AND status = 'failed' RETURNING 1)
        SELECT EXISTS (SELECT FROM platform.webhook_endpoint WHERE id = ${id}) AS found, (SELECT count(*) FROM again)::int AS count`);
      if (!row!.found) throw new NotFoundException();
      if (row!.count) await audit(tx, by, 'platform.webhook.replayed', id, { count: row!.count });
      return { count: row!.count };
    });
  }

  private async ring() {
    const ring = await this.keys.ring();
    if (!ring) throw new HttpException({ code: 'no_key', message: 'Người vận hành chưa đặt khoá ký webhook cho trường' }, 409);
    return ring;
  }

  private async check(tx: Tx, input: Raw): Promise<Wanted> {
    const errors: Record<string, string> = {};
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 100) errors.name = 'Hãy nhập tên, tối đa 100 ký tự';
    const types = Array.isArray(input.types) ? [...new Set(input.types)] : [];
    if (!types.length || !types.every((type): type is string => typeof type === 'string' && this.events.has(type))) errors.types = 'Hãy chọn ít nhất một loại sự kiện trong danh sách';
    const text = typeof input.url === 'string' ? input.url.trim() : '';
    const url = URL.canParse(text) ? new URL(text) : null;
    if (!url || text.length > 500 || (url.protocol !== 'https:' && !(this.allowHttp && url.protocol === 'http:'))) errors.url = 'Hãy nhập địa chỉ bắt đầu bằng https://';
    else if (url.username || url.password || url.hash) errors.url = 'Địa chỉ không được kèm tài khoản, mật khẩu hay dấu #';
    else {
      // Tên miền thì kiểm lúc gửi, vì địa chỉ IP của nó đổi được. Đây chỉ để báo sớm lỗi hay gặp.
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if ((isIP(host) ? !isPublicAddress(host) : !host.includes('.')) && !(await privateHosts(tx)).has(host)) {
        errors.url = 'Máy chủ này nằm trong mạng nội bộ. Hãy nhờ người vận hành khai cho phép trước';
      }
    }
    if (Object.keys(errors).length) throw invalid(errors);
    return { name, url: url!.href, types: types as string[] };
  }
}
