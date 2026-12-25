/**
 * Đối soát tiền về và ghi sổ (docs/dac-ta/payment.md, mục 3). Sổ phí chỉ ghi qua LedgerPort.
 * LedgerPort từ chối trước khi ghi gì, nên bắt lỗi ngay trong giao dịch là an toàn: dòng giao dịch và bút toán luôn đi cùng nhau.
 */
import { createHash, randomUUID } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit, invalid } from '../catalog/public.js';
import type { ClearancePort } from '../circulation/public/clearance.js';
import type { LedgerPort } from '../circulation/public/ledger.js';
import { refusalOf } from '../circulation/public/loans.js';
import { emitter } from '../events/public/emit.js';
import type { PaymentEvents } from '@unilib/contracts/events/payment';
import type { IncomingPayment, PaymentIntake } from './public/gateway.js';
import { codesIn } from './reference.js';
import type { Account, PaymentSettings } from './settings.js';
import { type Line, readStatement, StatementError } from './statement.js';

const emit = emitter<PaymentEvents>();
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Vì sao một khoản còn chờ người xử lý. */
export type Reason = 'no_reference' | 'ambiguous' | 'no_debt' | 'over_balance' | 'receipt_used';
export interface Patron {
  readonly code: string | null;
  readonly name: string;
}
/** Một dòng sao kê: đã (hoặc sẽ) làm gì với nó. */
export interface Outcome {
  readonly line: number;
  readonly bankRef: string;
  readonly occurredOn: string;
  readonly amount: number;
  readonly content: string;
  /** already: đã nhập từ trước. conflict: số bút toán đã nhập với số tiền khác, không ghi. */
  readonly result: 'posted' | 'pending' | 'already' | 'conflict';
  readonly reason: Reason | null;
  readonly patron: Patron | null;
  readonly posted: number;
  readonly excess: number;
}
interface Matched {
  readonly id: string;
  readonly code: string | null;
  readonly name: string;
}
interface Settled {
  readonly posted: number;
  readonly reason: Reason | null;
}
interface Row {
  readonly id: string;
  readonly amount: string;
  readonly accountNumber: string;
  readonly bankRef: string;
  readonly source: 'statement' | 'gateway';
  readonly status: 'pending' | 'posted' | 'ignored';
}

/**
 * Mã giao dịch trong sổ phí, tối đa 64 ký tự. Bạn đọc và thủ thư thấy nó như số biên lai nên để ngắn: số bút toán, thêm bốn
 * số cuối tài khoản nhận để đổi tài khoản không đụng mã cũ.
 */
export function externalRef(accountNumber: string, bankRef: string): string {
  const full = `bank:${bankRef}/${accountNumber.slice(-4)}`;
  return full.length <= 64 && /^[\x20-\x7e]+$/.test(bankRef) ? full : `bank:${createHash('sha256').update(full).digest('hex').slice(0, 59)}`;
}

export class Reconciliation implements PaymentIntake {
  constructor(
    private readonly db: Database,
    private readonly settings: PaymentSettings,
    private readonly ledger: LedgerPort,
    private readonly clearance: ClearancePort,
  ) {}

  /** dry: chỉ xem trước, không ghi gì. */
  async importStatement(file: Buffer, dry: boolean, actor: string) {
    const account = await this.account();
    let statement;
    try {
      statement = readStatement(file, await this.settings.format());
    } catch (error) {
      if (error instanceof StatementError) throw invalid({ file: error.message });
      throw error;
    }
    const outcomes = await this.run(account, statement.lines, 'statement', actor, dry);
    return { dry, lines: outcomes, errors: statement.errors, skipped: statement.skipped };
  }

