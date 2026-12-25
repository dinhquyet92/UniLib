import { createHash } from 'node:crypto';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import type { Addresses } from '../../tenancy/addresses.js';
import type { Features } from '../events/public/features.js';
import { type Mailbox, type MailServers, RejectedLetter } from './mail-server.js';
import { type Data, FEATURE, type Lang, type Notifier, type Wording } from './public/notify.js';
import { render, type Sender } from './render.js';

/** Giờ yên lặng của người chưa chọn gì, giờ Việt Nam. */
export const QUIET = { from: '21:00', to: '07:00' };
const BATCH = 20;
/** Quá mức này thì trả phần còn lại về hàng chờ, để không vượt 10 phút đã nhận mà worker khác gửi lại. */
const MAX_BATCH_MS = 5 * 60_000;

/** Các thông báo cùng mẫu của một người, gửi trong một thư. */
interface Bundle {
  readonly ids: string[];
  readonly template: string;
  readonly items: Data[];
  /** null: hồ sơ không còn hoạt động, chưa có email, hoặc bạn đọc đã tắt. */
  readonly email: string | null;
  readonly lang: Lang;
}

/** Lời máy chủ thư hay chép lại địa chỉ người nhận; người quản lý thông báo không cần biết đó là ai. */
const withoutAddresses = (message: string) => message.replace(/[^\s<>]+@[^\s<>]+/g, '(địa chỉ)').slice(0, 500);

