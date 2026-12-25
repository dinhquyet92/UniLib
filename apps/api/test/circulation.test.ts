import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Desk, fineFor, pickRule, type Rule, SUGGESTED_RULES } from '../src/modules/circulation/public.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

type Method = 'GET' | 'POST' | 'PUT';
interface User {
  readonly school: School;
  readonly token: string;
  readonly personId: string;
  readonly code: string;
}

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let main: string; // cơ sở chính của trường A
let second: string; // cơ sở 2 của trường A
let desk: User; // quầy cơ sở chính
let branchDesk: User; // quầy cơ sở 2
let manager: User; // quản lý mượn trả toàn trường
let otherDesk: User; // quầy của trường B

async function makeUser(
  school: School,
  client: string,
  { grants = [], kind = 'undergraduate' as string | null, status = 'active' }: { grants?: { role: string; library?: string }[]; kind?: string | null; status?: string } = {},
): Promise<User> {
  const sub = randomUUID();
  const code = `SV${sub.slice(0, 8)}`;
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name, status) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [school.id, code, sub, `Người ${sub.slice(0, 4)}`, status],
  );
  const personId: string = rows[0].id;
  if (kind) {
    await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, $3, '[2020-01-01,2100-01-01)')`, [school.id, personId, kind]);
  }
  for (const { role, library } of grants) {
    await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role, library_id) VALUES ($1, $2, $3, $4)', [school.id, personId, role, library ?? null]);
  }
  return { school, token: await idp.accessToken(sub, client), personId, code };
}
const reader = (school: School = a, options: Parameters<typeof makeUser>[2] = {}) =>
  makeUser(school, school === a ? 'a-web' : 'b-web', options);

/** Một tài liệu công khai mới với các bản in đã cho. Trả về mã vạch theo thứ tự. */
async function book(school: School, copies: { library: string; loanType?: string; condition?: string }[]) {
  const { rows } = await admin.query(
    `INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, 'book', $2, 'public', now()) RETURNING id`,
    [school.id, `Sách ${randomUUID().slice(0, 6)}`],
  );
  const instanceId: string = rows[0].id;
  const barcodes: string[] = [];
  for (const copy of copies) {
    const barcode = `BC-${randomUUID().slice(0, 12)}`;
    await admin.query(
      `INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode, loan_type, condition) VALUES ($1, $2, $3, $4, $5, $6)`,
      [school.id, instanceId, copy.library, barcode, copy.loanType ?? 'standard', copy.condition ?? 'normal'],
    );
    barcodes.push(barcode);
  }
  return { instanceId, barcodes };
}

async function call(user: User, method: Method, path: string, body?: object) {
  const reply = await app.inject({
    method,
    url: `/v1/${path}`,
    headers: { host: user.school.host, authorization: `Bearer ${user.token}` },
    ...(body && { payload: body }),
  });
  return { status: reply.statusCode, body: /json/.test(String(reply.headers['content-type'])) ? reply.json() : null, text: reply.body };
}
const lend = (user: User, patron: User, barcode: string) => call(user, 'POST', 'circulation/checkouts', { personId: patron.personId, barcode });
const giveBack = (user: User, barcode: string) => call(user, 'POST', 'circulation/checkins', { barcode });
const patronOf = async (patron: User) => (await call(desk, 'GET', `circulation/patrons/${patron.personId}`)).body;
const backdate = (barcode: string, days: number) =>
  admin.query(
    `UPDATE circulation.loan SET checked_out_at = now() - make_interval(days => $2 + 14), due_at = now() - make_interval(days => $2)
      WHERE item_id = (SELECT id FROM catalog.item WHERE barcode = $1) AND returned_at IS NULL`,
    [barcode, days],
  );
const debt = (school: School, patron: User, amount: number) =>
  admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES ($1, $2, 'fine', $3)`, [school.id, patron.personId, amount]);

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  a = await createSchool(admin, 'mta');
  b = await createSchool(admin, 'mtb');
  idp = await TestIdp.start({});
  for (const [school, prefix] of [[a, 'a'], [b, 'b']] as const) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id,
      { issuer: idp.issuer, web_client_id: `${prefix}-web`, admin_client_id: `${prefix}-admin`, code_claim: 'student_code' },
    ]);
  }
  main = (await admin.query('SELECT id FROM iam.library WHERE tenant_id = $1', [a.id])).rows[0].id;
  second = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS2', '{"vi":"Cơ sở 2"}') RETURNING id`, [a.id])).rows[0].id;
  desk = await makeUser(a, 'a-admin', { grants: [{ role: 'circulation_desk', library: main }], kind: 'staff' });
  branchDesk = await makeUser(a, 'a-admin', { grants: [{ role: 'circulation_desk', library: second }], kind: 'staff' });
  manager = await makeUser(a, 'a-admin', { grants: [{ role: 'circulation_manager' }], kind: 'staff' });
  otherDesk = await makeUser(b, 'b-admin', { grants: [{ role: 'circulation_manager' }], kind: 'staff' });
  process.env.DATABASE_URL = inject('appUrl');
  process.env.DATABASE_POOL_MAX = '12';
  process.env.ALLOW_HTTP = '1';
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  // Trường A dùng bộ luật đề xuất; trường B chưa có luật nào.
  const saved = await call(manager, 'PUT', 'circulation/rules', { rules: SUGGESTED_RULES.map((rule) => ({ ...rule, libraryId: null })) });
  expect(saved.status, saved.text).toBe(200);
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Luật mượn', () => {
  const base: Rule = {
    libraryId: null, affiliation: null, loanType: null, priority: 1, maxLoans: 5, loanDays: 14, maxRenewals: 2,
    finePerDay: 2000, fineCap: 100_000, maxHolds: 5, holdPickupDays: 3, maxDebt: 0, lostFee: 0, remindDays: 2,
  };

  it('Chọn dòng có priority lớn nhất, hoà thì dòng cụ thể hơn; nhiều nhóm thì lấy luật rộng nhất', () => {
    const rules: Rule[] = [
      base,
      { ...base, affiliation: 'lecturer', priority: 5, maxLoans: 15, loanDays: 60 },
      { ...base, affiliation: 'postgraduate', priority: 5, maxLoans: 10, loanDays: 30 },
      { ...base, loanType: 'reference', priority: 9, maxLoans: 0 },
      { ...base, libraryId: 'L2', priority: 1, maxLoans: 2 },
    ];
    expect(pickRule(rules, { libraryId: 'L1', affiliations: ['undergraduate'], loanType: 'standard' })?.maxLoans).toBe(5);
    expect(pickRule(rules, { libraryId: 'L2', affiliations: ['undergraduate'], loanType: 'standard' })?.maxLoans).toBe(2);
    expect(pickRule(rules, { libraryId: 'L1', affiliations: ['postgraduate', 'lecturer'], loanType: 'standard' })?.loanDays).toBe(60);
    expect(pickRule(rules, { libraryId: 'L1', affiliations: ['lecturer'], loanType: 'reference' })?.maxLoans).toBe(0);
    expect(pickRule(rules, { libraryId: 'L1', affiliations: [], loanType: 'standard' })).toBeNull();
    expect(pickRule([{ ...base, affiliation: 'staff' }], { libraryId: 'L1', affiliations: ['undergraduate'], loanType: 'standard' })).toBeNull();
  });

  it('Phạt theo ngày, không quá trần', () => {
    expect(fineFor(0, base)).toBe(0);
    expect(fineFor(3, base)).toBe(6000);
    expect(fineFor(400, base)).toBe(100_000);
    expect(fineFor(400, { finePerDay: 1000, fineCap: null })).toBe(400_000);
  });

  it('Chỉ quản lý sửa được luật; luật sai bị từ chối từng mục; đổi luật không đổi lượt đang mở', async () => {
    expect((await call(desk, 'PUT', 'circulation/rules', { rules: [] })).status).toBe(403);
    const bad = await call(manager, 'PUT', 'circulation/rules', { rules: [{ ...base, priority: -1, fineCap: 1000, affiliation: 'x', libraryId: randomUUID() }] });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.fields).sort()).toEqual(['rules.0.affiliation', 'rules.0.fineCap', 'rules.0.priority']);
    const stranger = await call(manager, 'PUT', 'circulation/rules', { rules: [{ ...base, libraryId: randomUUID() }] });
    expect(stranger.body.fields).toEqual({ 'rules.0.libraryId': 'Không có cơ sở này' });
    expect((await call(desk, 'GET', 'circulation/rules')).body).toHaveLength(SUGGESTED_RULES.length); // không lưu dở

    const patron = await reader();
    const { barcodes: [code] } = await book(a, [{ library: main }]);
    const before = (await lend(desk, patron, code!)).body.loan;
    const rules = (await call(desk, 'GET', 'circulation/rules')).body as Rule[];
    const shorter = rules.map(({ id: _, ...rule }) => (rule.affiliation === null && rule.loanType === null ? { ...rule, loanDays: 1, finePerDay: 9000, fineCap: 9000 } : rule));
    expect((await call(manager, 'PUT', 'circulation/rules', { rules: shorter })).status).toBe(200);
    const after = (await patronOf(patron)).loans[0];
    expect(after).toMatchObject({ dueAt: before.dueAt, finePerDay: 2000 });
    expect((await call(manager, 'PUT', 'circulation/rules', { rules: SUGGESTED_RULES.map((r) => ({ ...r, libraryId: null })) })).status).toBe(200);
  });

  it('Công cụ "thử" cho biết kết quả mà không ghi gì', async () => {
    const patron = await reader(a, { kind: 'lecturer' });
    const { barcodes: [code, ref] } = await book(a, [{ library: main }, { library: main, loanType: 'reference' }]);
    const tried = (await call(desk, 'GET', `circulation/rules/try?personId=${patron.personId}&barcode=${code}`)).body;
    expect(tried).toMatchObject({ ok: true, rule: { loanDays: 60, maxLoans: 15 } });
    expect((await call(desk, 'GET', `circulation/rules/try?personId=${patron.personId}&barcode=${ref}`)).body).toMatchObject({ ok: false, code: 'not_loanable' });
    expect((await patronOf(patron)).loans).toEqual([]);
  });
});