  async receive(payments: readonly IncomingPayment[]) {
    for (const { bankRef, amount, content, occurredOn } of payments) {
      if (!bankRef || bankRef.length > 100 || !Number.isSafeInteger(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(occurredOn) || typeof content !== 'string') {
        throw invalid({ payments: 'Giao dịch thiếu mã, số tiền hoặc ngày' });
      }
    }
    const lines = payments.map((payment, i) => ({ ...payment, content: payment.content.slice(0, 500), line: i + 1 }));
    const outcomes = await this.run(await this.account(), lines, 'gateway', null, false);
    return {
      posted: outcomes.filter((o) => o.result === 'posted').length,
      pending: outcomes.filter((o) => o.result === 'pending').length,
    };
  }

  /** Gán một khoản đang chờ cho bạn đọc theo mã sinh viên, cán bộ. */
  async assign(id: string, patronCode: unknown, actor: string): Promise<Settled & { patron: Patron }> {
    const code = typeof patronCode === 'string' ? patronCode.trim() : '';
    return this.db.transaction(async (tx) => {
      const [person] = await tx.query<Matched>(sql`SELECT id, external_id AS code, full_name AS name FROM iam.person WHERE external_id = ${code}`);
      if (!code || !person) throw invalid({ patronCode: 'Không có bạn đọc mang mã này' });
      const row = await this.pendingRow(tx, id);
      const settled = await this.settle(tx, row, person, actor);
      return { ...settled, patron: { code: person.code, name: person.name } };
    });
  }

  async ignore(id: string, note: unknown, actor: string) {
    const text = reasonText(note, 'Hãy ghi lý do bỏ qua');
    await this.db.transaction(async (tx) => {
      await this.pendingRow(tx, id);
      await tx.query(sql`
        UPDATE payment.transaction SET status = 'ignored', note = ${text}, resolved_by = ${actor}, resolved_at = now() WHERE id = ${id}`);
      await audit(tx, actor, 'payment.transaction.ignored', `payment:${id}`, { note: text });
    });
    return { done: true };
  }

  /** Ghi lại đã làm gì với phần tiền chuyển thừa (hoàn trả ngoài hệ thống). */
  async settleExcess(id: string, note: unknown, actor: string) {
    const text = reasonText(note, 'Hãy ghi đã xử lý tiền thừa thế nào');
    await this.db.transaction(async (tx) => {
      const rows = UUID.test(id) ? await tx.query(sql`
        UPDATE payment.transaction SET excess_note = ${text}, resolved_by = ${actor}, resolved_at = now()
         WHERE id = ${id} AND status = 'posted' AND posted < amount AND excess_note IS NULL RETURNING id`) : [];
      if (!rows.length) throw new ConflictException({ code: 'not_open', message: 'Khoản này không còn tiền thừa chờ xử lý' });
      await audit(tx, actor, 'payment.transaction.excess_settled', `payment:${id}`, { note: text });
    });
    return { done: true };
  }

  /** Việc đang chờ thu ngân và những khoản vừa xong. */
  list() {
    return this.db.transaction(async (tx) => {
      const pick = (filter: 'pending' | 'excess' | 'recent') => tx.query<Record<string, unknown> & { amount: string; posted: string | null }>(sql`
        SELECT t.id, t.bank_ref AS "bankRef", t.amount, t.posted, t.content, to_char(t.occurred_on, 'YYYY-MM-DD') AS "occurredOn",
               t.status, t.reason, t.note, t.excess_note AS "excessNote", p.external_id AS code, p.full_name AS name
          FROM payment.transaction t LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (t.tenant_id, t.person_id)
         WHERE CASE ${filter}::text
                 WHEN 'pending' THEN t.status = 'pending'
                 WHEN 'excess' THEN t.status = 'posted' AND t.posted < t.amount AND t.excess_note IS NULL
                 ELSE t.status <> 'pending' END
         ORDER BY t.imported_at DESC, t.id DESC LIMIT ${filter === 'recent' ? 50 : 500}`);
      const view = (rows: Awaited<ReturnType<typeof pick>>) =>
        rows.map((row) => ({ ...row, amount: Number(row.amount), posted: row.posted === null ? null : Number(row.posted) }));
      return { pending: view(await pick('pending')), excess: view(await pick('excess')), recent: view(await pick('recent')) };
    });
  }

  private async account(): Promise<Account> {
    const account = await this.settings.account();
    if (!account) throw new ConflictException({ code: 'no_account', message: 'Chưa khai tài khoản nhận tiền. Hãy nhờ quản trị trường khai trước.' });
    return account;
  }

  private async pendingRow(tx: Tx, id: string): Promise<Row> {
    const [row] = UUID.test(id) ? await tx.query<Row>(sql`
      SELECT id, amount, account_number AS "accountNumber", bank_ref AS "bankRef", source, status
        FROM payment.transaction WHERE id = ${id} FOR UPDATE`) : [];
    if (!row) throw new NotFoundException();
    if (row.status !== 'pending') throw new ConflictException({ code: 'not_open', message: 'Khoản này đã được xử lý' });
    return row;
  }

  /**
   * Khớp mã rồi ghi. Mỗi dòng một giao dịch CSDL: nhập dở thì tải lại tệp, dòng đã vào báo "already".
   * Xem trước đi đúng đường này nhưng không ghi.
   */
  private async run(account: Account, lines: readonly Line[], source: Row['source'], actor: string | null, dry: boolean): Promise<Outcome[]> {
    const { prefixes, known } = await this.db.transaction(async (tx) => {
      const used = await tx.query<{ prefix: string }>(sql`SELECT DISTINCT left(code, -8) AS prefix FROM payment.reference`);
      const known = await tx.query<{ bankRef: string; amount: string }>(sql`
        SELECT bank_ref AS "bankRef", amount FROM payment.transaction
         WHERE bank_bin = ${account.bankBin} AND account_number = ${account.accountNumber} AND bank_ref = ANY(${lines.map((l) => l.bankRef)})`);
      return {
        prefixes: [...new Set([account.prefix, ...used.map((r) => r.prefix)])],
        known: new Map(known.map((r) => [r.bankRef, Number(r.amount)])),
      };
    });
    const left = new Map<string, number>(); // số nợ còn lại khi xem trước nhiều dòng của cùng một người
    const outcomes: Outcome[] = [];
    for (const line of lines) {
      const { bankRef, amount } = line;
      const base = { line: line.line, bankRef, amount, occurredOn: line.occurredOn, content: line.content, reason: null, patron: null, posted: 0, excess: 0 };
      const before = known.get(bankRef);
      if (before !== undefined) {
        outcomes.push({ ...base, result: before === amount ? 'already' : 'conflict' });
        continue;
      }
      known.set(bankRef, amount);
      outcomes.push(await this.db.transaction(async (tx): Promise<Outcome> => {
        const codes = codesIn(line.content, prefixes);
        const people = codes.length === 0 ? [] : await tx.query<Matched>(sql`
          SELECT p.id, p.external_id AS code, p.full_name AS name
            FROM payment.reference r JOIN iam.person p ON (p.tenant_id, p.id) = (r.tenant_id, r.person_id)
           WHERE r.code = ANY(${codes})`);
        const [person] = people;
        const unmatched: Reason | null = people.length === 0 ? 'no_reference' : people.length > 1 ? 'ambiguous' : null;
        const patron = !unmatched && person ? { code: person.code, name: person.name } : null;
        const done = (settled: Settled): Outcome => ({
          ...base, patron, reason: settled.reason, posted: settled.posted,
          excess: settled.posted ? amount - settled.posted : 0, result: settled.posted ? 'posted' : 'pending',
        });
        if (dry) {
          if (unmatched) return done({ posted: 0, reason: unmatched });
          const owed = left.get(person!.id) ?? (await this.owed(person!)) ?? amount;
          const posted = Math.max(0, Math.min(amount, owed));
          left.set(person!.id, owed - posted);
          return done({ posted, reason: posted ? null : 'no_debt' });
        }
        const [row] = await tx.query<Row>(sql`
          INSERT INTO payment.transaction (bank_bin, account_number, bank_ref, amount, content, occurred_on, source, reason, imported_by)
          VALUES (${account.bankBin}, ${account.accountNumber}, ${bankRef}, ${amount}, ${line.content}, ${line.occurredOn}, ${source}, ${unmatched}, ${actor})
          ON CONFLICT (tenant_id, bank_bin, account_number, bank_ref) DO NOTHING
          RETURNING id, amount, account_number AS "accountNumber", bank_ref AS "bankRef", source, status`);
        if (!row) return { ...base, result: 'already' }; // hai người cùng tải một tệp
        return done(unmatched ? { posted: 0, reason: unmatched } : await this.settle(tx, row, person!, actor));
      }));
    }
    if (!dry) await this.summarize(outcomes, actor);
    return outcomes;
  }

  /** Số đang nợ; undefined nếu hồ sơ chưa có mã nên không hỏi được, khi đó để sổ phí tự quyết. */
  private async owed(person: Matched): Promise<number | undefined> {
    return person.code ? (await this.clearance.balance(person.code))?.balance : undefined;
  }

  private async settle(tx: Tx, row: Row, person: Matched, actor: string | null): Promise<Settled> {
    const total = Number(row.amount);
    const amount = Math.min(total, (await this.owed(person)) ?? total);
    const hold = async (reason: Reason): Promise<Settled> => {
      await tx.query(sql`UPDATE payment.transaction SET person_id = ${person.id}, reason = ${reason} WHERE id = ${row.id}`);
      return { posted: 0, reason };
    };
    if (amount <= 0) return hold('no_debt');
    let ledgerId: string;
    try {
      const reference = externalRef(row.accountNumber, row.bankRef);
      ledgerId = (await this.ledger.post({ personId: person.id, kind: 'payment', amount, externalRef: reference }, actor ?? undefined)).entry.id;
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal === 'over_balance' || refusal === 'receipt_used') return hold(refusal);
      throw error;
    }
    await tx.query(sql`
      UPDATE payment.transaction SET status = 'posted', posted = ${amount}, person_id = ${person.id}, ledger_id = ${ledgerId},
             reason = NULL, resolved_by = ${actor}, resolved_at = now() WHERE id = ${row.id}`);
    await emit(tx, 'vn.edu.unilib.payment.received.v1', `payments/${row.id}`, {
      personId: person.id, personCode: person.code, amount, excess: total - amount, source: row.source,
    });
    await audit(tx, actor, 'payment.transaction.posted', `payment:${row.id}`, { amount, excess: total - amount, person: person.id });
    return { posted: amount, reason: null };
  }

  private async summarize(outcomes: readonly Outcome[], actor: string | null) {
    const fresh = outcomes.filter((o) => o.result === 'posted' || o.result === 'pending');
    if (!fresh.length) return;
    const counts = {
      lines: fresh.length,
      posted: fresh.filter((o) => o.result === 'posted').length,
      pending: fresh.filter((o) => o.result === 'pending').length,
      amount: fresh.reduce((sum, o) => sum + o.posted, 0),
    };
    const id = randomUUID();
    await this.db.transaction(async (tx) => {
      await emit(tx, 'vn.edu.unilib.payment.reconciled.v1', `statements/${id}`, counts);
      await audit(tx, actor, 'payment.statement.imported', `statement:${id}`, counts);
    });
  }
}

function reasonText(note: unknown, message: string): string {
  const text = typeof note === 'string' ? note.normalize('NFC').trim() : '';
  if (!text || text.length > 500 || text.includes('\u0000')) throw invalid({ note: message });
  return text;
}
