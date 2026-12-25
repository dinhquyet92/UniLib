import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { today } from '../access/public.js';
import { audit, invalid } from '../catalog/public.js';
import { BudgetExceeded, type BudgetLimit } from './public/errors.js';

/** Hạn mức mỗi ngày (giờ Việt Nam), đồng. */
export interface Limits {
  readonly personDaily: number;
  /** Hỏi đáp của cả trường, không gồm lập chỉ mục. */
  readonly schoolDaily: number;
  readonly indexDaily: number;
}
export const DEFAULT_LIMITS: Limits = { personDaily: 2_000, schoolDaily: 200_000, indexDaily: 200_000 };
const MAX_LIMIT = 1_000_000_000;

export interface BudgetState {
  readonly ok: boolean;
  readonly reason: BudgetLimit | null;
}
/** Ai trả: một người đang hỏi, hay việc nền lập chỉ mục. */
type Payer = { readonly personId: string } | 'index';

/**
 * Hạn mức chi phí (docs/dac-ta/assistant.md, mục 6). Mọi lời gọi tốn tiền phải đi qua run(): giữ trước mức cao nhất có thể trong
 * một giao dịch rồi mới gọi, nên nhiều câu hỏi cùng lúc cũng không vượt được hạn mức.
 */
export class Budget {
  constructor(private readonly db: Database) {}

  limits(): Promise<Limits> {
    return this.db.transaction(loadLimits);
  }

  /** Chỉ để hiện cho người dùng. Lúc gọi thật, run() vẫn kiểm lại. */
  check(personId: string): Promise<BudgetState> {
    return this.db.transaction(async (tx): Promise<BudgetState> => {
      const limits = await loadLimits(tx);
      const spent = await spentOn(tx, today(), personId);
      const reason = spent.person >= limits.personDaily ? 'person_budget' : spent.question >= limits.schoolDaily ? 'school_budget' : null;
      return { ok: reason === null, reason };
    });
  }

  /**
   * ceiling: chi phí cao nhất có thể của `work`. Hỏng thì trả lại hết phần đã giữ. Không gọi khi đang mở giao dịch: phần giữ
   * trước phải được ghi hẳn thì lời gọi khác mới thấy.
   */
  async run<T>(payer: Payer, ceiling: number, work: () => Promise<{ readonly value: T; readonly cost: number }>): Promise<{ readonly value: T; readonly cost: number }> {
    if (!Number.isFinite(ceiling) || ceiling < 0) throw new Error('Mức chi phí cao nhất không hợp lệ');
    const day = today();
    await this.reserve(payer, day, ceiling);
    let spent = 0;
    try {
      const result = await work();
      spent = Number.isFinite(result.cost) && result.cost >= 0 ? result.cost : ceiling; // không rõ giá thì tính mức cao nhất
      return result;
    } finally {
      await this.settle(payer, day, spent - ceiling);
    }
  }

  async today(): Promise<{ readonly question: number; readonly index: number }> {
    const { question, index } = await this.db.transaction((tx) => spentOn(tx, today(), null));
    return { question, index };
  }

