import { ConflictException, NotFoundException } from '@nestjs/common';
import type { RepositoryEvents } from '@unilib/contracts/events/repository';
import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { today } from '../access/public.js';
import { guestReadsAll } from '../access/public/guest.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { emitter } from '../events/public/emit.js';
import type { Features } from '../events/public/features.js';
import type { Notifier } from '../notification/public/notify.js';
import { dateOf, FEATURE } from './restrictions.js';
import type { Degree } from './targets.js';
import { PERIOD_MET } from './templates.js';

const DAY = 86_400_000;
/** Giờ Việt Nam quanh năm là UTC+7. */
const VN = 7 * 3_600_000;
const DEGREES: readonly string[] = ['bachelor', 'master', 'doctor'];
const emit = emitter<RepositoryEvents>();

/**
 * Quy tắc nạp sẵn cho trường chưa có quy tắc nào. Chưa đối chiếu được nguyên văn văn bản nên verified = false; trường sửa,
 * tắt hay đánh dấu đã xác minh ở màn hình Công khai toàn văn (docs/dac-ta/phap-ly-vn.md, mục 3.6).
 */
export const DEFAULT_RULE = {
  degree: 'doctor' as Degree, effectiveFrom: '2027-01-01', months: 1, minDays: 30, basis: 'Thông tư 53/2026/TT-BGDĐT (chưa xác minh)',
};

export interface PublicationRule {
  readonly id: string;
  readonly degree: Degree;
  /** Áp cho khoá thông báo tuyển sinh từ ngày này (gồm). */
  readonly effectiveFrom: string;
  readonly months: number;
  readonly minDays: number;
  readonly basis: string;
  readonly verified: boolean;
  readonly enabled: boolean;
  readonly version: number;
}
export type PeriodStatus = 'not_counted' | 'counting' | 'met' | 'not_applicable';
export type PeriodReason =
  | 'met' | 'counting'
  /** Bậc này không có quy tắc nào. */ | 'degree'
  /** Thông báo tuyển sinh trước ngày quy tắc có hiệu lực. */ | 'before_rule'
  /** Chưa biết ngày thông báo tuyển sinh: hỏi, không đoán. */ | 'missing_notice'
  | 'not_published' | 'restricted'
  /** Khách không đăng nhập chưa đọc được toàn văn. */ | 'guest_blocked'
  /** Đã công khai, chờ lượt kiểm kế tiếp của việc nền. */ | 'waiting';
export interface PeriodView {
  readonly status: PeriodStatus;
  readonly reason: PeriodReason;
  readonly admissionNoticeOn: string | null;
  readonly rule: PublicationRule | null;
  readonly openedAt: string | null;
  readonly dueAt: string | null;
  /** Số ngày còn thiếu, làm tròn lên. */
  readonly daysLeft: number | null;
  readonly metAt: string | null;
  /** Các khoảng đã bị gián đoạn, mới nhất trước. */
  readonly interruptions: { readonly openedAt: string; readonly closedAt: string; readonly reason: 'not_public' | 'restricted' | 'out_of_scope' }[];
}

/**
 * Lúc đủ thời gian: muộn hơn trong hai mốc, cộng số tháng dương lịch theo ngày Việt Nam (31/01 cộng 1 tháng là ngày cuối
 * tháng Hai) và cộng đủ số ngày 24 giờ.
 */
export function dueAt(openedAt: Date, { months, minDays }: { months: number; minDays: number }): Date {
  const local = new Date(openedAt.getTime() + VN);
  const [year, month] = [local.getUTCFullYear(), local.getUTCMonth() + months];
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const byMonth = Date.UTC(year, month, Math.min(local.getUTCDate(), last)) + (local.getTime() % DAY) - VN;
  return new Date(Math.max(byMonth, openedAt.getTime() + minDays * DAY));
}

/** Quy tắc đang bật, mới nhất trong số có hiệu lực vào ngày thông báo tuyển sinh. */
export const ruleFor = (rules: readonly PublicationRule[], degree: string | null, noticeOn: string): PublicationRule | null =>
  rules.filter((r) => r.enabled && r.degree === degree && r.effectiveFrom <= noticeOn)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] ?? null;

interface Target {
  readonly id: string;
  readonly instanceId: string;
  readonly submitterId: string;
  readonly personCode: string | null;
  readonly state: string;
  readonly degree: string | null;
  readonly noticeOn: string | null;
}
interface Open { readonly id: string; readonly openedAt: Date }