describe('Ai được vào', () => {
  it('Mọi địa chỉ của quầy: bạn đọc, biên mục viên, quản trị, ứng dụng bạn đọc, token sai, trường khác đều bị chặn', async () => {
    const plain = await reader();
    const cataloger = await makeUser(a, 'a-admin', { grants: [{ role: 'cataloger' }] });
    const admins = await Promise.all(['admin', 'tenant_admin', 'platform_admin', 'support'].map((role) => makeUser(a, 'a-admin', { grants: [{ role }] })));
    const fromWeb = { ...manager, token: await idp.accessToken((await admin.query('SELECT idp_subject FROM iam.person WHERE id = $1', [manager.personId])).rows[0].idp_subject, 'a-web') };
    const id = randomUUID();
    const routes: [Method, string][] = [
      ['GET', 'libraries'], ['GET', 'patrons?q=ab'], ['GET', `patrons/${id}`], ['GET', `patrons/${id}/clearance`],
      ['POST', `patrons/${id}/payments`], ['POST', `patrons/${id}/waivers`], ['POST', 'checkouts'], ['POST', 'checkouts/quick'],
      ['POST', 'checkins'], ['POST', `loans/${id}/renew`], ['POST', `loans/${id}/lost`], ['GET', `holds?libraryId=${main}`],
      ['POST', 'holds'], ['POST', `holds/${id}/cancel`], ['GET', 'offline'], ['GET', 'rules'], ['PUT', 'rules'], ['GET', 'rules/try'],
    ];
    for (const [method, path] of routes) {
      for (const user of [plain, cataloger, fromWeb, ...admins]) expect((await call(user, method, `circulation/${path}`)).status, `${method} ${path}`).toBe(403);
      expect((await call({ ...desk, token: 'a.b.c' }, method, `circulation/${path}`)).status).toBe(401);
      expect((await call({ ...otherDesk, school: a }, method, `circulation/${path}`)).status, `token trường B: ${path}`).toBe(401);
    }
  });

  it('Trường B không thấy, không mượn trả được gì của trường A dù biết mã', async () => {
    const patron = await reader();
    const { barcodes: [code], instanceId } = await book(a, [{ library: main }]);
    const loan = (await lend(desk, patron, code!)).body.loan;
    await debt(a, patron, 5000);
    expect((await call(otherDesk, 'GET', `circulation/patrons/${patron.personId}`)).status).toBe(404);
    expect((await call(otherDesk, 'GET', `circulation/patrons?q=${patron.code}`)).body).toEqual([]);
    expect((await call(otherDesk, 'GET', `circulation/patrons/${patron.personId}/clearance`)).status).toBe(404);
    expect((await call(otherDesk, 'POST', `circulation/patrons/${patron.personId}/payments`, { amount: 5000, receipt: 'X' })).status).toBe(404);
    expect((await giveBack(otherDesk, code!)).status).toBe(404);
    expect((await call(otherDesk, 'POST', `circulation/loans/${loan.id}/renew`)).status).toBe(404);
    expect((await call(otherDesk, 'POST', `circulation/loans/${loan.id}/lost`, { amount: 1 })).status).toBe(404);
    const own = await reader(b);
    expect((await call(otherDesk, 'POST', 'circulation/checkouts', { personId: own.personId, barcode: code })).status).toBe(404);
    expect((await call(otherDesk, 'POST', 'circulation/checkouts', { personId: patron.personId, barcode: b.instanceId })).status).toBe(404);
    expect((await call(own, 'POST', 'me/holds', { instanceId, libraryId: main })).status).toBe(404);
    expect((await patronOf(patron))).toMatchObject({ balance: 5000, loans: [{ id: loan.id }] });
  });

  it('Thủ thư một cơ sở chỉ cho mượn sách của cơ sở mình, nhưng nhận trả mọi cuốn', async () => {
    const patron = await reader();
    const { barcodes: [atMain, atSecond] } = await book(a, [{ library: main }, { library: second }]);
    expect((await lend(branchDesk, patron, atMain!)).body.code).toBe('wrong_library');
    expect((await lend(branchDesk, patron, atSecond!)).status).toBe(201);
    expect((await lend(desk, patron, atMain!)).status).toBe(201);
    expect((await giveBack(branchDesk, atMain!)).body).toMatchObject({ returned: true });
    expect((await call(branchDesk, 'GET', 'circulation/libraries')).body.map(({ code, desk: d }: { code: string; desk: boolean }) => [code, d]))
      .toEqual([['CS2', true], ['MAIN', false]]);
    expect((await call(branchDesk, 'GET', `circulation/holds?libraryId=${main}`)).status).toBe(403);
  });
});

