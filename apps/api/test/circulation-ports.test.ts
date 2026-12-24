// Cổng dành cho module khác (LoanPort, ClearancePort, LedgerPort), khoá idempotency và sự kiện nhắc hạn
// (docs/dac-ta/circulation-nang-cao.md).
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { LoanNotices } from '../src/modules/circulation/notices.js';
import { ClearancePort } from '../src/modules/circulation/public/clearance.js';
import { LedgerPort } from '../src/modules/circulation/public/ledger.js';
import { type CirculationActor, LoanPort, refusalOf } from '../src/modules/circulation/public/loans.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

let admin: pg.Pool;
let app: NestFastifyApplication;
let a: School;
let b: School;
let main: string;
let second: string;
let desk: CirculationActor;
let loans: LoanPort;
let clearance: ClearancePort;
let ledger: LedgerPort;

const inSchool = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run({ id: school.id, slug: school.slug }, job);
const inA = <T>(job: () => Promise<T>) => inSchool(a, job);
/** Mã lỗi của một lời gọi bị từ chối. */
const refused = (promise: Promise<unknown>) => promise.then(() => 'không bị từ chối', (error) => refusalOf(error) ?? error);

async function reader(school: School = a) {
  const code = `SV${randomUUID().slice(0, 8)}`;
  const { rows } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES ($1, $2, 'Bạn đọc') RETURNING id`, [school.id, code]);
  const id: string = rows[0].id;
  await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, 'undergraduate', '[2020-01-01,2100-01-01)')`, [school.id, id]);
  return { id, code };
}
async function book(library = main) {
  const { rows } = await admin.query(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility) VALUES ($1, 'book', 'Nhan đề kín', 'staff') RETURNING id`, [a.id]);
  const barcode = `BC-${randomUUID().slice(0, 12)}`;
  await admin.query('INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode) VALUES ($1, $2, $3, $4)', [a.id, rows[0].id, library, barcode]);
  return barcode;
}
const loanCount = async (personId: string) => (await admin.query('SELECT count(*)::int AS n FROM circulation.loan WHERE person_id = $1', [personId])).rows[0].n;
const eventsOf = async (subject: string) =>
  (await admin.query('SELECT type, data FROM platform.outbox WHERE tenant_id = $1 AND subject = $2 ORDER BY occurred_at, id', [a.id, subject])).rows;
const debt = (personId: string, amount: number) =>
  admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES ($1, $2, 'fine', $3)`, [a.id, personId, amount]);

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  a = await createSchool(admin, 'cpa');
  b = await createSchool(admin, 'cpb');
  main = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).rows[0].id;
  second = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`, [a.id])).rows[0].id;
  await admin.query(`INSERT INTO circulation.rule (tenant_id, priority, max_loans, loan_days, max_renewals, fine_per_day) VALUES ($1, 10, 20, 14, 2, 2000)`, [a.id]);
  const staff = await reader();
  desk = {
    kind: 'staff',
    user: { sub: randomUUID(), app: 'admin', person: { id: staff.id, fullName: 'Thủ thư' }, roles: [{ role: 'circulation_desk', libraryId: main }] },
  };
  process.env.DATABASE_URL = inject('appUrl');
  process.env.DATABASE_POOL_MAX = '12';
  process.env.ALLOW_HTTP = '1';
  app = await createApp();
  await app.init();
  loans = app.get(LoanPort);
  clearance = app.get(ClearancePort);
  ledger = app.get(LedgerPort);
});
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

describe('LoanPort', () => {
  it('Cùng khoá thì làm một lần, kể cả khi gửi cùng lúc; khác nội dung thì báo lỗi', async () => {
    const me = await reader();
    const [one, two] = [await book(), await book()];
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => inA(() => loans.checkout({ patron: { code: me.code }, barcode: one, key }, desk))),
    );
    expect(new Set(results.map((r) => r.loanId)).size).toBe(1);
    expect(results.every((r) => !r.already)).toBe(true);
    expect(await loanCount(me.id)).toBe(1);
    await expect(inA(() => loans.checkout({ patron: { code: me.code }, barcode: two, key }, desk)))
      .rejects.toMatchObject({ response: { code: 'idempotency_mismatch' } });
    await expect(inA(() => loans.checkout({ patron: { code: me.code }, barcode: two, key: '' }, desk))).rejects.toMatchObject({ status: 400 });
  });

  it('Gửi lại lượt trả sau khi cuốn đã cho người khác mượn: không đóng nhầm lượt mới', async () => {
    const [first, next] = [await reader(), await reader()];
    const barcode = await book();
    const key = randomUUID();
    await inA(() => loans.checkout({ patron: { id: first.id }, barcode, key: randomUUID() }, desk));
    const back = await inA(() => loans.checkin({ barcode, key }, desk));
    expect(back).toEqual({ returned: true, barcode, title: 'Nhan đề kín', daysLate: 0, fine: 0, hold: null });
    await inA(() => loans.checkout({ patron: { id: next.id }, barcode, key: randomUUID() }, desk));
    expect(await inA(() => loans.checkin({ barcode, key }, desk))).toEqual(back);
    const open = await admin.query('SELECT 1 FROM circulation.loan WHERE person_id = $1 AND returned_at IS NULL', [next.id]);
    expect(open.rowCount).toBe(1);
  });

  it('Lần bị từ chối không chiếm khoá; máy chỉ cho mượn sách của cơ sở đặt máy và được ghi nhật ký là máy', async () => {
    const me = await reader();
    const barcode = await book(second);
    const key = randomUUID();
    const kiosk = (libraryId: string): CirculationActor => ({ kind: 'machine', clientId: 'tram-1', libraryId });
    const input = { patron: { code: me.code }, barcode, key };
    expect(await refused(inA(() => loans.checkout(input, desk)))).toBe('wrong_library');
    expect(await refused(inA(() => loans.checkout(input, kiosk(main))))).toBe('wrong_library');
    expect(await inA(() => loans.check(input, kiosk(second)))).toMatchObject({ ok: true, code: null });
    const done = await inA(() => loans.checkout(input, kiosk(second)));
    const { rows } = await admin.query('SELECT actor_kind, actor_id, detail FROM platform.audit_log WHERE resource = $1', [`loan:${done.loanId}`]);
    expect(rows).toEqual([{ actor_kind: 'client', actor_id: null, detail: { client: 'machine:tram-1' } }]);
    const renewed = await inA(() => loans.renew({ ...input, key: randomUUID() }, kiosk(second)));
    expect(renewed).toMatchObject({ loanId: done.loanId, barcode });
    const stranger = await reader();
    expect(await refused(inA(() => loans.renew({ patron: { id: stranger.id }, barcode, key: randomUUID() }, kiosk(second))))).toBe('not_open');
  });

  it('Trường khác không thấy bạn đọc và sách', async () => {
    const me = await reader();
    const barcode = await book();
    await expect(inSchool(b, () => loans.checkout({ patron: { code: me.code }, barcode, key: randomUUID() }, desk))).rejects.toMatchObject({ status: 404 });
    expect(await inSchool(b, () => clearance.balance(me.code))).toBeNull();
    await expect(inSchool(b, () => ledger.post({ personId: me.id, kind: 'payment', amount: 1, externalRef: 'x' }))).rejects.toMatchObject({ status: 404 });
  });
});

describe('ClearancePort và LedgerPort', () => {
  it('Trả lời còn nợ hay không, không kèm tên sách; mã lạ thì null', async () => {
    const me = await reader();
    await inA(async () => loans.checkout({ patron: { id: me.id }, barcode: await book(), key: randomUUID() }, desk));
    await debt(me.id, 3000);
    const answer = await inA(() => clearance.balance(me.code));
    expect(answer).toMatchObject({ personCode: me.code, clear: false, openLoans: 1, balance: 3000 });
    expect(JSON.stringify(answer)).not.toContain('Nhan đề');
    expect(await inA(() => clearance.balance('KHONG-CO'))).toBeNull();
  });

  it('Cùng mã giao dịch thì một bút toán; không thu quá số nợ; mã đã dùng cho khoản khác thì từ chối', async () => {
    const [me, other] = [await reader(), await reader()];
    await debt(me.id, 5000);
    await debt(other.id, 5000);
    const externalRef = `bank:${randomUUID()}`;
    const post = (personId: string, amount: number) => inA(() => ledger.post({ personId, kind: 'payment', amount, externalRef }));
    expect(await refused(post(me.id, 6000))).toBe('over_balance');
    const results = await Promise.all([post(me.id, 2000), post(me.id, 2000), post(me.id, 2000)]);
    expect(results.filter((r) => !r.already)).toHaveLength(1);
    expect(new Set(results.map((r) => r.entry.id)).size).toBe(1);
    expect(results[0]).toMatchObject({ balance: 3000, entry: { amount: -2000, externalRef, kind: 'payment', personId: me.id } });
    expect(await refused(post(me.id, 1000))).toBe('receipt_used');
    expect(await refused(post(other.id, 2000))).toBe('receipt_used');
    expect(await eventsOf(`patrons/${me.id}`)).toEqual([
      { type: 'vn.edu.unilib.fee.settled.v1', data: { personId: me.id, personCode: me.code, kind: 'payment', amount: 2000 } },
    ]);
  });
});

describe('Nhắc hạn', () => {
  const run = (job: 'dueSoon' | 'overdue' | 'forget') => inA(() => app.get(LoanNotices)[job]());
  const dueIn = (loanId: string, days: number) =>
    admin.query(`UPDATE circulation.loan SET checked_out_at = now() - interval '30 days', due_at = now() + make_interval(days => $2) WHERE id = $1`, [loanId, days]);
  const notices = async (loanId: string) => (await eventsOf(`loans/${loanId}`)).filter(({ type }) => /due_soon|overdue/.test(type));

  it('Mỗi hạn trả nhắc sắp đến hạn một lần, quá hạn một lần; gia hạn thì nhắc lại', async () => {
    const me = await reader();
    const { loanId } = await inA(async () => loans.checkout({ patron: { id: me.id }, barcode: await book(), key: randomUUID() }, desk));
    await run('dueSoon');
    expect(await notices(loanId)).toEqual([]); // còn 14 ngày
    await dueIn(loanId, 2);
    await run('dueSoon');
    await run('dueSoon');
    expect(await notices(loanId)).toEqual([{
      type: 'vn.edu.unilib.loan.due_soon.v1',
      data: { personId: me.id, personCode: me.code, loanId, dueAt: expect.any(String), daysLeft: 2 },
    }]);
    await dueIn(loanId, -3);
    await run('overdue');
    await run('overdue');
    await run('dueSoon');
    expect((await notices(loanId)).slice(1)).toEqual([{
      type: 'vn.edu.unilib.loan.overdue.v1',
      data: { personId: me.id, personCode: me.code, loanId, dueAt: expect.any(String), daysOverdue: 3 },
    }]);
    await dueIn(loanId, 1);
    await run('dueSoon');
    expect(await notices(loanId)).toHaveLength(3);
  });

  it('Luật đặt 0 ngày thì không nhắc; dọn khoá idempotency quá 7 ngày và yêu cầu ghi đè quá 30 ngày', async () => {
    const me = await reader();
    const key = randomUUID();
    const { loanId } = await inA(async () => loans.checkout({ patron: { id: me.id }, barcode: await book(), key }, desk));
    await admin.query(`UPDATE circulation.loan SET rule_snapshot = rule_snapshot || '{"remindDays": 0}' WHERE id = $1`, [loanId]);
    await dueIn(loanId, 1);
    await run('dueSoon');
    expect(await notices(loanId)).toEqual([]);
    const kept = async () => (await admin.query('SELECT 1 FROM platform.idempotency_key WHERE key = $1', [key])).rowCount;
    await run('forget');
    expect(await kept()).toBe(1);
    await admin.query(`UPDATE platform.idempotency_key SET created_at = now() - interval '8 days' WHERE key = $1`, [key]);
    await admin.query(
      `INSERT INTO circulation.override (tenant_id, person_id, item_id, blocks, reason, requested_by, requested_at)
       SELECT tenant_id, person_id, item_id, '{has_debt}', 'cũ', person_id, now() - interval '31 days' FROM circulation.loan WHERE id = $1`,
      [loanId],
    );
    await run('forget');
    expect(await kept()).toBe(0);
    expect((await admin.query('SELECT 1 FROM circulation.override WHERE person_id = $1', [me.id])).rowCount).toBe(0);
  });
});