/**
 * Đếm thời gian công khai toàn văn. "Đang công khai" là biểu ghi public và khách không đăng nhập đọc được trọn toàn văn, hỏi
 * bằng chính decide(). Gián đoạn thì đóng khoảng cũ, đếm lại từ đầu. Đủ thời gian rồi thì kết luận không đổi nữa.
 * Việc nền nhìn mỗi 10 phút, nên lần gián đoạn ngắn hơn giữa hai lượt có thể không thấy, trừ khi do đặt hạn chế.
 */
export class OpenPeriods {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
    private readonly notifier: Notifier,
  ) {}

  @BackgroundJob({ name: 'Đếm thời gian công khai toàn văn', everyMs: 600_000, scope: 'tenant' })
  run(signal?: AbortSignal): Promise<number> {
    return this.tick(new Date(), signal);
  }

  /** Một lượt, xét tại thời điểm `now`. Trả về số bản nộp đã xét. */
  async tick(now: Date, signal?: AbortSignal): Promise<number> {
    if (!(await this.features.isOn(FEATURE))) return 0;
    const ids = await this.db.transaction(async (tx) => {
      await seed(tx);
      return tx.query<{ id: string }>(sql`
        SELECT s.id FROM repository.submission s
          LEFT JOIN repository.submission_target t ON (t.tenant_id, t.id) = (s.tenant_id, s.target_id)
         WHERE NOT EXISTS (SELECT FROM repository.open_period m WHERE (m.tenant_id, m.submission_id) = (s.tenant_id, s.id) AND m.met_at IS NOT NULL)
           AND (EXISTS (SELECT FROM repository.open_period o WHERE (o.tenant_id, o.submission_id) = (s.tenant_id, s.id) AND o.closed_at IS NULL)
                OR (s.state = 'published' AND EXISTS (SELECT FROM repository.publication_rule r
                     WHERE r.tenant_id = s.tenant_id AND r.enabled AND r.degree = t.degree AND r.effective_from <= s.admission_notice_on)))
         ORDER BY s.id`);
    });
    for (const { id } of ids) {
      if (signal?.aborted) break;
      await this.db.transaction((tx) => this.check(tx, id, now));
    }
    return ids.length;
  }

  private async check(tx: Tx, id: string, now: Date): Promise<void> {
    // Khoá bản nộp: hai worker không cùng ghi, và không chen vào giữa lúc đặt hạn chế.
    await tx.query(sql`SELECT 1 FROM repository.submission WHERE id = ${id} FOR UPDATE`);
    const target = await targetOf(tx, id);
    const [met] = await tx.query(sql`SELECT 1 FROM repository.open_period WHERE submission_id = ${id} AND met_at IS NOT NULL`);
    if (!target || met) return;
    const open = await openOf(tx, id);
    const rule = target.noticeOn ? ruleFor(await rulesOf(tx), target.degree, target.noticeOn) : null;
    const readable = target.state === 'published' && (await guestReadsAll(tx, target.instanceId, now));
    if (!rule || !readable) {
      if (open) {
        await tx.query(sql`
          UPDATE repository.open_period SET closed_at = greatest(${now}::timestamptz, opened_at), close_reason = ${rule ? 'not_public' : 'out_of_scope'} WHERE id = ${open.id}`);
      }
      return;
    }
    if (!open) {
      await tx.query(sql`INSERT INTO repository.open_period (submission_id, opened_at, checked_at) VALUES (${id}, ${now}, ${now})`);
      return;
    }
    if (now < dueAt(open.openedAt, rule)) {
      await tx.query(sql`UPDATE repository.open_period SET checked_at = greatest(${now}::timestamptz, checked_at) WHERE id = ${open.id}`);
      return;
    }
    await tx.query(sql`
      UPDATE repository.open_period
         SET checked_at = greatest(${now}::timestamptz, checked_at), met_at = ${now}, months = ${rule.months}, min_days = ${rule.minDays} WHERE id = ${open.id}`);
    await emit(tx, 'vn.edu.unilib.submission.public_period_met.v1', `submissions/${id}`, { submissionId: id, personCode: target.personCode });
    await audit(tx, null, 'repository.submission.public_period_met', id, { ruleId: rule.id });
    await this.notifier.send({ personId: target.submitterId, template: PERIOD_MET, data: { submissionId: id }, ref: `submissions/${id}` });
  }

  /** null: trường chưa bật tính năng. */
  async view(tx: Tx, submissionId: string, now = new Date()): Promise<PeriodView | null> {
    if (!(await this.features.isOn(FEATURE))) return null;
    const target = await targetOf(tx, submissionId);
    if (!target) return null;
    await seed(tx);
    const rules = await rulesOf(tx);
    const rows = await tx.query<{ openedAt: Date; closedAt: Date | null; reason: 'not_public' | 'restricted' | 'out_of_scope'; metAt: Date | null; months: number; minDays: number }>(sql`
      SELECT opened_at AS "openedAt", closed_at AS "closedAt", close_reason AS reason, met_at AS "metAt", months, min_days AS "minDays"
        FROM repository.open_period WHERE submission_id = ${submissionId} ORDER BY opened_at DESC, id DESC`);
    const met = rows.find((row) => row.metAt);
    const open = rows.find((row) => !row.closedAt);
    const rule = target.noticeOn ? ruleFor(rules, target.degree, target.noticeOn) : null;
    const base = {
      admissionNoticeOn: target.noticeOn, rule, openedAt: null, dueAt: null, daysLeft: null, metAt: null,
      interruptions: rows.flatMap((row) => (row.closedAt && !row.metAt ? [{ openedAt: iso(row.openedAt), closedAt: iso(row.closedAt), reason: row.reason }] : [])),
    };
    const is = (status: PeriodStatus, reason: PeriodReason, more: Partial<PeriodView> = {}): PeriodView => ({ ...base, status, reason, ...more });
    if (met) return is('met', 'met', { openedAt: iso(met.openedAt), metAt: iso(met.metAt!) });
    if (!rules.some((r) => r.enabled && r.degree === target.degree)) return is('not_applicable', 'degree');
    if (!target.noticeOn) return is('not_counted', 'missing_notice');
    if (!rule) return is('not_applicable', 'before_rule');
    if (target.state !== 'published') return is('not_counted', 'not_published');
    const [restricted] = await tx.query(sql`SELECT 1 FROM repository.restriction WHERE instance_id = ${target.instanceId} AND state = 'active'`);
    if (restricted) return is('not_counted', 'restricted');
    if (!(await guestReadsAll(tx, target.instanceId, now))) return is('not_counted', 'guest_blocked');
    if (!open) return is('not_counted', 'waiting');
    const due = dueAt(new Date(open.openedAt), rule);
    return is('counting', 'counting', { openedAt: iso(open.openedAt), dueAt: due.toISOString(), daysLeft: Math.max(0, Math.ceil((due.getTime() - now.getTime()) / DAY)) });
  }

  rules(): Promise<{ today: string; rules: PublicationRule[] }> {
    return this.db.transaction(async (tx) => {
      if (!(await this.features.isOn(FEATURE))) throw new NotFoundException();
      await seed(tx);
      return { today: today(), rules: await rulesOf(tx) };
    });
  }

  createRule(body: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    const fields = parse(body);
    return this.db.transaction(async (tx) => {
      if (!(await this.features.isOn(FEATURE))) throw new NotFoundException();
      await seed(tx);
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO repository.publication_rule (degree, effective_from, months, min_days, basis, verified, enabled)
        VALUES (${fields.degree}, ${fields.effectiveFrom}, ${fields.months}, ${fields.minDays}, ${fields.basis}, ${fields.verified}, ${fields.enabled})
        ON CONFLICT (tenant_id, degree, effective_from) DO NOTHING RETURNING id`);
      if (!row) throw invalid({ effectiveFrom: 'Bậc này đã có quy tắc từ ngày đó' });
      await audit(tx, actor, 'repository.publication_rule.create', `publication_rule:${row.id}`, fields);
      return this.rules();
    });
  }

  /** Không xoá, chỉ tắt. Bản nộp đã đủ thời gian giữ kết luận theo quy tắc lúc đó. */
  updateRule(id: string, body: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    const fields = parse(body);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ version: number }>(sql`SELECT version FROM repository.publication_rule WHERE id = ${id} FOR UPDATE`);
      if (!row || !(await this.features.isOn(FEATURE))) throw new NotFoundException();
      if (row.version !== body.version) throw new ConflictException({ code: 'conflict', message: 'Người khác vừa sửa quy tắc này. Chưa lưu gì của bạn.' });
      const [same] = await tx.query(sql`
        SELECT 1 FROM repository.publication_rule WHERE degree = ${fields.degree} AND effective_from = ${fields.effectiveFrom} AND id <> ${id}`);
      if (same) throw invalid({ effectiveFrom: 'Bậc này đã có quy tắc từ ngày đó' });
      await tx.query(sql`
        UPDATE repository.publication_rule
           SET degree = ${fields.degree}, effective_from = ${fields.effectiveFrom}, months = ${fields.months}, min_days = ${fields.minDays},
               basis = ${fields.basis}, verified = ${fields.verified}, enabled = ${fields.enabled}, version = version + 1, updated_at = now()
         WHERE id = ${id}`);
      await audit(tx, actor, 'repository.publication_rule.update', `publication_rule:${id}`, fields);
      return this.rules();
    });
  }
}

const iso = (value: Date | string) => new Date(value).toISOString();

async function targetOf(tx: Tx, id: string): Promise<Target | null> {
  const [row] = await tx.query<Target & Record<string, unknown>>(sql`
    SELECT s.id, s.instance_id AS "instanceId", s.submitter_id AS "submitterId", p.external_id AS "personCode", s.state, t.degree,
           s.admission_notice_on::text AS "noticeOn"
      FROM repository.submission s JOIN iam.person p ON (p.tenant_id, p.id) = (s.tenant_id, s.submitter_id)
      LEFT JOIN repository.submission_target t ON (t.tenant_id, t.id) = (s.tenant_id, s.target_id)
     WHERE s.id = ${id}`);
  return row ?? null;
}
async function openOf(tx: Tx, id: string): Promise<Open | null> {
  const [row] = await tx.query<{ id: string; openedAt: Date | string }>(sql`
    SELECT id, opened_at AS "openedAt" FROM repository.open_period WHERE submission_id = ${id} AND closed_at IS NULL`);
  return row ? { id: row.id, openedAt: new Date(row.openedAt) } : null;
}
const rulesOf = (tx: Tx) => tx.query<PublicationRule & Record<string, unknown>>(sql`
  SELECT id, degree, effective_from::text AS "effectiveFrom", months, min_days AS "minDays", basis, verified, enabled, version
    FROM repository.publication_rule ORDER BY degree, effective_from DESC`);

/** Trường chưa có quy tắc nào thì nạp dòng mặc định; trường đã sửa dòng đó thì không nạp lại. */
async function seed(tx: Tx): Promise<void> {
  const { degree, effectiveFrom, months, minDays, basis } = DEFAULT_RULE;
  await tx.query(sql`
    INSERT INTO repository.publication_rule (degree, effective_from, months, min_days, basis)
    SELECT ${degree}, ${effectiveFrom}::date, ${months}::int, ${minDays}::int, ${basis}
     WHERE NOT EXISTS (SELECT FROM repository.publication_rule)
    ON CONFLICT DO NOTHING`);
}

function parse(body: Record<string, unknown>) {
  const errors: Record<string, string> = {};
  const whole = (key: string, max: number) => {
    const value = body[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max) return value;
    errors[key] = `Hãy nhập số nguyên từ 0 tới ${max}`;
    return 0;
  };
  const effectiveFrom = dateOf(body.effectiveFrom);
  const basis = typeof body.basis === 'string' ? body.basis.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  if (typeof body.degree !== 'string' || !DEGREES.includes(body.degree)) errors.degree = 'Hãy chọn bậc';
  if (!effectiveFrom) errors.effectiveFrom = 'Hãy chọn ngày bắt đầu áp dụng';
  if (!basis || basis.length > 500 || basis.includes('\u0000')) errors.basis = 'Hãy ghi căn cứ, tối đa 500 ký tự';
  const months = whole('months', 60);
  const minDays = whole('minDays', 2000);
  if (!errors.months && !errors.minDays && months + minDays === 0) errors.minDays = 'Cần ít nhất một mốc thời gian';
  if (typeof body.verified !== 'boolean') errors.verified = 'Thiếu trạng thái xác minh';
  if (typeof body.enabled !== 'boolean') errors.enabled = 'Thiếu trạng thái đang dùng hay đã tắt';
  if (Object.keys(errors).length) throw invalid(errors);
  return {
    degree: body.degree as Degree, effectiveFrom: effectiveFrom as string, months, minDays, basis,
    verified: body.verified as boolean, enabled: body.enabled as boolean,
  };
}