describe('Mất mạng ở quầy', () => {
  it('Trình duyệt hỏi được cờ của trường mình và đúng người đang đăng nhập', async () => {
    expect((await call(desk, 'GET', 'circulation/offline')).body).toEqual({ enabled: false, staffId: desk.personId });
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'offline_desk', true)`, [a.id]);
    expect((await call(branchDesk, 'GET', 'circulation/offline')).body).toEqual({ enabled: true, staffId: branchDesk.personId });
    expect((await call(otherDesk, 'GET', 'circulation/offline')).body.enabled).toBe(false);
  });
});

describe('Mượn', () => {
  it('Cho mượn đúng luật: hạn 23:59:59 giờ cơ sở sau 14 ngày; quét lại cuốn đang mượn không tạo lượt mới', async () => {
    const patron = await reader();
    const { barcodes: [code] } = await book(a, [{ library: main }]);
    const first = await lend(desk, patron, code!);
    expect(first.status, first.text).toBe(201);
    const due = new Date(first.body.loan.dueAt);
    const local = new Date(due.getTime() + 7 * 3_600_000); // Asia/Ho_Chi_Minh
    expect(local.toISOString().slice(11, 19)).toBe('23:59:59');
    const today = new Date(Date.now() + 7 * 3_600_000);
    const days = Math.round((Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) / 86_400_000);
    expect(days).toBe(14);
    const again = await lend(desk, patron, code!);
    expect(again.body).toMatchObject({ already: true, loan: { id: first.body.loan.id } });
    const { rows } = await admin.query(`SELECT rule_snapshot FROM circulation.loan WHERE id = $1`, [first.body.loan.id]);
    expect(rows[0].rule_snapshot).toMatchObject({ loanDays: 14, maxLoans: 5, finePerDay: 2000 });
    const { rows: events } = await admin.query(`SELECT type, data FROM platform.outbox WHERE subject = $1`, [`loans/${first.body.loan.id}`]);
    expect(events).toEqual([{ type: 'vn.edu.unilib.loan.created.v1', data: expect.not.objectContaining({ title: expect.anything() }) }]);
  });

  it('Mỗi lý do từ chối có mã riêng', async () => {
    const { barcodes: codes } = await book(a, [
      { library: main }, { library: main }, { library: main }, { library: main, loanType: 'reference' }, { library: main, condition: 'repair' },
    ]);
    const [c1, c2, c3, ref, broken] = codes as [string, string, string, string, string];
    const expectCode = async (patron: User, barcode: string, code: string) => {
      const reply = await lend(desk, patron, barcode);
      expect(reply.body?.code, `${code}: ${reply.text}`).toBe(code);
    };
    await expectCode(await reader(a, { status: 'suspended' }), c1, 'patron_inactive');
    await expectCode(await reader(a, { kind: null }), c1, 'no_affiliation');
    const indebted = await reader();
    await debt(a, indebted, 1000);
    await expectCode(indebted, c1, 'has_debt');
    await expectCode(await reader(), ref, 'not_loanable');
    await expectCode(await reader(), broken, 'not_loanable');
    expect((await lend(desk, await reader(), 'KHONG-CO')).body.code).toBe('unknown_barcode');

    const late = await reader();
    expect((await lend(desk, late, c1)).status).toBe(201);
    await backdate(c1, 3);
    await expectCode(late, c2, 'has_overdue');
    await expectCode(await reader(), c1, 'already_on_loan');

    const busy = await reader();
    await admin.query(`UPDATE circulation.rule SET max_loans = 1 WHERE tenant_id = $1 AND affiliation IS NULL AND loan_type IS NULL`, [a.id]);
    try {
      expect((await lend(desk, busy, c2)).status).toBe(201);
      await expectCode(busy, c3, 'limit_reached');
    } finally {
      await admin.query(`UPDATE circulation.rule SET max_loans = 5 WHERE tenant_id = $1 AND affiliation IS NULL AND loan_type IS NULL`, [a.id]);
    }
    const guest = await reader(a, { kind: 'alumni' });
    await admin.query(`UPDATE circulation.rule SET affiliation = 'undergraduate' WHERE tenant_id = $1 AND affiliation IS NULL AND loan_type IS NULL`, [a.id]);
    try {
      await expectCode(guest, c3, 'no_rule');
    } finally {
      await admin.query(`UPDATE circulation.rule SET affiliation = NULL WHERE tenant_id = $1 AND affiliation = 'undergraduate'`, [a.id]);
    }
    const blocked = await patronOf(late);
    expect(blocked.blocks.map(({ code }: { code: string }) => code)).toEqual(['has_overdue']);
  });

  it('20 yêu cầu cùng lúc cho một bạn đọc hạn mức 3: đúng 3 lượt; 10 quầy cùng một cuốn: đúng 1 lượt', async () => {
    await admin.query(`UPDATE circulation.rule SET max_loans = 3 WHERE tenant_id = $1 AND affiliation IS NULL AND loan_type IS NULL`, [a.id]);
    try {
      const patron = await reader();
      const { barcodes } = await book(a, Array.from({ length: 20 }, () => ({ library: main })));
      const replies = await Promise.all(barcodes.map((code) => lend(desk, patron, code)));
      expect(replies.filter((r) => r.status === 201)).toHaveLength(3);
      expect(new Set(replies.filter((r) => r.status !== 201).map((r) => r.body.code))).toEqual(new Set(['limit_reached']));

      const { barcodes: [one] } = await book(a, [{ library: main }]);
      const people = await Promise.all(Array.from({ length: 10 }, () => reader()));
      const race = await Promise.all(people.map((person) => lend(desk, person, one!)));
      expect(race.filter((r) => r.status === 201)).toHaveLength(1);
      expect(new Set(race.filter((r) => r.status !== 201).map((r) => r.body?.code))).toEqual(new Set(['already_on_loan']));
      const { rows } = await admin.query(`SELECT count(*)::int AS n FROM circulation.loan WHERE item_id = (SELECT id FROM catalog.item WHERE barcode = $1)`, [one]);
      expect(rows[0].n).toBe(1);
    } finally {
      await admin.query(`UPDATE circulation.rule SET max_loans = 5 WHERE tenant_id = $1 AND affiliation IS NULL AND loan_type IS NULL`, [a.id]);
    }
  });

  it('Biên mục khi mượn: tạo biểu ghi nháp, bản in, lượt mượn cùng lúc; bạn đọc bị chặn thì không tạo gì', async () => {
    const patron = await reader();
    const barcode = `MOI-${randomUUID().slice(0, 8)}`;
    const body = { personId: patron.personId, libraryId: main, barcode, title: '  Giáo trình   nội bộ ', author: 'Khoa Toán', year: 2024 };
    expect((await call(desk, 'POST', 'circulation/checkouts/quick', { ...body, title: '' })).status).toBe(422);
    expect((await call(branchDesk, 'POST', 'circulation/checkouts/quick', body)).status).toBe(403);
    const indebted = await reader();
    await debt(a, indebted, 500);
    expect((await call(desk, 'POST', 'circulation/checkouts/quick', { ...body, personId: indebted.personId })).body.code).toBe('has_debt');
    expect((await admin.query('SELECT 1 FROM catalog.item WHERE barcode = $1', [barcode])).rows).toHaveLength(0);
    const made = await call(desk, 'POST', 'circulation/checkouts/quick', body);
    expect(made.status, made.text).toBe(201);
    expect(made.body).toMatchObject({ quick: true, loan: { title: 'Giáo trình nội bộ', barcode } });
    const { rows } = await admin.query(
      `SELECT c.visibility, c.extra, c.published_year FROM catalog.instance c JOIN catalog.item i ON (i.tenant_id, i.instance_id) = (c.tenant_id, c.id) WHERE i.barcode = $1`,
      [barcode],
    );
    expect(rows[0]).toEqual({ visibility: 'staff', extra: { quick: true }, published_year: 2024 });
    expect((await call(desk, 'POST', 'circulation/checkouts/quick', body)).status).toBe(409); // mã vạch đã dùng
  });
});

describe('Trả, phạt, gia hạn, mất', () => {
  it('Trả quá hạn ghi đúng một dòng phạt, không quá trần; trả lại lần nữa không phạt thêm', async () => {
    const patron = await reader();
    const { barcodes: [code, long] } = await book(a, [{ library: main }, { library: main }]);
    await lend(desk, patron, code!);
    await backdate(code!, 5);
    const back = await giveBack(desk, code!);
    expect(back.body).toMatchObject({ returned: true, daysLate: 5, fine: 10_000, borrower: expect.any(String), hold: null });
    expect((await giveBack(desk, code!)).body).toMatchObject({ returned: false });
    await lend(desk, patron, long!).then((r) => expect(r.body.code).toBe('has_debt'));
    const { rows } = await admin.query(`SELECT kind, amount FROM circulation.ledger WHERE person_id = $1`, [patron.personId]);
    expect(rows).toEqual([{ kind: 'fine', amount: '10000' }]);

    const other = await reader();
    await lend(desk, other, long!);
    await backdate(long!, 200);
    expect((await giveBack(desk, long!)).body).toMatchObject({ daysLate: 200, fine: 100_000 });
    expect((await giveBack(desk, 'KHONG-CO')).status).toBe(404);
  });

  it('Gia hạn: tính từ hôm nay, hết lượt thì thôi, quá hạn không gia hạn được', async () => {
    const patron = await reader();
    const { barcodes: [code, late] } = await book(a, [{ library: main }, { library: main }]);
    const loan = (await lend(desk, patron, code!)).body.loan;
    await admin.query(`UPDATE circulation.loan SET due_at = due_at - interval '10 days' WHERE id = $1`, [loan.id]);
    const renewed = await call(desk, 'POST', `circulation/loans/${loan.id}/renew`);
    expect(renewed.status, renewed.text).toBe(200);
    expect(renewed.body).toMatchObject({ renewals: 1, dueAt: loan.dueAt });
    expect((await call(desk, 'POST', `circulation/loans/${loan.id}/renew`)).body.renewals).toBe(2);
    expect((await call(desk, 'POST', `circulation/loans/${loan.id}/renew`)).body.code).toBe('no_renewals_left');
    const other = await reader();
    const overdue = (await lend(desk, other, late!)).body.loan;
    await backdate(late!, 1);
    expect((await call(desk, 'POST', `circulation/loans/${overdue.id}/renew`)).body.code).toBe('overdue');
    expect((await call(branchDesk, 'POST', `circulation/loans/${loan.id}/renew`)).body.code).toBe('wrong_library');
  });

  it('Báo mất: đóng lượt, ghi phí mất và phạt tới hôm đó, bản in thành "mất"', async () => {
    const patron = await reader();
    const { barcodes: [code] } = await book(a, [{ library: main }]);
    const loan = (await lend(desk, patron, code!)).body.loan;
    await backdate(code!, 2);
    expect((await call(desk, 'POST', `circulation/loans/${loan.id}/lost`, { amount: -1 })).status).toBe(422);
    const lost = await call(desk, 'POST', `circulation/loans/${loan.id}/lost`, { amount: 150_000 });
    expect(lost.body, lost.text).toEqual({ fine: 4000, lostFee: 150_000, balance: 154_000 });
    const { rows } = await admin.query(
      `SELECT o.outcome, i.condition FROM circulation.loan o JOIN catalog.item i ON (i.tenant_id, i.id) = (o.tenant_id, o.item_id) WHERE o.id = $1`,
      [loan.id],
    );
    expect(rows[0]).toEqual({ outcome: 'lost', condition: 'lost' });
    expect((await call(desk, 'POST', `circulation/loans/${loan.id}/lost`, { amount: 1 })).status).toBe(404);
    expect((await lend(desk, await reader(), code!)).body.code).toBe('not_loanable');
  });
});

describe('Đặt trước', () => {
  it('Hàng đợi công bằng theo cơ sở nhận; người khác không mượn được cuốn đang giữ; quá hạn lấy thì sang người kế tiếp', async () => {
    const [holder, first, secondReader, third] = await Promise.all([reader(), reader(), reader(), reader()]);
    const { instanceId, barcodes: [code] } = await book(a, [{ library: main }]);
    const place = (user: User) => call(user, 'POST', 'me/holds', { instanceId, libraryId: main });
    expect((await place(first)).body.code).toBe('available'); // còn trên kệ thì đến mượn
    await lend(desk, holder, code!);
    expect((await place(holder)).body.code).toBe('already_borrowed');
    expect((await place(first)).status).toBe(201);
    expect((await place(first)).body.code).toBe('already_held');
    expect((await call(desk, 'POST', 'circulation/holds', { personId: secondReader.personId, instanceId, libraryId: main })).status).toBe(201);
    expect((await call(third, 'POST', 'me/holds', { instanceId, libraryId: second })).body.code).toBe('no_copies');
    expect((await call(third, 'GET', 'me/circulation')).body.holds).toEqual([]);
    const mine = (await call(secondReader, 'GET', 'me/circulation')).body;
    expect(mine.holds).toMatchObject([{ state: 'waiting', position: 2 }]);

    const loanId = (await patronOf(holder)).loans[0].id;
    expect((await call(holder, 'POST', `me/loans/${loanId}/renew`)).body.code).toBe('on_hold');
    const back = (await giveBack(desk, code!)).body;
    expect(back.hold).toMatchObject({ code: first.code });
    const ready = (await call(first, 'GET', 'me/circulation')).body.holds[0];
    expect(ready).toMatchObject({ state: 'ready' });
    expect(new Date(new Date(ready.pickupUntil).getTime() + 7 * 3_600_000).toISOString().slice(11, 19)).toBe('23:59:59');
    expect((await call(desk, 'GET', `circulation/holds?libraryId=${main}`)).body).toMatchObject([{ code: first.code, barcode: code }]);
    expect((await lend(desk, third, code!)).body.code).toBe('held_for_other');

    // Quá hạn lấy: việc nền chuyển cho người kế tiếp.
    await admin.query(`UPDATE circulation.hold SET pickup_until = now() - interval '1 minute' WHERE person_id = $1`, [first.personId]);
    const tenants = app.get(TenantContext);
    expect(await tenants.run({ id: a.id, slug: a.slug }, () => app.get(Desk).expireHolds())).toBe(1);
    expect((await call(first, 'GET', 'me/circulation')).body.holds).toEqual([]);
    expect((await call(secondReader, 'GET', 'me/circulation')).body.holds).toMatchObject([{ state: 'ready' }]);
    const borrowed = await lend(desk, secondReader, code!);
    expect(borrowed.status, borrowed.text).toBe(201);
    expect((await admin.query(`SELECT state FROM circulation.hold WHERE person_id = $1`, [secondReader.personId])).rows).toEqual([{ state: 'fulfilled' }]);
  });

  it('Huỷ đặt trước đang giữ thì cuốn chuyển cho người kế tiếp; bạn đọc không huỷ được của người khác', async () => {
    const [holder, first, next] = await Promise.all([reader(), reader(), reader()]);
    const { instanceId, barcodes: [code] } = await book(a, [{ library: main }]);
    await lend(desk, holder, code!);
    const hold = (await call(first, 'POST', 'me/holds', { instanceId, libraryId: main })).body;
    await call(next, 'POST', 'me/holds', { instanceId, libraryId: main });
    await giveBack(desk, code!);
    expect((await call(next, 'POST', `me/holds/${hold.id}/cancel`)).status).toBe(404);
    expect((await call(first, 'POST', `me/holds/${hold.id}/cancel`)).body).toEqual({ cancelled: true });
    expect((await call(first, 'POST', `me/holds/${hold.id}/cancel`)).body.code).toBe('not_open');
    expect((await call(next, 'GET', 'me/circulation')).body.holds).toMatchObject([{ state: 'ready' }]);
  });

  it('Trang tài liệu biết cơ sở nào đặt trước được, không lộ ai đang mượn', async () => {
    const { instanceId, barcodes: [code] } = await book(a, [{ library: main }, { library: second, loanType: 'reference' }]);
    const options = (id: string) => app.inject({ url: `/v1/instances/${id}/hold-options`, headers: { host: a.host } });
    expect((await options(instanceId)).json()).toEqual([{ id: main, name: { vi: 'x' }, copies: 1, available: 1, canHold: false }]);
    await lend(desk, await reader(), code!);
    expect((await options(instanceId)).json()).toMatchObject([{ available: 0, canHold: true }]);
    expect((await options(randomUUID())).statusCode).toBe(404);
    expect(JSON.stringify((await options(instanceId)).json())).not.toMatch(/person|fullName|code/);
  });
});

describe('Phí và xác nhận không nợ', () => {
  it('Thu tại quầy có biên lai, không vượt số nợ, gửi lại không ghi hai lần; miễn giảm cần quản lý và lý do', async () => {
    const patron = await reader();
    await debt(a, patron, 30_000);
    const pay = (user: User, amount: unknown, receipt: unknown) => call(user, 'POST', `circulation/patrons/${patron.personId}/payments`, { amount, receipt });
    const receipt = `BL-${randomUUID().slice(0, 8)}`;
    expect((await pay(desk, 40_000, receipt)).body.code).toBe('over_balance');
    expect((await pay(desk, 10_000, '')).status).toBe(422);
    expect((await pay(desk, 1.5, receipt)).status).toBe(422);
    expect((await pay(desk, 10_000, receipt)).body).toEqual({ already: false, balance: 20_000 });
    expect((await pay(desk, 10_000, receipt)).body).toEqual({ already: true, balance: 20_000 });
    expect((await pay(desk, 5_000, receipt)).body.code).toBe('receipt_used');
    const waive = (user: User, body: object) => call(user, 'POST', `circulation/patrons/${patron.personId}/waivers`, body);
    expect((await waive(desk, { amount: 5000, note: 'Ốm' })).status).toBe(403);
    expect((await waive(manager, { amount: 5000 })).status).toBe(422);
    expect((await waive(manager, { amount: 5000, note: 'Nằm viện, có giấy' })).body).toEqual({ balance: 15_000 });
    const view = await patronOf(patron);
    expect(view.ledger.map(({ kind, amount }: { kind: string; amount: number }) => [kind, amount])).toEqual([['waiver', -5000], ['payment', -10_000], ['fine', 30_000]]);
    expect(view.ledger[0].note).toBe('Nằm viện, có giấy');
  });

  it('Không nợ khi và chỉ khi không còn sách và số dư bằng 0; kết quả không có tên sách', async () => {
    const patron = await reader();
    const { barcodes: [code] } = await book(a, [{ library: main }]);
    const clearance = async () => (await call(desk, 'GET', `circulation/patrons/${patron.personId}/clearance`)).body;
    expect(await clearance()).toMatchObject({ clear: true, openLoans: 0, balance: 0, person: { code: patron.code } });
    await lend(desk, patron, code!);
    expect(await clearance()).toMatchObject({ clear: false, openLoans: 1 });
    await backdate(code!, 1);
    await giveBack(desk, code!);
    expect(await clearance()).toMatchObject({ clear: false, openLoans: 0, balance: 2000 });
    await call(desk, 'POST', `circulation/patrons/${patron.personId}/payments`, { amount: 2000, receipt: `BL-${randomUUID()}` });
    const done = await clearance();
    expect(done).toMatchObject({ clear: true });
    expect(JSON.stringify(done)).not.toMatch(/Sách/);
  });

  it('Lượt đã trả quá 90 ngày của người hết nợ thì bỏ liên kết tới người; còn nợ thì giữ', async () => {
    const [clean, owing] = await Promise.all([reader(), reader()]);
    const { barcodes: [c1, c2] } = await book(a, [{ library: main }, { library: main }]);
    await lend(desk, clean, c1!);
    await lend(desk, owing, c2!);
    await giveBack(desk, c1!);
    await giveBack(desk, c2!);
    await debt(a, owing, 1000);
    await admin.query(`UPDATE circulation.loan SET checked_out_at = now() - interval '120 days', returned_at = now() - interval '100 days' WHERE person_id = ANY ($1)`, [[clean.personId, owing.personId]]);
    const tenants = app.get(TenantContext);
    while ((await tenants.run({ id: a.id, slug: a.slug }, () => app.get(Desk).anonymize())) > 0);
    const left = await admin.query(`SELECT person_id FROM circulation.loan WHERE person_id = ANY ($1)`, [[clean.personId, owing.personId]]);
    expect(left.rows).toEqual([{ person_id: owing.personId }]);
  });
});

describe('Lịch nghỉ', () => {
  /** Ngày theo giờ cơ sở, cách hôm nay `days` ngày. */
  const local = (days: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(Date.now() + days * 86_400_000);
  const dayOf = (at: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(at));
  let closed: string; // cơ sở riêng, để ngày nghỉ không làm lệch bài thử khác
  beforeAll(async () => {
    closed = (await admin.query(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'CS3', '{"vi":"Cơ sở 3"}') RETURNING id`, [a.id])).rows[0].id;
  });
  const close = (from: number, to = from, user = manager) =>
    call(user, 'POST', 'circulation/calendar', { libraryId: closed, from: local(from), to: local(to), note: 'Nghỉ lễ' });

  it('Hạn trả rơi vào ngày nghỉ thì lùi sang ngày mở cửa, cả lượt đang mượn; ngày nghỉ không tính phạt', async () => {
    const [early, late, third] = await Promise.all([reader(), reader(), reader()]);
    const { barcodes: [c1, c2, c3] } = await book(a, [{ library: closed }, { library: closed }, { library: closed }]);
    expect(dayOf((await lend(manager, early, c1!)).body.loan.dueAt)).toBe(local(14));
    expect((await close(14, 15, desk)).status).toBe(403);
    expect((await close(14, 15)).body).toEqual({ days: 2, movedLoans: 1 });
    expect(dayOf((await patronOf(early)).loans[0].dueAt)).toBe(local(16));
    expect(dayOf((await lend(manager, late, c2!)).body.loan.dueAt)).toBe(local(16));
    expect((await call(desk, 'GET', `circulation/calendar?libraryId=${closed}`)).body).toEqual([
      { day: local(14), note: 'Nghỉ lễ' }, { day: local(15), note: 'Nghỉ lễ' },
    ]);
    // Trễ 5 ngày lịch, trong đó 2 ngày thư viện nghỉ: phạt 3 ngày.
    await lend(manager, third, c3!);
    await backdate(c3!, 5);
    expect((await close(-2, -1)).status).toBe(200);
    expect((await giveBack(manager, c3!)).body).toMatchObject({ daysLate: 3, fine: 6000 });
    expect((await call(manager, 'POST', 'circulation/calendar/remove', { libraryId: closed, from: local(-2), to: local(15) })).body).toEqual({ days: 4 });
    expect(dayOf((await patronOf(late)).loans[0].dueAt)).toBe(local(16)); // đã lùi thì giữ nguyên
  });

  it('Nghỉ theo thứ trong tuần ở mọi cơ sở; ngày sai thì báo đúng ô', async () => {
    const reply = await call(manager, 'POST', 'circulation/calendar', { libraryId: null, from: '2090-01-01', to: '2090-01-14', weekdays: [0] });
    const { rows: libraries } = await admin.query('SELECT 1 FROM iam.library WHERE tenant_id = $1', [a.id]);
    expect(reply.body).toEqual({ days: 2 * libraries.length, movedLoans: 0 });
    const bad = await call(manager, 'POST', 'circulation/calendar', { libraryId: null, from: '2090-02-30', weekdays: [7] });
    expect(Object.keys(bad.body.fields)).toEqual(['from', 'weekdays']);
    await call(manager, 'POST', 'circulation/calendar/remove', { libraryId: null, from: '2090-01-01', to: '2090-01-14' });
  });
});