  async save(body: Readonly<Record<string, unknown>>, actor: string): Promise<Limits> {
    const errors: Record<string, string> = {};
    const amount = (key: keyof Limits) => {
      const value = body[key];
      if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_LIMIT) return value;
      errors[key] = 'Hạn mức là số nguyên đồng, từ 0 đến 1 tỷ';
      return 0;
    };
    const limits: Limits = { personDaily: amount('personDaily'), schoolDaily: amount('schoolDaily'), indexDaily: amount('indexDaily') };
    if (Object.keys(errors).length) throw invalid(errors);
    await this.db.transaction(async (tx) => {
      const from = await loadLimits(tx);
      await tx.query(sql`
        INSERT INTO assistant.budget (person_daily, school_daily, index_daily, updated_by)
        VALUES (${limits.personDaily}, ${limits.schoolDaily}, ${limits.indexDaily}, ${actor})
        ON CONFLICT (tenant_id) DO UPDATE SET person_daily = EXCLUDED.person_daily, school_daily = EXCLUDED.school_daily,
          index_daily = EXCLUDED.index_daily, updated_by = EXCLUDED.updated_by, updated_at = now()`);
      await audit(tx, actor, 'assistant.budget.updated', 'assistant.budget', { from, to: limits });
    });
    return limits;
  }

  @BackgroundJob({ name: 'Xoá chi tiêu trợ lý AI theo người', everyMs: 6 * 3_600_000, scope: 'tenant' })
  async forget(): Promise<void> {
    await this.db.transaction((tx) => tx.query(sql`DELETE FROM assistant.spend_person WHERE day < access.today() - 30`));
  }

  private reserve(payer: Payer, day: string, amount: number): Promise<void> {
    return this.db.transaction(async (tx) => {
      const limits = await loadLimits(tx);
      // Luôn dòng của người trước, dòng của trường sau: hai lời gọi không khoá chéo nhau.
      if (payer !== 'index') {
        const [mine] = amount > limits.personDaily ? [] : await tx.query(sql`
          INSERT INTO assistant.spend_person AS s (day, person_id, cost) VALUES (${day}, ${payer.personId}, ${amount})
          ON CONFLICT (tenant_id, day, person_id) DO UPDATE SET cost = s.cost + EXCLUDED.cost
           WHERE s.cost + EXCLUDED.cost <= ${limits.personDaily} RETURNING 1 AS ok`);
        if (!mine) throw new BudgetExceeded('person_budget');
      }
      const limit = payer === 'index' ? limits.indexDaily : limits.schoolDaily;
      const [school] = amount > limit ? [] : await tx.query(sql`
        INSERT INTO assistant.spend_day AS s (day, purpose, cost) VALUES (${day}, ${payer === 'index' ? 'index' : 'question'}, ${amount})
        ON CONFLICT (tenant_id, day, purpose) DO UPDATE SET cost = s.cost + EXCLUDED.cost
         WHERE s.cost + EXCLUDED.cost <= ${limit} RETURNING 1 AS ok`);
      if (!school) throw new BudgetExceeded(payer === 'index' ? 'index_budget' : 'school_budget');
    });
  }

  private settle(payer: Payer, day: string, difference: number): Promise<void> {
    return this.db.transaction(async (tx) => {
      if (payer !== 'index') {
        await tx.query(sql`UPDATE assistant.spend_person SET cost = greatest(0, cost + ${difference}) WHERE day = ${day} AND person_id = ${payer.personId}`);
      }
      await tx.query(sql`UPDATE assistant.spend_day SET cost = greatest(0, cost + ${difference})
                          WHERE day = ${day} AND purpose = ${payer === 'index' ? 'index' : 'question'}`);
    });
  }
}

async function loadLimits(tx: Tx): Promise<Limits> {
  const [row] = await tx.query<Limits & Record<string, unknown>>(sql`
    SELECT person_daily::float8 AS "personDaily", school_daily::float8 AS "schoolDaily", index_daily::float8 AS "indexDaily" FROM assistant.budget`);
  return row ?? DEFAULT_LIMITS;
}

async function spentOn(tx: Tx, day: string, personId: string | null) {
  const [row] = await tx.query<{ person: number; question: number; index: number }>(sql`
    SELECT coalesce((SELECT cost FROM assistant.spend_person WHERE day = ${day} AND person_id = ${personId}::uuid), 0)::float8 AS person,
           coalesce((SELECT cost FROM assistant.spend_day WHERE day = ${day} AND purpose = 'question'), 0)::float8 AS question,
           coalesce((SELECT cost FROM assistant.spend_day WHERE day = ${day} AND purpose = 'index'), 0)::float8 AS index`);
  return row!;
}