export class Mailer {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
    private readonly notifier: Notifier,
    private readonly servers: MailServers,
    private readonly addresses: Addresses,
  ) {}

  @BackgroundJob({ name: 'Gửi thư thông báo', everyMs: 10_000, scope: 'tenant', drain: true })
  async run(signal: AbortSignal): Promise<number> {
    if (!(await this.features.isOn(FEATURE))) return 0;
    await this.expire();
    if (!(await this.servers.configured())) return 0;
    const bundles = await this.claim();
    if (bundles.length === 0) return 0;

    const deadline = Date.now() + MAX_BATCH_MS;
    let done = 0;
    const rest = () => bundles.slice(done).flatMap(({ ids }) => ids);
    let mailbox: Mailbox | null = null;
    try {
      const sender = await this.sender();
      mailbox = await this.servers.open(sender.library);
      for (; done < bundles.length; done++) {
        if (signal.aborted || Date.now() > deadline) {
          await this.giveBack(rest());
          break;
        }
        await this.deliver(bundles[done]!, mailbox, sender);
      }
      return bundles.length;
    } catch (error) {
      // Lỗi của cả máy chủ (cấu hình sai, không nối được, sai mật khẩu, quá hạn mức): thư sau cũng sẽ hỏng, nên dừng cả lô.
      const reason = withoutAddresses((error as Error).message);
      await this.retryLater(rest(), reason);
      throw new Error(`Không gửi được thư: ${reason}`);
    } finally {
      mailbox?.close();
    }
  }

  @BackgroundJob({ name: 'Xoá thông báo cũ', everyMs: 3_600_000, scope: 'tenant' })
  async purge(): Promise<void> {
    await this.db.transaction((tx) => tx.query(sql`DELETE FROM notification.message WHERE created_at < now() - interval '30 days'`));
  }

  /** Tên, địa chỉ và màu của trường trên thư. */
  async sender(): Promise<Sender> {
    const [brand] = await this.db.transaction((tx) =>
      tx.query<{ library: string; color: string }>(sql`
        SELECT library_name->>'vi' AS library, primary_color AS color FROM platform.brand WHERE status = 'published'`));
    return { library: brand?.library ?? 'Thư viện', color: brand?.color ?? '#23181a', origin: (await this.addresses.of('web')) ?? '' };
  }

  private async deliver({ ids, template, items, email, lang }: Bundle, mailbox: Mailbox, sender: Sender): Promise<void> {
    const info = this.notifier.template(template);
    if (!info || !email) {
      return this.finish(ids, 'skipped', info ? 'Bạn đọc đã tắt email, chưa có địa chỉ, hoặc hồ sơ không còn hoạt động' : `Không còn mẫu thư "${template}"`);
    }
    const [own] = await this.db.transaction((tx) =>
      tx.query<Wording & Record<string, unknown>>(sql`SELECT subject, body FROM notification.template WHERE key = ${template} AND lang = ${lang}`));
    const letter = render(info, own ?? info.wording[lang], items, lang, sender);
    try {
      // Mã thư theo đúng các thông báo bên trong: gửi lại cùng nội dung thì hộp thư nhận ra bản trùng.
      await mailbox.send(email, letter, createHash('sha256').update(ids.join()).digest('hex').slice(0, 32));
    } catch (error) {
      if (!(error instanceof RejectedLetter)) throw error;
      return this.finish(ids, 'failed', withoutAddresses(error.message));
    }
    await this.finish(ids, 'sent', null);
  }

  /** Thư nhắc hạn tới muộn chỉ gây rối. */
  private async expire(): Promise<void> {
    await this.db.transaction((tx) =>
      tx.query(sql`
        UPDATE notification.message SET status = 'failed', finished_at = now(), last_error = concat_ws(': ', 'Quá 48 giờ chưa gửi được', last_error)
         WHERE status IN ('queued','sending') AND next_attempt_at <= now() AND created_at < now() - interval '48 hours'`));
  }

  /**
   * Nhận một lô trong 10 phút. Một thông báo tới giờ thì kéo theo mọi thông báo cùng mẫu đang chờ của người đó. Trong một
   * trường, mỗi lúc chỉ một worker được chọn, nếu không hai worker có thể chia đôi một thư.
   */
  private claim(): Promise<Bundle[]> {
    return this.db.transaction(async (tx) => {
      const [lock] = await tx.query<{ ok: boolean }>(sql`
        SELECT pg_try_advisory_xact_lock(hashtextextended('notification.message ' || tenancy.current_tenant(), 0)) AS ok`);
      if (!lock?.ok) return [];
      const rows = await tx.query<{ id: string; personId: string; template: string; data: Data }>(sql`
        WITH waiting AS (
          SELECT id, person_id, template, next_attempt_at FROM notification.message
           WHERE status = 'queued' OR (status = 'sending' AND next_attempt_at <= now())),
        chosen AS (
          SELECT w.person_id, w.template FROM waiting w LEFT JOIN notification.preference p ON p.person_id = w.person_id
           WHERE NOT notification.quiet_at((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::time,
                   CASE WHEN p.person_id IS NULL THEN ${QUIET.from}::time ELSE p.quiet_from END,
                   CASE WHEN p.person_id IS NULL THEN ${QUIET.to}::time ELSE p.quiet_to END)
           GROUP BY w.person_id, w.template HAVING min(w.next_attempt_at) <= now()
           ORDER BY min(w.next_attempt_at) LIMIT ${BATCH})
        UPDATE notification.message m SET status = 'sending', attempts = m.attempts + 1, next_attempt_at = now() + interval '10 minutes'
          FROM waiting w JOIN chosen c ON (c.person_id, c.template) = (w.person_id, w.template)
         WHERE m.id = w.id
        RETURNING m.id, m.person_id AS "personId", m.template, m.data`);
      if (rows.length === 0) return [];
      const people = await tx.query<{ id: string; email: string | null; lang: Lang }>(sql`
        SELECT i.id, CASE WHEN i.status = 'active' AND coalesce(p.email, true) THEN i.email END AS email, coalesce(p.lang, 'vi') AS lang
          FROM iam.person i LEFT JOIN notification.preference p ON p.person_id = i.id
         WHERE i.id = ANY (${rows.map(({ personId }) => personId)}::uuid[])`);
      const bundles = new Map<string, Bundle>();
      for (const { id, personId, template, data } of rows.sort((a, b) => (a.id < b.id ? -1 : 1))) {
        const { email, lang } = people.find((person) => person.id === personId)!;
        const key = `${personId} ${template}`;
        if (!bundles.has(key)) bundles.set(key, { ids: [], template, items: [], email, lang });
        bundles.get(key)!.ids.push(id);
        bundles.get(key)!.items.push(data);
      }
      return [...bundles.values()];
    });
  }

  private async finish(ids: string[], status: 'sent' | 'failed' | 'skipped', error: string | null): Promise<void> {
    await this.db.transaction((tx) =>
      tx.query(sql`UPDATE notification.message SET status = ${status}, finished_at = now(), last_error = ${error} WHERE id = ANY (${ids}::uuid[])`));
  }

  private async retryLater(ids: string[], error: string): Promise<void> {
    await this.db.transaction((tx) =>
      tx.query(sql`
        UPDATE notification.message SET status = 'queued', last_error = ${error},
               next_attempt_at = now() + least(interval '1 minute' * power(2, least(attempts, 10) - 1), interval '1 hour')
         WHERE id = ANY (${ids}::uuid[])`));
  }

  private async giveBack(ids: string[]): Promise<void> {
    await this.db.transaction((tx) =>
      tx.query(sql`UPDATE notification.message SET status = 'queued', attempts = attempts - 1, next_attempt_at = now() WHERE id = ANY (${ids}::uuid[])`));
  }
}