describe('Lịch sử mượn', () => {
  it('Chọn giữ thì không bị ẩn danh và chỉ mình xem được; bỏ chọn thì lại ẩn danh', async () => {
    const [me, other] = await Promise.all([reader(), reader()]);
    const { barcodes: [code] } = await book(a, [{ library: main }]);
    expect((await call(me, 'GET', 'me/circulation')).body).toMatchObject({ keepHistory: false, history: [] });
    expect((await call(me, 'POST', 'me/circulation/history', { keep: 'có' })).status).toBe(400);
    expect((await call(me, 'POST', 'me/circulation/history', { keep: true })).body).toEqual({ keepHistory: true });
    await lend(desk, me, code!);
    await giveBack(desk, code!);
    await admin.query(`UPDATE circulation.loan SET checked_out_at = now() - interval '120 days', returned_at = now() - interval '100 days' WHERE person_id = $1`, [me.personId]);
    const sweep = async () => {
      const tenants = app.get(TenantContext);
      while ((await tenants.run({ id: a.id, slug: a.slug }, () => app.get(Desk).anonymize())) > 0);
    };
    await sweep();
    expect((await call(me, 'GET', 'me/circulation')).body.history).toMatchObject([{ outcome: 'returned', title: expect.any(String) }]);
    expect((await call(other, 'GET', 'me/circulation')).body.history).toEqual([]);
    expect((await patronOf(me)).history).toBeUndefined(); // thủ thư không thấy lịch sử
    await call(me, 'POST', 'me/circulation/history', { keep: false });
    await sweep();
    const { rows } = await admin.query('SELECT 1 FROM circulation.loan WHERE person_id = $1', [me.personId]);
    expect(rows).toEqual([]);
  });
});

