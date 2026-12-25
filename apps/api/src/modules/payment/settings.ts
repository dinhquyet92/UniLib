/** Tài khoản nhận tiền, tên cột sao kê, và phần nộp phí của bạn đọc (docs/dac-ta/payment.md). */
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit, invalid } from '../catalog/public.js';
import type { ClearancePort } from '../circulation/public/clearance.js';
import type { Features } from '../events/public/features.js';
import type { PaymentGateway, Receiver } from './public/gateway.js';
import { newCode } from './reference.js';
import { DEFAULT_FORMAT, type Format } from './statement.js';

export const FEATURE = 'online_payment';

export interface Account extends Receiver {
  /** Đầu của mã nộp phí. */
  readonly prefix: string;
}
export type MyPayment =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly balance: number;
      readonly account: Receiver;
      /** null: không nợ. */
      readonly reference: string | null;
      readonly qr: string | null;
    };
type Raw = Readonly<Record<string, unknown>>;

export class PaymentSettings {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
    private readonly clearance: ClearancePort,
    private readonly gateway: PaymentGateway,
  ) {}

  async account(): Promise<Account | null> {
    const [row] = await this.db.transaction((tx) => tx.query<Account>(sql`
      SELECT bank_bin AS "bankBin", bank_name AS "bankName", account_number AS "accountNumber",
             account_name AS "accountName", prefix FROM payment.account`));
    return row ?? null;
  }

  async format(): Promise<Format> {
    const [row] = await this.db.transaction((tx) => tx.query<Format>(sql`
      SELECT column_ref AS ref, column_date AS date, column_amount AS amount, column_content AS content
        FROM payment.statement_format`));
    return row ?? DEFAULT_FORMAT;
  }

  async saveAccount(body: Raw, actor: string): Promise<Account> {
    const errors: Record<string, string> = {};
    const account = {
      bankBin: word(body.bankBin), bankName: line(body.bankName), accountNumber: word(body.accountNumber),
      accountName: line(body.accountName), prefix: word(body.prefix),
    };
    if (!/^\d{6}$/.test(account.bankBin)) errors.bankBin = 'Mã ngân hàng (BIN) gồm đúng 6 chữ số';
    if (!account.bankName) errors.bankName = 'Hãy ghi tên ngân hàng (tối đa 100 ký tự)';
    if (!/^[0-9A-Z]{4,19}$/.test(account.accountNumber)) errors.accountNumber = 'Số tài khoản gồm 4 đến 19 chữ số hoặc chữ cái';
    if (!account.accountName) errors.accountName = 'Hãy ghi tên chủ tài khoản (tối đa 100 ký tự)';
    if (!/^[A-Z]{2,4}$/.test(account.prefix)) errors.prefix = 'Tiền tố gồm 2 đến 4 chữ cái không dấu';
    if (Object.keys(errors).length) throw invalid(errors);
    await this.db.transaction(async (tx) => {
      await tx.query(sql`
        INSERT INTO payment.account (bank_bin, bank_name, account_number, account_name, prefix, updated_by)
        VALUES (${account.bankBin}, ${account.bankName}, ${account.accountNumber}, ${account.accountName}, ${account.prefix}, ${actor})
        ON CONFLICT (tenant_id) DO UPDATE SET bank_bin = EXCLUDED.bank_bin, bank_name = EXCLUDED.bank_name,
          account_number = EXCLUDED.account_number, account_name = EXCLUDED.account_name, prefix = EXCLUDED.prefix,
          updated_by = EXCLUDED.updated_by, updated_at = now()`);
      await audit(tx, actor, 'payment.account.updated', 'payment.account', account);
    });
    return account;
  }

  async saveFormat(body: Raw, actor: string): Promise<Format> {
    const errors: Record<string, string> = {};
    const format = { ref: line(body.ref), date: line(body.date), amount: line(body.amount), content: line(body.content) };
    for (const [key, value] of Object.entries(format)) if (!value) errors[key] = 'Hãy ghi tên cột (tối đa 100 ký tự)';
    if (!Object.keys(errors).length && new Set(Object.values(format).map((v) => v.toLowerCase())).size < 4) errors.ref = 'Bốn cột phải khác nhau';
    if (Object.keys(errors).length) throw invalid(errors);
    await this.db.transaction(async (tx) => {
      await tx.query(sql`
        INSERT INTO payment.statement_format (column_ref, column_date, column_amount, column_content, updated_by)
        VALUES (${format.ref}, ${format.date}, ${format.amount}, ${format.content}, ${actor})
        ON CONFLICT (tenant_id) DO UPDATE SET column_ref = EXCLUDED.column_ref, column_date = EXCLUDED.column_date,
          column_amount = EXCLUDED.column_amount, column_content = EXCLUDED.column_content,
          updated_by = EXCLUDED.updated_by, updated_at = now()`);
      await audit(tx, actor, 'payment.format.updated', 'payment.format', format);
    });
    return format;
  }

  /** Số nợ và mã QR của chính người đang đăng nhập. Chưa bật, chưa có tài khoản hay hồ sơ chưa có mã thì không hiện gì. */
  async mine(personId: string): Promise<MyPayment> {
    if (!(await this.features.isOn(FEATURE))) return { enabled: false };
    return this.db.transaction(async (tx) => {
      const account = await this.account();
      const [person] = await tx.query<{ code: string | null }>(sql`SELECT external_id AS code FROM iam.person WHERE id = ${personId}`);
      const state = account && person?.code ? await this.clearance.balance(person.code) : null;
      if (!account || !state) return { enabled: false as const };
      const { prefix, ...receiver } = account;
      if (state.balance <= 0) return { enabled: true as const, balance: state.balance, account: receiver, reference: null, qr: null };
      const reference = await this.reference(tx, personId, prefix);
      return {
        enabled: true as const, balance: state.balance, account: receiver, reference,
        qr: this.gateway.qr({ account: receiver, amount: state.balance, reference }),
      };
    });
  }

  /** Mỗi người một mã, tạo lần đầu cần tới. Trùng mã ngẫu nhiên gần như không xảy ra, gặp thì tạo mã khác. */
  private async reference(tx: Tx, personId: string, prefix: string): Promise<string> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const [found] = await tx.query<{ code: string }>(sql`SELECT code FROM payment.reference WHERE person_id = ${personId}`);
      if (found) return found.code;
      await tx.query(sql`INSERT INTO payment.reference (person_id, code) VALUES (${personId}, ${newCode(prefix)}) ON CONFLICT DO NOTHING`);
    }
    throw new Error('Không tạo được mã nộp phí');
  }
}

/** Một dòng chữ 1 đến 100 ký tự, không có ký tự điều khiển; sai thì chuỗi rỗng. */
const line = (value: unknown) => {
  const text = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  return /^[^\p{C}]{1,100}$/u.test(text) ? text : '';
};
const word = (value: unknown) => (typeof value === 'string' ? value.replace(/\s/g, '').toUpperCase().slice(0, 40) : '');
