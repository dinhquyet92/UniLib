import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { safePost } from '../../outbound/safe-post.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { signature, type WebhookKeys } from './webhook-keys.js';
import { privateHosts } from './webhooks.js';

const BATCH = 20;
const TIMEOUT_MS = 10_000;

interface Delivery {
  readonly eventId: string;
  readonly endpointId: string;
  readonly attempts: number;
  readonly url: string;
  readonly keyVersion: number;
  readonly rotating: boolean;
  readonly type: string;
  readonly subject: string;
  readonly time: Date;
  readonly data: Readonly<Record<string, unknown>>;
}
/** Lỗi gốc của Node là tiếng Anh và có thể chứa địa chỉ IP bên trong mạng của trường. */
const NETWORK: Readonly<Record<string, string>> = {
  ENOTFOUND: 'Không tìm thấy tên miền', EAI_AGAIN: 'Không phân giải được tên miền',
  ECONNREFUSED: 'Máy chủ từ chối kết nối', ECONNRESET: 'Máy chủ ngắt kết nối giữa chừng',
  EHOSTUNREACH: 'Không có đường tới máy chủ', ENETUNREACH: 'Không có đường tới máy chủ', ETIMEDOUT: 'Máy chủ không trả lời kịp',
};
function reasonOf(error: Error & { code?: unknown }): string {
  if (typeof error.code !== 'string') return error.message.slice(0, 500);
  return NETWORK[error.code] ?? (/CERT|SSL|TLS|ALTNAME/.test(error.code) ? `Chứng chỉ HTTPS không hợp lệ (${error.code})` : `Không nối được (${error.code})`);
}

type Ring = NonNullable<Awaited<ReturnType<WebhookKeys['ring']>>>;

/** Gửi các dòng chờ trong platform.webhook_delivery (docs/dac-ta/events.md, mục 4). Ít nhất một lần, không bảo đảm thứ tự. */
export class WebhookSender {
  constructor(
    private readonly db: Database,
    private readonly keys: WebhookKeys,
    private readonly tenants: TenantContext,
    private readonly allowHttp: boolean,
  ) {}

  @BackgroundJob({ name: 'Gửi webhook', everyMs: 5_000, scope: 'tenant', drain: true })
  async run(signal: AbortSignal): Promise<number> {
    const due = (await this.claim()).sort((a, b) => (a.eventId < b.eventId ? -1 : 1)); // uuidv7: gần đúng thứ tự xảy ra
    if (due.length === 0) return 0;
    const ring = await this.keys.ring();
    if (!ring) {
      await this.giveBack(due, 60);
      throw new Error('Có webhook đang chờ mà trường chưa có khoá ký webhook-key');
    }
    const hosts = await this.db.transaction(privateHosts);
    const endpoints = [...new Set(due.map(({ endpointId }) => endpointId))];
    await Promise.all(endpoints.map((id) => this.sendAll(due.filter(({ endpointId }) => endpointId === id), ring, hosts, signal)));
    return due.length;
  }

  /** Lần lượt trong một nơi nhận. Nơi nhận đang hỏng thì dừng, để không chờ hết giờ cho từng sự kiện một. */
  private async sendAll(batch: Delivery[], ring: Ring, hosts: ReadonlySet<string>, signal: AbortSignal): Promise<void> {
    for (const [i, delivery] of batch.entries()) {
      if (signal.aborted) return this.giveBack(batch.slice(i), 0);
      const { error, down } = await this.post(delivery, ring, hosts);
      await this.record(delivery, error);
      if (down) {
        await this.giveBack(batch.slice(i + 1), 60);
        return this.pause(delivery.endpointId);
      }
    }
  }

