import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

/** Một quỹ của một năm tài chính. Mọi số tiền là đồng; cam kết và đã chi gồm cả các quỹ con. */
export interface FundSpend {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly unitCode: string | null;
  readonly externalCode: string | null;
  readonly status: 'active' | 'frozen' | 'closed';
  readonly allocated: number;
  /** Bản chưa nhận của các đề nghị đã gán quỹ, theo giá dự kiến. */
  readonly committed: number;
  /** Dòng hoá đơn đã duyệt, cộng giá trị đã nhận mà chưa có hoá đơn. */
  readonly expended: number;
}

/** Quỹ và mọi quỹ tổ tiên của nó, từ dưới lên. */
export function fundPath<T extends { readonly id: string; readonly parentId: string | null }>(funds: readonly T[], id: string): T[] {
  const byId = new Map(funds.map((fund) => [fund.id, fund]));
  const path: T[] = [];
  for (let at = byId.get(id); at; at = at.parentId === null ? undefined : byId.get(at.parentId)) path.push(at);
  return path;
}

/**
 * Chi theo quỹ trong một năm tài chính. Hoá đơn đã duyệt thay cho giá nhận của đúng số bản đã lập hoá đơn, tính vào quỹ
 * ghi ở dòng hoá đơn; số bản đã nhận mà chưa có hoá đơn vẫn tính theo giá nhận, nên không cộng đôi và không để trống.
 */
export async function spendByFund(tx: Tx, year: number): Promise<FundSpend[]> {
  const rows = await tx.query<Omit<FundSpend, 'allocated' | 'committed' | 'expended'> & { allocated: string; committed: string; expended: string }>(sql`
    WITH held AS (
      SELECT rf.fund_id, r.status, r.quantity, r.unit_price, coalesce(c.got, 0) AS got, coalesce(c.paid, 0) AS paid, coalesce(b.billed, 0) AS billed
        FROM acquisition.request_fund rf
        JOIN acquisition.fund f ON (f.tenant_id, f.id) = (rf.tenant_id, rf.fund_id) AND f.fiscal_year = ${year}
        JOIN acquisition.request r ON (r.tenant_id, r.id) = (rf.tenant_id, rf.request_id)
        LEFT JOIN LATERAL (SELECT sum(quantity) AS got, sum(quantity * unit_price) AS paid
                             FROM acquisition.receipt WHERE (tenant_id, request_id) = (r.tenant_id, r.id)) c ON true
        LEFT JOIN LATERAL (SELECT sum(l.quantity) AS billed
                             FROM acquisition.invoice_line l JOIN acquisition.invoice i ON (i.tenant_id, i.id) = (l.tenant_id, l.invoice_id)
                            WHERE (l.tenant_id, l.request_id) = (r.tenant_id, r.id) AND i.status IN ('approved','paid')) b ON true),
    used AS (
      SELECT fund_id, CASE WHEN status IN ('approved','ordered') THEN (quantity - got) * unit_price ELSE 0 END AS committed,
             CASE WHEN got > billed THEN round(paid * (got - billed) / got) ELSE 0 END AS expended
        FROM held
       UNION ALL
      SELECT l.fund_id, 0, l.amount
        FROM acquisition.invoice_line l JOIN acquisition.invoice i ON (i.tenant_id, i.id) = (l.tenant_id, l.invoice_id)
       WHERE i.fiscal_year = ${year} AND i.status IN ('approved','paid'))
    SELECT f.id, f.code, f.name, f.parent_id AS "parentId", f.unit_code AS "unitCode", f.external_code AS "externalCode", f.status, f.allocated,
           coalesce(sum(u.committed), 0) AS committed, coalesce(sum(u.expended), 0) AS expended
      FROM acquisition.fund f LEFT JOIN used u ON u.fund_id = f.id
     WHERE f.fiscal_year = ${year}
     GROUP BY f.tenant_id, f.id ORDER BY f.code`);
  const totals = new Map(rows.map(({ id }) => [id, { committed: 0, expended: 0 }]));
  for (const row of rows) {
    for (const { id } of fundPath(rows, row.id)) {
      const total = totals.get(id)!;
      total.committed += Number(row.committed);
      total.expended += Number(row.expended);
    }
  }
  return rows.map((row) => ({ ...row, allocated: Number(row.allocated), ...totals.get(row.id)! }));
}
