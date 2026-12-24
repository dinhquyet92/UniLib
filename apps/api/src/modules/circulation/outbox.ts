/**
 * Sự kiện mượn trả ghi vào platform.outbox cùng giao dịch (đặc tả: docs/dac-ta/circulation-nang-cao.md). Payload chỉ có mã,
 * không có tên người hay tên sách. `personCode` là null nếu hồ sơ chưa có mã sinh viên/cán bộ.
 * Kiểu này sẽ chuyển sang packages/contracts/src/events/circulation.ts khi gói đó có.
 */
import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';

interface Person {
  readonly personId: string;
  readonly personCode: string | null;
}

/** `type` của sự kiện là `vn.edu.unilib.<khoá>.v1`; `subject` ghi cạnh mỗi dòng. */
export interface CirculationEvents {
  /** subject: loans/{id} */
  'loan.created': Person & { readonly dueAt: string };
  'loan.returned': Person;
  'loan.renewed': Person & { readonly dueAt: string };
  /** Trước hạn `remindDays` ngày theo luật mượn. Mỗi hạn trả phát một lần. */
  'loan.due_soon': Person & { readonly loanId: string; readonly dueAt: string; readonly daysLeft: number };
  /** subject: overrides/{id} */
  'override.approved': Person & { readonly overrideId: string };
  'loan.overdue': Person & { readonly loanId: string; readonly dueAt: string; readonly daysOverdue: number };
  /** subject: holds/{id} */
  'hold.ready': Person & { readonly pickupUntil: string };
  'hold.expired': Person;
  /** subject: loans/{id} */
  'fee.assessed': Person & { readonly kind: 'fine' | 'lost_fee'; readonly amount: number };
  /** subject: patrons/{personId} */
  'fee.settled': Person & { readonly kind: 'payment' | 'waiver'; readonly amount: number };
}

export const eventType = (name: keyof CirculationEvents) => `vn.edu.unilib.${name}.v1`;

export async function outbox<K extends keyof CirculationEvents>(tx: Tx, name: K, subject: string, data: CirculationEvents[K]): Promise<void> {
  await tx.query(sql`INSERT INTO platform.outbox (type, subject, data) VALUES (${eventType(name)}, ${subject}, ${JSON.stringify(data)})`);
}