describe('Ghi đè chặn tại quầy', () => {
  const ask = (patron: User, barcode: string, user = desk, reason = 'Cần gấp cho khoá luận') =>
    call(user, 'POST', 'circulation/overrides', { personId: patron.personId, barcode, reason });
  const approve = (id: string, user = manager) => call(user, 'POST', `circulation/overrides/${id}/approve`);

  it('Người khác duyệt thì mượn được đúng một lượt, đúng cuốn, đúng người', async () => {
    const [patron, other] = await Promise.all([reader(), reader()]);
    const { barcodes: [c1, c2] } = await book(a, [{ library: main }, { library: main }]);
    await debt(a, patron, 5000);
    await debt(a, other, 5000);
    expect((await lend(desk, patron, c1!)).body.code).toBe('has_debt');
    const asked = await ask(patron, c1!);
    expect(asked.body.blocks).toEqual(['Bạn đọc còn nợ phí, cần nộp trước khi mượn']);
    expect((await approve(asked.body.id, desk)).status).toBe(403);
    expect((await approve(asked.body.id)).body).toEqual({ state: 'approved' });
    expect((await approve(asked.body.id)).body.code).toBe('not_open');
    expect((await lend(desk, patron, c2!)).body.code).toBe('has_debt');
    expect((await lend(desk, other, c1!)).body.code).toBe('has_debt');
    const done = await lend(desk, patron, c1!);
    expect(done.status, done.text).toBe(201);
    await giveBack(desk, c1!);
    expect((await lend(desk, patron, c1!)).body.code).toBe('has_debt'); // đã dùng rồi
    const { rows } = await admin.query('SELECT state, loan_id FROM circulation.override WHERE id = $1', [asked.body.id]);
    expect(rows).toEqual([{ state: 'used', loan_id: done.body.loan.id }]);
    const events = await admin.query('SELECT data FROM platform.outbox WHERE subject = $1', [`overrides/${asked.body.id}`]);
    expect(events.rows).toEqual([{ data: { personId: patron.personId, personCode: patron.code, overrideId: asked.body.id } }]);
  });

  it('Không tự duyệt; duyệt quá 2 giờ thì hết dùng; chặn mới phát sinh thì phải xin lại', async () => {
    const patron = await reader();
    const { barcodes: [code, another] } = await book(a, [{ library: main }, { library: main }]);
    await debt(a, patron, 5000);
    const own = (await ask(patron, code!, manager)).body.id;
    expect((await approve(own)).body.code).toBe('self_approval');
    const id = (await ask(patron, code!)).body.id; // yêu cầu mới thay yêu cầu cũ
    expect((await approve(own)).body.code).toBe('not_open');
    await approve(id);
    await admin.query(`UPDATE circulation.override SET decided_at = now() - interval '3 hours' WHERE id = $1`, [id]);
    expect((await lend(desk, patron, code!)).body.code).toBe('has_debt');
    await approve((await ask(patron, code!)).body.id);
    // Sau khi duyệt, bạn đọc thêm một cuốn quá hạn: giấy phép cũ chỉ bỏ qua nợ.
    await admin.query(
      `INSERT INTO circulation.loan (tenant_id, item_id, person_id, library_id, checked_out_at, due_at, rule_snapshot)
       SELECT tenant_id, id, $2, library_id, now() - interval '20 days', now() - interval '6 days', '{}' FROM catalog.item WHERE barcode = $1`,
      [another, patron.personId],
    );
    expect((await lend(desk, patron, code!)).body.code).toBe('has_overdue');
  });

  it('Chặn không ghi đè được, không bị chặn, thiếu lý do, sai cơ sở đều bị từ chối; thủ thư chỉ thấy yêu cầu của mình', async () => {
    const [clean, locked, owing] = await Promise.all([reader(), reader(a, { status: 'suspended' }), reader()]);
    const { barcodes: [code, ref] } = await book(a, [{ library: main }, { library: main, loanType: 'reference' }]);
    await debt(a, owing, 1000);
    expect((await ask(clean, code!)).body.code).toBe('not_blocked');
    expect((await ask(locked, code!)).body.code).toBe('patron_inactive');
    expect((await ask(owing, ref!)).body.code).toBe('not_loanable');
    expect((await ask(owing, code!, branchDesk)).body.code).toBe('wrong_library');
    expect((await ask(owing, code!, desk, ' ')).body.fields).toHaveProperty('reason');
    const id = (await ask(owing, code!)).body.id;
    const seen = async (user: User) => (await call(user, 'GET', 'circulation/overrides')).body.map((row: { id: string }) => row.id);
    expect(await seen(manager)).toContain(id);
    expect(await seen(desk)).toContain(id);
    expect(await seen(branchDesk)).toEqual([]);
    expect(await seen(otherDesk)).toEqual([]);
    expect((await approve(id, otherDesk)).status).toBe(404);
  });
});

