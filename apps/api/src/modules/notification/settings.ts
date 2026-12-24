import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit, invalid } from '../catalog/public.js';
import type { Features } from '../events/public/features.js';
import type { MailServers } from './mail-server.js';
import { type Mailer, QUIET } from './mailer.js';
import { FEATURE, type Lang, LANGS, type Notifier, type TemplateInfo, type Wording } from './public/notify.js';
import { COMMON_VARS, render, unknownVars } from './render.js';

type Raw = Readonly<Record<string, unknown>>;
export interface Preference {
  readonly email: boolean;
  readonly lang: Lang;
  /** null: lúc nào cũng gửi. Dạng HH:MM, được phép qua nửa đêm. */
  readonly quiet: { readonly from: string; readonly to: string } | null;
}
export interface PreferenceView extends Preference {
  /** Trường đã bật thông báo chưa. Chưa thì trang tài khoản không hiện phần này. */
  readonly enabled: boolean;
  readonly address: string | null;
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isLang = (value: unknown): value is Lang => LANGS.includes(value as Lang);

/** Mẫu thư của trường, lựa chọn của bạn đọc, tình trạng gửi thư. */
export class NotificationSettings {
  constructor(
    private readonly db: Database,
    private readonly notifier: Notifier,
    private readonly features: Features,
    private readonly servers: MailServers,
    private readonly mailer: Mailer,
  ) {}

  async preference(personId: string): Promise<PreferenceView> {
    const enabled = await this.features.isOn(FEATURE);
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ address: string | null; chosen: boolean; on: boolean; lang: Lang; from: string | null; to: string | null }>(sql`
        SELECT i.email AS address, p.person_id IS NOT NULL AS chosen, p.email AS on, p.lang,
               to_char(p.quiet_from, 'HH24:MI') AS from, to_char(p.quiet_to, 'HH24:MI') AS to
          FROM iam.person i LEFT JOIN notification.preference p ON p.person_id = i.id WHERE i.id = ${personId}`));
    const { address, chosen, on, lang, from, to } = row!;
    if (!chosen) return { enabled, address, email: true, lang: 'vi', quiet: QUIET };
    return { enabled, address, email: on, lang, quiet: from && to ? { from, to } : null };
  }

  async savePreference(personId: string, { email, lang, quiet }: Raw): Promise<PreferenceView> {
    const errors: Record<string, string> = {};
    if (typeof email !== 'boolean') errors.email = 'Hãy chọn có hoặc không nhận email';
    if (!isLang(lang)) errors.lang = 'Hãy chọn tiếng Việt hoặc tiếng Anh';
    const { from = null, to = null } = (quiet ?? {}) as Raw;
    if (quiet !== null) {
      if (![from, to].every((time) => typeof time === 'string' && CLOCK.test(time))) errors.quiet = 'Hãy nhập đủ giờ bắt đầu và giờ kết thúc';
      else if (from === to) errors.quiet = 'Giờ bắt đầu và giờ kết thúc phải khác nhau';
    }
    if (Object.keys(errors).length) throw invalid(errors);
    await this.db.transaction((tx) =>
      tx.query(sql`
        INSERT INTO notification.preference (person_id, email, lang, quiet_from, quiet_to) VALUES (${personId}, ${email}, ${lang}, ${from}, ${to})
        ON CONFLICT (tenant_id, person_id) DO UPDATE
          SET email = EXCLUDED.email, lang = EXCLUDED.lang, quiet_from = EXCLUDED.quiet_from, quiet_to = EXCLUDED.quiet_to`));
    return this.preference(personId);
  }

  async templates() {
    const [sender, own] = [await this.mailer.sender(), await this.db.transaction((tx) =>
      tx.query<Wording & { key: string; lang: Lang }>(sql`SELECT key, lang, subject, body FROM notification.template`))];
    return this.notifier.all().map((info) => ({
      key: info.key, label: info.label, about: info.about,
      vars: Object.entries({ ...info.vars, ...COMMON_VARS }).map(([name, about]) => ({ name, about })),
      wordings: LANGS.map((lang) => {
        const custom = own.find((row) => row.key === info.key && row.lang === lang);
        const { subject, body } = custom ?? info.wording[lang];
        const { html: _, ...preview } = render(info, { subject, body }, info.sample, lang, sender);
        return { lang, subject, body, custom: custom !== undefined, preview };
      }),
    }));
  }

  async saveTemplate(info: TemplateInfo, lang: Lang, input: Raw, by: string): Promise<void> {
    const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
    const body = typeof input.body === 'string' ? input.body.replaceAll('\r\n', '\n').trim() : '';
    const errors: Record<string, string> = {};
    if (!subject) errors.subject = 'Hãy nhập tiêu đề';
    else if (subject.length > 200 || /[\r\n]/.test(subject)) errors.subject = 'Tiêu đề là một dòng, tối đa 200 ký tự';
    if (!body) errors.body = 'Hãy nhập nội dung';
    else if (body.length > 5000) errors.body = 'Nội dung tối đa 5000 ký tự';
    for (const [field, text] of Object.entries({ subject, body })) {
      const odd = unknownVars(info, text);
      if (odd.length) errors[field] ??= `Chỗ điền không đúng: ${odd.join(', ')}. Dùng một trong: ${Object.keys({ ...info.vars, ...COMMON_VARS }).map((name) => `{{${name}}}`).join(', ')}`;
    }
    if (Object.keys(errors).length) throw invalid(errors);
    await this.db.transaction(async (tx) => {
      await tx.query(sql`
        INSERT INTO notification.template (key, lang, subject, body, updated_by) VALUES (${info.key}, ${lang}, ${subject}, ${body}, ${by})
        ON CONFLICT (tenant_id, key, lang) DO UPDATE
          SET subject = EXCLUDED.subject, body = EXCLUDED.body, updated_by = EXCLUDED.updated_by, updated_at = now()`);
      await audit(tx, by, 'notification.template.updated', `${info.key}/${lang}`, { subject, body });
    });
  }

  async resetTemplate(info: TemplateInfo, lang: Lang, by: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const gone = await tx.query(sql`DELETE FROM notification.template WHERE key = ${info.key} AND lang = ${lang} RETURNING 1 AS ok`);
      if (gone.length) await audit(tx, by, 'notification.template.reset', `${info.key}/${lang}`, {});
    });
  }

  async status() {
    const [counts, errors] = await this.db.transaction(async (tx) => [
      await tx.query<{ status: string; count: number }>(sql`
        SELECT status, count(*)::int AS count FROM notification.message WHERE created_at > now() - interval '7 days' GROUP BY status`),
      await tx.query<{ message: string; count: number; lastAt: Date }>(sql`
        SELECT last_error AS message, count(*)::int AS count, max(coalesce(finished_at, created_at)) AS "lastAt" FROM notification.message
         WHERE created_at > now() - interval '7 days' AND last_error IS NOT NULL AND status <> 'skipped'
         GROUP BY last_error ORDER BY 3 DESC LIMIT 5`),
    ] as const);
    const of = (...names: string[]) => counts.filter(({ status }) => names.includes(status)).reduce((sum, { count }) => sum + count, 0);
    return {
      enabled: await this.features.isOn(FEATURE), server: await this.servers.configured(),
      week: { waiting: of('queued', 'sending'), sent: of('sent'), failed: of('failed'), skipped: of('skipped') }, errors,
    };
  }
}
