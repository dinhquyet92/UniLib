import { Inject, Injectable } from '@nestjs/common';
import { Database, type Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

/** Mọi số tiền là đồng. */
export interface UnitSpend {
  readonly unitCode: string;
  /** Ngân sách đã khai, null nếu chưa. */
  readonly budget: number | null;
  /** Đã duyệt hoặc đặt nhưng chưa nhận, theo đơn giá dự kiến. */
  readonly committed: number;
  /** Đã nhận, theo giá thật. */
  readonly spent: number;
}

/** Số tiền đến cả nghìn tỷ vẫn nằm trong số nguyên chính xác của JavaScript. */
export async function spendByUnit(tx: Tx, year: number): Promise<UnitSpend[]> {
  const rows = await tx.query<{ unitCode: string; budget: string | null; committed: string; spent: string }>(sql`
    WITH lines AS (
      SELECT r.unit_code, r.status, r.unit_price, r.quantity,
             coalesce(sum(c.quantity), 0) AS got, coalesce(sum(c.quantity * c.unit_price), 0) AS paid
        FROM acquisition.request r
        LEFT JOIN acquisition.receipt c ON (c.tenant_id, c.request_id) = (r.tenant_id, r.id)
       WHERE r.year = ${year}
       GROUP BY r.tenant_id, r.id),
    used AS (
      SELECT unit_code,
             sum(CASE WHEN status IN ('approved','ordered') THEN (quantity - got) * unit_price ELSE 0 END) AS committed,
             sum(paid) AS spent
        FROM lines GROUP BY unit_code),
    budget AS (SELECT unit_code, amount FROM acquisition.budget WHERE year = ${year})
    SELECT coalesce(b.unit_code, u.unit_code) AS "unitCode", b.amount AS budget,
           coalesce(u.committed, 0) AS committed, coalesce(u.spent, 0) AS spent
      FROM budget b FULL JOIN used u ON u.unit_code = b.unit_code ORDER BY 1`);
  return rows.map((r) => ({ unitCode: r.unitCode, budget: r.budget === null ? null : Number(r.budget), committed: Number(r.committed), spent: Number(r.spent) }));
}

/** Cho module khác (báo cáo): chi theo khoa trong một năm. */
@Injectable()
export class Acquisitions {
  constructor(@Inject(Database) private readonly db: Database) {}

  spendByUnit(year: number): Promise<UnitSpend[]> {
    return this.db.transaction((tx) => spendByUnit(tx, year));
  }
}