describe('Đặt trước hộ', () => {
  it('Tìm tài liệu theo nhan đề không dấu hoặc mã vạch, thấy còn bao nhiêu bản ở từng cơ sở', async () => {
    const [borrower, waiting] = await Promise.all([reader(), reader()]);
    const { instanceId, barcodes: [code] } = await book(a, [{ library: main }]);
    await admin.query(`UPDATE catalog.instance SET title = 'Đại cương Xác suất 100%' WHERE id = $1`, [instanceId]);
    await lend(desk, borrower, code!);
    const find = async (q: string) => (await call(desk, 'GET', `circulation/instances?q=${encodeURIComponent(q)}`)).body;
    expect(await find('dai cuong xac suat')).toMatchObject([{ id: instanceId, libraries: [{ id: main, copies: 1, available: 0 }] }]);
    expect(await find(code!)).toMatchObject([{ id: instanceId }]);
    expect(await find('100%')).toHaveLength(1);
    expect(await find('%%')).toEqual([]);
    const placed = await call(desk, 'POST', 'circulation/holds', { personId: waiting.personId, instanceId, libraryId: main });
    expect(placed.body).toMatchObject({ state: 'waiting', position: 1 });
  });
});

describe('Mượn liên cơ sở', () => {
  const feature = (enabled: boolean) =>
    admin.query(
      `INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'interbranch_loans', $2)
       ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = EXCLUDED.enabled`,
      [a.id, enabled],
    );
  beforeAll(() => feature(true));
  afterAll(() => feature(false));

  const hold = (user: User, instanceId: string, libraryId = second) => call(user, 'POST', 'me/holds', { instanceId, libraryId });
  const holdsOf = async (user: User) => (await call(user, 'GET', 'me/circulation')).body.holds;
  const moves = async (barcode: string) =>
    (await admin.query(
      `SELECT t.state, t.from_library AS "from", t.to_library AS "to", t.hold_id IS NOT NULL AS "forHold"
         FROM circulation.transfer t JOIN catalog.item i ON i.id = t.item_id WHERE i.barcode = $1 ORDER BY t.requested_at, t.id`, [barcode])).rows;
  const openId = async (barcode: string): Promise<string> =>
    (await admin.query(
      `SELECT t.id FROM circulation.transfer t JOIN catalog.item i ON i.id = t.item_id
        WHERE i.barcode = $1 AND t.state IN ('requested','in_transit')`, [barcode])).rows[0].id;
  const act = async (user: User, barcode: string, action: 'ship' | 'receive' | 'cancel') =>
    call(user, 'POST', `circulation/transfers/${await openId(barcode)}/${action}`);
  const options = async (id: string) => (await app.inject({ url: `/v1/instances/${id}/hold-options`, headers: { host: a.host } })).json();

  it('Tắt cờ thì như cũ: cơ sở không có bản thì không đặt được, không có điều chuyển', async () => {
    await feature(false);
    const [me] = await Promise.all([reader()]);
    const { instanceId, barcodes: [code] } = await book(a, [{ library: main }]);
    expect((await options(instanceId)).map(({ id }: { id: string }) => id)).toEqual([main]);
    expect((await hold(me, instanceId)).body.code).toBe('no_copies');
    expect(await moves(code!)).toEqual([]);
    await feature(true);
  });

  it('Đặt ở cơ sở 2, cuốn của cơ sở chính được gửi sang, cho mượn ở cơ sở 2, trả xong gửi về', async () => {
    const [me, other] = await Promise.all([reader(), reader()]);
    const { instanceId, barcodes: [code] } = await book(a, [{ library: main }]);
    expect(await options(instanceId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: second, copies: 0, canHold: true }), expect.objectContaining({ id: main, available: 1, canHold: false })]));
    expect((await hold(me, instanceId)).body).toMatchObject({ state: 'waiting', inTransit: true });
    expect(await moves(code!)).toEqual([{ state: 'requested', from: main, to: second, forHold: true }]);

    // Cuốn đã dành: người khác không mượn được, nhận trả thì được nhắc gửi đi.
    expect((await lend(desk, other, code!)).body).toMatchObject({ code: 'not_loanable', message: expect.stringContaining('chuyển giữa hai cơ sở') });
    expect((await giveBack(desk, code!)).body).toMatchObject({ returned: false, message: expect.stringContaining('Đã gửi') });
    expect((await call(branchDesk, 'GET', `circulation/transfers?libraryId=${second}`)).body)
      .toEqual(expect.arrayContaining([expect.objectContaining({ barcode: code, state: 'requested', forHold: true, toId: second })]));
    expect((await call(branchDesk, 'GET', `circulation/transfers?libraryId=${main}`)).status).toBe(403);

    expect((await act(branchDesk, code!, 'ship')).status).toBe(403); // cơ sở gửi mới ghi đã gửi
    expect((await act(desk, code!, 'receive')).status).toBe(403);
    expect((await act(branchDesk, code!, 'receive')).body.code).toBe('not_open'); // chưa gửi thì chưa nhận
    const id = await openId(code!);
    expect((await act(desk, code!, 'ship')).body).toEqual({ state: 'in_transit' });
    const arrived = await call(branchDesk, 'POST', `circulation/transfers/${id}/receive`);
    expect(arrived.body).toMatchObject({ state: 'received', hold: { code: me.code, libraryId: second }, sendTo: null });
    expect((await call(branchDesk, 'POST', `circulation/transfers/${id}/receive`)).body.code).toBe('not_open');
    expect(await holdsOf(me)).toMatchObject([{ state: 'ready', inTransit: false }]);
    const events = await admin.query(
      `SELECT 1 FROM platform.outbox WHERE type = 'vn.edu.unilib.hold.ready.v1' AND data->>'personId' = $1`, [me.personId]);
    expect(events.rowCount).toBe(1);

    expect((await lend(desk, me, code!)).body.code).toBe('wrong_library');
    const loan = await lend(branchDesk, me, code!);
    expect(loan.status, loan.text).toBe(201);
    expect((await admin.query('SELECT library_id FROM circulation.loan WHERE id = $1', [loan.body.loan.id])).rows[0].library_id).toBe(second);

    const back = (await giveBack(branchDesk, code!)).body;
    expect(back).toMatchObject({ returned: true, hold: null, sendTo: { libraryId: main, fullName: null } });
    expect((await lend(desk, other, code!)).body.code).toBe('not_loanable');
    await act(branchDesk, code!, 'ship');
    expect((await act(desk, code!, 'receive')).body).toMatchObject({ hold: null, sendTo: null });
    expect((await lend(desk, other, code!)).status).toBe(201);
  });

  it('Hết sách ở mọi cơ sở thì xếp hàng; trả về là ghi gửi ngay; huỷ trước khi gửi thì sách ở lại', async () => {
    const [holder, me, other] = await Promise.all([reader(), reader(), reader()]);
    const { instanceId, barcodes: [code] } = await book(a, [{ library: main }]);
    await lend(desk, holder, code!);
    const placed = (await hold(me, instanceId)).body;
    expect(placed).toMatchObject({ state: 'waiting', inTransit: false, position: 1 });
    const back = (await giveBack(desk, code!)).body;
    expect(back).toMatchObject({ hold: null, sendTo: { libraryId: second, fullName: expect.any(String) } });
    expect(await holdsOf(me)).toMatchObject([{ state: 'waiting', inTransit: true }]);
    expect((await call(me, 'POST', `me/holds/${placed.id}/cancel`)).body).toEqual({ cancelled: true });
    expect(await moves(code!)).toEqual([{ state: 'cancelled', from: main, to: second, forHold: true }]);
    expect((await lend(desk, other, code!)).status).toBe(201);
  });

  it('Huỷ khi sách đang đi thì tới nơi được gửi trả; quá hạn lấy cũng vậy', async () => {
    const [me, late] = await Promise.all([reader(), reader()]);
    const first = await book(a, [{ library: main }]);
    const placed = (await hold(me, first.instanceId)).body;
    await act(desk, first.barcodes[0]!, 'ship');
    await call(me, 'POST', `me/holds/${placed.id}/cancel`);
    expect((await act(branchDesk, first.barcodes[0]!, 'receive')).body).toMatchObject({ hold: null, sendTo: { libraryId: main } });

    const next = await book(a, [{ library: main }]);
    await hold(late, next.instanceId);
    await act(desk, next.barcodes[0]!, 'ship');
    await act(branchDesk, next.barcodes[0]!, 'receive');
    await admin.query(`UPDATE circulation.hold SET pickup_until = now() - interval '1 minute' WHERE person_id = $1 AND state = 'ready'`, [late.personId]);
    await app.get(TenantContext).run({ id: a.id, slug: a.slug }, () => app.get(Desk).expireHolds());
    expect((await moves(next.barcodes[0]!)).at(-1)).toEqual({ state: 'requested', from: second, to: main, forHold: false });
  });

  it('Không tìm thấy sách thì tìm cuốn khác; thất lạc dọc đường chỉ quản lý ghi được', async () => {
    const me = await reader();
    const { instanceId, barcodes: [one, two] } = await book(a, [{ library: main }, { library: main }]);
    await hold(me, instanceId);
    const [chosen, spare] = (await moves(one!)).length ? [one!, two!] : [two!, one!];
    expect((await act(desk, chosen, 'cancel')).body).toEqual({ state: 'cancelled' });
    expect(await moves(spare)).toEqual([{ state: 'requested', from: main, to: second, forHold: true }]);
    await act(desk, spare, 'ship');
    expect((await act(desk, spare, 'cancel')).status).toBe(403);
    expect((await act(manager, spare, 'cancel')).status).toBe(200);
  });

  it('Người đặt ghé cơ sở gửi trước khi sách đi thì mượn luôn, thôi gửi', async () => {
    const me = await reader();
    const { instanceId, barcodes: [code] } = await book(a, [{ library: main }]);
    await hold(me, instanceId);
    const loan = await lend(desk, me, code!);
    expect(loan.status, loan.text).toBe(201);
    expect(await moves(code!)).toEqual([{ state: 'cancelled', from: main, to: second, forHold: true }]);
    expect(await holdsOf(me)).toEqual([]);
  });
});

describe('Trang bạn đọc', () => {
  it('Bạn đọc chỉ thấy và gia hạn được lượt của mình', async () => {
    const [me, other] = await Promise.all([reader(), reader()]);
    const { barcodes: [mine, theirs] } = await book(a, [{ library: main }, { library: main }]);
    await lend(desk, me, mine!);
    const loan = (await lend(desk, other, theirs!)).body.loan;
    const view = (await call(me, 'GET', 'me/circulation')).body;
    expect(view.loans).toMatchObject([{ barcode: mine, renewable: true, whyNotRenew: null }]);
    expect(view.loans).toHaveLength(1);
    expect((await call(me, 'POST', `me/loans/${loan.id}/renew`)).status).toBe(404);
    expect((await call(me, 'POST', `me/loans/${view.loans[0].id}/renew`)).body.renewals).toBe(1);
    const guestSub = randomUUID();
    const guest = { ...me, token: await idp.accessToken(guestSub, 'a-web') };
    expect((await call(guest, 'GET', 'me/circulation')).status).toBe(403);
  });
});
