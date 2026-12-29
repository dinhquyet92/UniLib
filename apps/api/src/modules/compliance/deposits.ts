import { NotFoundException } from '@nestjs/common';
import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { today } from '../access/public.js';
import { audit } from '../catalog/public.js';
import { invalid, isDay, type Raw, stale, textOf } from './input.js';

const PAGE = 50;
export const DEPOSIT_STATES = ['not_submitted', 'submitted', 'not_applicable'] as const;
export type DepositState = (typeof DEPOSIT_STATES)[number];

export interface Deposit {
  readonly instanceId: string;
  readonly title: string;
  readonly authors: readonly string[];
  readonly year: number | null;
  /** Bậc theo đợt nộp luận văn. null: biểu ghi không qua đợt nộp nào nên không biết. */
  readonly degree: 'bachelor' | 'master' | 'doctor' | null;
  readonly state: DepositState;
  readonly receiptNo: string | null;
  readonly submittedOn: string | null;
  readonly reason: string | null;
  /** 0: chưa ai ghi nhận. */
  readonly version: number;
}
type Stored = Pick<Deposit, 'instanceId' | 'state' | 'receiptNo' | 'submittedOn' | 'reason' | 'version'>;

async function describe(tx: Tx, records: readonly { id: string; title: string; year: number | null }[]): Promise<Deposit[]> {
  const ids = records.map(({ id }) => id);
  const authors = await tx.query<{ id: string; names: string[] }>(sql`
    SELECT instance_id AS id, array_agg(display_name ORDER BY position) AS names FROM catalog.contribution
     WHERE instance_id = ANY (${ids}::uuid[]) AND role = 'author' GROUP BY 1`);
  const degrees = await tx.query<{ id: string; degree: Deposit['degree'] }>(sql`
    SELECT s.instance_id AS id, t.degree FROM repository.submission s JOIN repository.submission_target t ON (t.tenant_id, t.id) = (s.tenant_id, s.target_id)
     WHERE s.instance_id = ANY (${ids}::uuid[])`);
  const stored = await tx.query<Stored & Record<string, unknown>>(sql`
    SELECT instance_id AS "instanceId", state, receipt_no AS "receiptNo", submitted_on::text AS "submittedOn", reason, version
      FROM compliance.thesis_deposit WHERE instance_id = ANY (${ids}::uuid[])`);
  return records.map(({ id, title, year }) => {
    const { state = 'not_submitted', receiptNo = null, submittedOn = null, reason = null, version = 0 }: Partial<Stored> = stored.find((s) => s.instanceId === id) ?? {};
    return {
      instanceId: id, title, year, state, receiptNo, submittedOn, reason, version,
      authors: authors.find((a) => a.id === id)?.names ?? [], degree: degrees.find((d) => d.id === id)?.degree ?? null,
    };
  });
}

/** Khoá luận, luận văn, luận án đã công bố. Bài đang ẩn không hiện ở đây. */
export async function listDeposits(tx: Tx, query: Raw) {
  const state = DEPOSIT_STATES.find((s) => s === query.state) ?? null;
  const page = Math.min(1_000, Math.max(1, Math.trunc(Number(query.page)) || 1));
  const noted = await tx.query<{ id: string; state: DepositState }>(sql`SELECT instance_id AS id, state FROM compliance.thesis_deposit`);
  const only = state === null || state === 'not_submitted' ? null : noted.filter((n) => n.state === state).map(({ id }) => id);
  const except = state === 'not_submitted' ? noted.filter((n) => n.state !== 'not_submitted').map(({ id }) => id) : [];
  const rows = await tx.query<{ id: string; title: string; year: number | null; total: number }>(sql`
    SELECT id, title, published_year AS year, count(*) OVER ()::int AS total FROM catalog.instance
     WHERE kind = 'thesis' AND visibility = 'public' AND (${only}::uuid[] IS NULL OR id = ANY (${only}::uuid[])) AND id <> ALL (${except}::uuid[])
     ORDER BY published_year DESC NULLS LAST, id DESC LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`);
  return { page, pageSize: PAGE, total: rows[0]?.total ?? 0, items: await describe(tx, rows) };
}

/** Ghi nhận tình trạng nộp. Nghĩa vụ nộp là của người bảo vệ; đây không phải xác nhận thư viện đã nộp thay. */
export async function saveDeposit(tx: Tx, id: string, body: Raw, by: string): Promise<Deposit> {
  const fields: Record<string, string> = {};
  const state = DEPOSIT_STATES.find((s) => s === body.state);
  const receipt = state === 'submitted' ? textOf(body.receiptNo) : null;
  const on = state === 'submitted' ? body.submittedOn : null;
  const reason = state === 'not_applicable' ? textOf(body.reason) : null;
  if (!state) fields.state = 'Chọn tình trạng';
  if (state === 'submitted' && (!receipt || receipt.length > 200)) fields.receiptNo = 'Nhập số biên nhận, tối đa 200 ký tự';
  if (state === 'submitted' && (!isDay(on) || on > today())) fields.submittedOn = 'Chọn ngày nộp, không sau hôm nay';
  if (state === 'not_applicable' && (!reason || reason.length > 1000)) fields.reason = 'Ghi vì sao không áp dụng, tối đa 1.000 ký tự';
  if (Object.keys(fields).length) throw invalid(fields);
  const [record] = await tx.query<{ id: string; title: string; year: number | null }>(sql`
    SELECT id, title, published_year AS year FROM catalog.instance WHERE id = ${id} AND kind = 'thesis' AND visibility = 'public' FOR SHARE`);
  if (!record) throw new NotFoundException();
  await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`compliance.deposit:${tx.tenantId}:${id}`}, 0))`);
  const [before] = await describe(tx, [record]);
  if (before!.version !== body.version) throw stale(before);
  await tx.query(sql`
    INSERT INTO compliance.thesis_deposit AS d (instance_id, state, receipt_no, submitted_on, reason, updated_by)
    VALUES (${id}, ${state!}, ${receipt}, ${on as string | null}::date, ${reason}, ${by})
    ON CONFLICT (tenant_id, instance_id) DO UPDATE SET state = EXCLUDED.state, receipt_no = EXCLUDED.receipt_no, submitted_on = EXCLUDED.submitted_on,
      reason = EXCLUDED.reason, updated_by = EXCLUDED.updated_by, updated_at = now(), version = d.version + 1`);
  await audit(tx, by, 'compliance.deposit.update', id, { from: before!.state, to: state });
  return (await describe(tx, [record]))[0]!;
}
