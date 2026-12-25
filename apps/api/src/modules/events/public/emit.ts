import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

/**
 * Hàm phát sự kiện của một module, kiểu lấy từ packages/contracts:
 *   const emit = emitter<CirculationEvents>();
 *   await emit(tx, 'vn.edu.unilib.loan.created.v1', `loans/${id}`, { personCode, dueAt });
 * Ghi trong cùng giao dịch với thay đổi: có thay đổi là có sự kiện, và ngược lại. Không đưa nhan đề sách vào `data`.
 */
export const emitter = <Events>() =>
  async <Type extends keyof Events & string>(tx: Tx, type: Type, subject: string, data: Events[Type]): Promise<void> => {
    await tx.query(sql`INSERT INTO platform.outbox (type, subject, data) VALUES (${type}, ${subject}, ${JSON.stringify(data)})`);
  };