  private async post(delivery: Delivery, ring: Ring, hosts: ReadonlySet<string>): Promise<{ error: string | null; down: boolean }> {
    const { eventId, endpointId, keyVersion, rotating, type, subject, time } = delivery;
    const { personId: _, ...data } = delivery.data; // mã nội bộ, bên ngoài nhận ra người bằng personCode
    const { slug } = this.tenants.require();
    const body = JSON.stringify({
      specversion: '1.0', id: eventId, type, source: `/unilib/${slug}`, subject, time: time.toISOString(), datacontenttype: 'application/json', tenant: slug, data,
    });
    const url = new URL(delivery.url);
    const keys = rotating ? [ring(endpointId, keyVersion), ring(endpointId, keyVersion - 1)] : [ring(endpointId, keyVersion)];
    try {
      const status = await safePost(url, {
        headers: { 'content-type': 'application/cloudevents+json; charset=utf-8', 'x-unilib-signature': signature(keys, body) },
        body, allowPrivate: hosts.has(url.hostname.replace(/^\[|\]$/g, '')), allowHttp: this.allowHttp, timeoutMs: TIMEOUT_MS,
      });
      if (status >= 200 && status < 300) return { error: null, down: false };
      return { error: `Máy chủ trả về mã ${status}`, down: status >= 500 || status === 429 };
    } catch (error) {
      return { error: reasonOf(error as Error), down: true };
    }
  }

  /** Nhận một lô trong 5 phút, như Relay. Quá 24 giờ thì bỏ, chờ người quản lý bấm gửi lại. */
  private claim(): Promise<Delivery[]> {
    return this.db.transaction(async (tx) => {
      await tx.query(sql`
        UPDATE platform.webhook_delivery SET status = 'failed', finished_at = now(), last_error = coalesce(last_error, 'Quá 24 giờ chưa gửi được')
         WHERE status = 'queued' AND next_attempt_at <= now() AND expires_at < now()`);
      return tx.query<Delivery>(sql`
        UPDATE platform.webhook_delivery d SET attempts = d.attempts + 1, next_attempt_at = now() + interval '5 minutes'
          FROM (SELECT w.event_id, w.endpoint_id FROM platform.webhook_delivery w JOIN platform.webhook_endpoint e ON e.id = w.endpoint_id
                 WHERE w.status = 'queued' AND w.next_attempt_at <= now() AND e.enabled
                 ORDER BY w.next_attempt_at, w.event_id LIMIT ${BATCH} FOR UPDATE OF w SKIP LOCKED) due,
               platform.webhook_endpoint e, platform.outbox o
         WHERE (d.event_id, d.endpoint_id) = (due.event_id, due.endpoint_id) AND e.id = d.endpoint_id AND o.id = d.event_id
        RETURNING d.event_id AS "eventId", d.endpoint_id AS "endpointId", d.attempts, e.url, e.key_version AS "keyVersion",
                  coalesce(e.old_key_until > now(), false) AS rotating, o.type, o.subject, o.occurred_at AS time, o.data`);
    });
  }

  private async record({ eventId, endpointId, attempts }: Delivery, error: string | null): Promise<void> {
    await this.db.transaction((tx) =>
      error === null
        ? tx.query(sql`
            UPDATE platform.webhook_delivery SET status = 'sent', finished_at = now(), last_error = NULL
             WHERE event_id = ${eventId} AND endpoint_id = ${endpointId} AND status <> 'sent'`)
        : tx.query(sql`
            UPDATE platform.webhook_delivery
               SET last_error = ${error}, next_attempt_at = now() + least(interval '1 minute' * power(2, least(attempts, 10) - 1), interval '1 hour')
             WHERE event_id = ${eventId} AND endpoint_id = ${endpointId} AND status = 'queued' AND attempts = ${attempts}`));
  }

  /** Hoãn mọi sự kiện đang chờ của nơi nhận này, để hàng dài của nó không chiếm chỗ của nơi nhận khác. */
  private async pause(endpointId: string): Promise<void> {
    await this.db.transaction((tx) =>
      tx.query(sql`
        UPDATE platform.webhook_delivery SET next_attempt_at = now() + interval '1 minute'
         WHERE endpoint_id = ${endpointId} AND status = 'queued' AND next_attempt_at < now() + interval '1 minute'`));
  }

  /** Trả lại những dòng chưa kịp gửi, không tính là một lần thử. */
  private async giveBack(rows: readonly Delivery[], afterSeconds: number): Promise<void> {
    if (rows.length === 0) return;
    await this.db.transaction((tx) =>
      tx.query(sql`
        UPDATE platform.webhook_delivery SET attempts = attempts - 1, next_attempt_at = now() + ${afterSeconds} * interval '1 second'
         WHERE (event_id, endpoint_id) IN (
                 SELECT * FROM unnest(${rows.map(({ eventId }) => eventId)}::uuid[], ${rows.map(({ endpointId }) => endpointId)}::uuid[]))
           AND status = 'queued' AND attempts > 0`));
  }
}
