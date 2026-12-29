import { createHash, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { currentYear } from '../src/modules/acquisition/acquisitions.js';
import { Acquisitions } from '../src/modules/acquisition/public/spend.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let clerk: string; // người nhập
let chief: string; // người duyệt
let reader: string;
let vendor: string;
const year = currentYear();
type Method = 'GET' | 'POST' | 'PUT';

async function person(school: School, role: string | null) {
  const code = `hd${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Cán bộ') RETURNING id`, [school.id, code]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return idp.accessToken(code, 'admin');
}
async function call(token: string, method: Method, path: string, payload?: object, school = a) {
  const reply = await app.inject({ method, url: `/v1${path}`, headers: { host: school.host, authorization: `Bearer ${token}` }, ...(payload && { payload }) });
  const json = String(reply.headers['content-type']).includes('json');
  return { status: reply.statusCode, headers: reply.headers, text: reply.body, body: json ? reply.json() : null };
}
const ok = async (method: Method, path: string, payload?: object, token = clerk) => {
  const reply = await call(token, method, path, payload);
  expect(reply.status, reply.text).toBeLessThan(300);
  return reply.body;
};
const refused = async (code: string, method: Method, path: string, payload?: object, token = clerk) => {
  const reply = await call(token, method, path, payload);
  expect([reply.status, reply.body.code], reply.text).toEqual([409, code]);
  return reply.body;
};

let serial = 0;
const fund = async (allocated: number, more: object = {}): Promise<string> =>
  (await ok('POST', '/funds', { fiscalYear: year, code: `Q${++serial}`, name: 'Quỹ thử', allocated, ...more })).id;
const spentOf = async (id: string) => (await ok('GET', `/funds?year=${year}`)).funds.find((f: { id: string }) => f.id === id);

/** Một đề nghị đã duyệt; `received` là các đợt nhận [số bản, giá thật], có thì đặt hàng trước. */
async function request(quantity: number, unitPrice: number, received?: [number, number][]) {
  const { id } = await ok('POST', '/acquisitions/requests', { unitCode: 'CNTT', title: `Sách ${randomUUID()}`, quantity, unitPrice });
  await ok('POST', `/acquisitions/requests/${id}/approve`, {});
  let orderId = '';
  if (received) {
    orderId = (await ok('POST', '/acquisitions/orders', { vendor: 'Nhà sách gõ tay', requestIds: [id] })).id;
    for (const [count, price] of received) await ok('POST', `/acquisitions/requests/${id}/receipts`, { quantity: count, unitPrice: price });
  }
  return { id: id as string, orderId };
}
const assign = (id: string, fundId: string | null) => call(clerk, 'PUT', `/acquisitions/requests/${id}/fund`, { fundId });
const line = (fundId: string, quantity: number, unitPrice: number, more: object = {}) => ({ description: 'Dòng thử', quantity, unitPrice, fundId, ...more });
const invoice = (lines: { quantity: number; unitPrice: number }[], more: object = {}) => ({
  vendorId: vendor, invoiceNo: randomUUID().slice(0, 12), invoiceDate: `${year}-03-01`, fiscalYear: year,
  total: lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0), lines, ...more,
});
const enter = async (lines: { quantity: number; unitPrice: number }[], more: object = {}): Promise<string> => (await ok('POST', '/invoices', invoice(lines, more))).id;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  a = await createSchool(admin, 'hoadon');
  b = await createSchool(admin, 'hoadonb');
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
    await admin.query(`INSERT INTO tenancy.domain VALUES ($2, $1, 'admin', true, now())`, [school.id, `admin.${school.slug}.example`]);
    await admin.query(`INSERT INTO iam.org_unit (tenant_id, code, name) VALUES ($1, 'CNTT', '{"vi":"Công nghệ thông tin"}')`, [school.id]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  [clerk, chief, reader] = [await person(a, 'acquisitions'), await person(a, 'acquisitions'), await person(a, null)];
});
afterAll(async () => {
  await app?.close();
  await idp.stop();
  await admin.end();
});

describe('Nhà cung cấp, quỹ và hoá đơn', () => {
  it('bạn đọc thường bị 403 ở mọi đường dẫn; cờ tắt thì đọc được, ghi thì không', async () => {
    const id = randomUUID();
    const reads = ['/vendors', `/vendors/${id}`, '/fiscal-years', '/funds', '/invoices', '/invoices/sources', `/invoices/${id}`, '/orders', `/orders/${id}/file?format=csv`];
    const writes: [Method, string][] = [
      ['POST', '/vendors'], ['PUT', `/vendors/${id}`], ['POST', '/fiscal-years'], ['POST', `/fiscal-years/${year}/open`], ['POST', `/fiscal-years/${year}/close`],
      ['POST', '/funds'], ['PUT', `/funds/${id}`], ['POST', '/funds/rollover'], ['PUT', `/acquisitions/requests/${id}/fund`],
      ['POST', '/invoices'], ['PUT', `/invoices/${id}`], ['POST', `/invoices/${id}/approve`], ['POST', `/invoices/${id}/pay`], ['POST', `/invoices/${id}/cancel`], ['PUT', `/orders/${id}/vendor`],
    ];
    for (const path of reads) expect((await call(reader, 'GET', path)).status, path).toBe(403);
    for (const [method, path] of writes) expect((await call(reader, method, path, {})).status, path).toBe(403);
    for (const path of ['/vendors', '/fiscal-years', '/funds', '/invoices', '/invoices/sources', '/orders']) expect((await ok('GET', path)).enabled, path).toBe(false);
    await refused('feature_off', 'GET', `/orders/${id}/file?format=csv`);
    for (const [method, path] of writes) await refused('feature_off', method, path, {});

    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) SELECT unnest($1::uuid[]), 'acquisitions', true`, [[a.id, b.id]]);
    await ok('PUT', `/acquisitions/budgets/CNTT/${year}`, { amount: 1_000_000_000 });
  });

  it('nhà cung cấp: mã không trùng, ngừng dùng thay cho xoá, tìm không dấu', async () => {
    vendor = (await ok('POST', '/vendors', { code: 'NXB-1', name: 'Nhà xuất bản Giáo Dục', email: 'ban@nxb.example' })).id;
    const twice = await call(clerk, 'POST', '/vendors', { code: 'NXB-1', name: 'Khác' });
    expect([twice.status, Object.keys(twice.body.fields)]).toEqual([422, ['code']]);
    expect(Object.keys((await call(clerk, 'POST', '/vendors', { code: 'có dấu', name: '', email: 'x' })).body.fields).sort()).toEqual(['code', 'email', 'name']);
    expect((await ok('GET', '/vendors?q=giao%20duc')).vendors).toHaveLength(1);
    expect((await ok('GET', '/vendors?q=%25')).vendors).toHaveLength(0);
    const old = (await ok('POST', '/vendors', { code: 'CU', name: 'Đại lý cũ', kind: 'agent' })).id;
    await ok('PUT', `/vendors/${old}`, { code: 'CU', name: 'Đại lý cũ', kind: 'agent', active: false });
    expect((await ok('GET', '/vendors')).vendors.map((v: { active: boolean }) => v.active)).toEqual([true, false]);
    expect((await call(clerk, 'PUT', `/vendors/${randomUUID()}`, { code: 'X', name: 'X' })).status).toBe(404);
  });

  it('năm tài chính: khai, mở; quỹ con không vượt quỹ cha, tối đa ba cấp, không vòng', async () => {
    expect((await call(clerk, 'POST', '/funds', { fiscalYear: year, code: 'X', name: 'X', allocated: 1 })).status).toBe(422);
    await ok('POST', '/fiscal-years', { year });
    expect((await call(clerk, 'POST', '/fiscal-years', { year })).status).toBe(422);
    await ok('POST', `/fiscal-years/${year}/open`, {});
    await refused('wrong_status', 'POST', `/fiscal-years/${year}/open`, {});
    expect((await call(clerk, 'POST', '/fiscal-years/99999999999/open', {})).status).toBe(404);

    const root = await fund(1000);
    const mid = await fund(600, { parentId: root });
    expect((await refused('over_fund', 'POST', '/funds', { fiscalYear: year, code: 'QUA', name: 'X', allocated: 401, parentId: root })).left).toBe(400);
    // Hai người cùng chia phần còn lại: chỉ một người được.
    const both = await Promise.all([1, 2].map((n) => call(clerk, 'POST', '/funds', { fiscalYear: year, code: `CUNG${n}`, name: 'X', allocated: 300, parentId: root })));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const { code } = await spentOf(root);
    await refused('over_fund', 'PUT', `/funds/${root}`, { code, name: 'Gốc', allocated: 899 });
    const leaf = await fund(1, { parentId: mid });
    expect((await call(clerk, 'POST', '/funds', { fiscalYear: year, code: 'SAU', name: 'X', allocated: 0, parentId: leaf })).body.fields.parentId).toContain('3 cấp');
    expect((await call(clerk, 'PUT', `/funds/${root}`, { code, name: 'Gốc', allocated: 1000, parentId: leaf })).body.fields.parentId).toContain('chính nó');
    // Dời cả nhánh hai cấp xuống dưới một quỹ cấp hai cũng quá ba cấp.
    const other = await fund(1000);
    const under = await fund(500, { parentId: other });
    const midCode = (await spentOf(mid)).code;
    expect((await call(clerk, 'PUT', `/funds/${mid}`, { code: midCode, name: 'Giữa', allocated: 1, parentId: under })).body.fields.parentId).toContain('3 cấp');
  });

  it('gán quỹ: kiểm quỹ và mọi quỹ cha, hai người gán cùng lúc không vượt hạn mức', async () => {
    const root = await fund(300_000);
    const [one, two] = [await fund(200_000, { parentId: root }), await fund(100_000, { parentId: root })];
    const waiting = (await ok('POST', '/acquisitions/requests', { unitCode: 'CNTT', title: 'Chưa duyệt', quantity: 1, unitPrice: 1 })).id;
    expect((await assign(waiting, one)).body.code).toBe('wrong_status');
    const [x, y] = [(await request(2, 60_000)).id, (await request(2, 60_000)).id];
    expect((await assign(x, root)).body.fields.fundId).toContain('quỹ con');

    const both = await Promise.all([assign(x, one), assign(y, one)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body).toMatchObject({ code: 'over_fund', left: 80_000 });
    expect(await spentOf(one)).toMatchObject({ committed: 120_000, expended: 0 });
    expect(await spentOf(root)).toMatchObject({ committed: 120_000, expended: 0 });
    expect((await assign(y, two)).body).toMatchObject({ code: 'over_fund', left: 100_000 });

    // Quỹ cha bị giảm vì khoản đã dùng: không cho xuống dưới số đang giữ.
    const { code } = await spentOf(one);
    await refused('over_fund', 'PUT', `/funds/${one}`, { code, name: 'X', allocated: 119_999, parentId: root });
    // Quỹ cha đang khoá thì quỹ con cũng không nhận.
    const rootCode = (await spentOf(root)).code;
    await ok('PUT', `/funds/${root}`, { code: rootCode, name: 'Gốc', allocated: 300_000, status: 'frozen' });
    const small = (await request(1, 1)).id;
    expect((await assign(small, two)).body.code).toBe('fund_frozen');
    await ok('PUT', `/funds/${root}`, { code: rootCode, name: 'Gốc', allocated: 300_000 });
    // Quỹ đã gán trực tiếp thì không nhận quỹ con.
    expect((await call(clerk, 'POST', '/funds', { fiscalYear: year, code: 'DUOI', name: 'X', allocated: 0, parentId: one })).status).toBe(422);
    // Bỏ gán thì trả lại hạn mức.
    const held = both[0]!.status === 200 ? x : y;
    expect((await assign(held, null)).status).toBe(200);
    expect((await spentOf(one)).committed).toBe(0);
  });

  it('hạn mức của quỹ cha chặn dù quỹ con còn', async () => {
    const root = await fund(100);
    const leaf = await fund(100, { parentId: root });
    // Số phân bổ của cha chỉ thấp hơn con khi dữ liệu cũ lệch; phép kiểm vẫn phải đi hết đường lên gốc.
    await admin.query('UPDATE acquisition.fund SET allocated = 50 WHERE id = $1', [root]);
    const reply = await assign((await request(1, 60)).id, leaf);
    expect([reply.body.code, reply.body.left]).toEqual(['over_fund', 50]);
  });

  it('hoá đơn: lệch tổng không duyệt được, người nhập không tự duyệt, huỷ trả lại hạn mức, phát sự kiện', async () => {
    const box = await fund(1_000_000);
    const lines = [line(box, 2, 100_000)];
    const id = await enter(lines, { total: 250_000 });
    expect((await refused('invoice_unbalanced', 'POST', `/invoices/${id}/approve`, {}, chief)).left).toBe(50_000);
    await refused('same_person', 'POST', `/invoices/${id}/approve`, {});
    const { invoice: shown } = await ok('GET', `/invoices/${id}`);
    expect(shown).toMatchObject({ left: 50_000, status: 'open' });
    await ok('PUT', `/invoices/${id}`, { ...invoice(lines), invoiceNo: shown.invoiceNo, total: 250_000, extraAmount: 50_000 });
    // Quỹ chỉ trừ khi đã duyệt.
    expect((await spentOf(box)).expended).toBe(0);
    const both = await Promise.all([call(chief, 'POST', `/invoices/${id}/approve`, {}), call(chief, 'POST', `/invoices/${id}/approve`, {})]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await spentOf(box)).expended).toBe(200_000);
    await refused('wrong_status', 'PUT', `/invoices/${id}`, invoice(lines));

    const money = { paidOn: `${year}-04-01`, paymentRef: 'UNC 12' };
    await refused('same_person', 'POST', `/invoices/${id}/pay`, money);
    expect((await call(chief, 'POST', `/invoices/${id}/pay`, {})).status).toBe(422);
    await ok('POST', `/invoices/${id}/pay`, money, chief);
    await refused('wrong_status', 'POST', `/invoices/${id}/cancel`, {});

    const second = await enter([line(box, 1, 300_000)]);
    await ok('POST', `/invoices/${second}/approve`, {}, chief);
    expect((await spentOf(box)).expended).toBe(500_000);
    await ok('POST', `/invoices/${second}/cancel`, { note: 'Nhập nhầm' });
    expect((await spentOf(box)).expended).toBe(200_000);

    const { rows } = await admin.query(`SELECT type, subject, data FROM platform.outbox WHERE tenant_id = $1 AND data->>'invoiceId' = $2 ORDER BY type`, [a.id, id]);
    const data = { invoiceId: id, vendorId: vendor, total: 250_000, fiscalYear: year };
    expect(rows).toEqual([
      { type: 'vn.edu.unilib.invoice.approved.v1', subject: `invoices/${id}`, data },
      { type: 'vn.edu.unilib.invoice.paid.v1', subject: `invoices/${id}`, data: { ...data, paidOn: money.paidOn } },
    ]);
    const audits = await admin.query('SELECT action FROM platform.audit_log WHERE tenant_id = $1 AND resource = $2 ORDER BY at', [a.id, `invoice:${id}`]);
    expect(audits.rows.map((r) => r.action)).toEqual(['create', 'update', 'approve', 'pay'].map((action) => `acquisition.invoice.${action}`));
  });

  it('người sửa hoá đơn thành người nhập nên không tự duyệt phần mình sửa', async () => {
    const box = await fund(1_000_000);
    const body = invoice([line(box, 1, 10)]);
    const { id } = await ok('POST', '/invoices', body);
    await ok('PUT', `/invoices/${id}`, invoice([line(box, 9, 10)], { invoiceNo: body.invoiceNo }), chief);
    await refused('same_person', 'POST', `/invoices/${id}/approve`, {}, chief);
    await ok('POST', `/invoices/${id}/approve`, {});
  });

  it('gửi lại cùng hoá đơn không tạo hai; cùng số khác nội dung thì báo trùng', async () => {
    const got = await request(1, 10, [[1, 10]]);
    const body = invoice([line(await fund(100), 1, 10, { requestId: got.id })]);
    const both = await Promise.all([call(clerk, 'POST', '/invoices', body), call(clerk, 'POST', '/invoices', body)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    const { id } = await ok('POST', '/invoices', body);
    expect((await admin.query('SELECT id FROM acquisition.invoice WHERE tenant_id = $1 AND invoice_no = $2', [a.id, body.invoiceNo])).rows).toEqual([{ id }]);
    expect((await refused('idempotency_mismatch', 'POST', '/invoices', { ...body, total: 11 })).fields.invoiceNo).toBeTruthy();
    await refused('idempotency_mismatch', 'POST', '/invoices', body, chief);
  });

  it('không cộng đôi giá nhận và giá hoá đơn, phần chưa có hoá đơn vẫn tính; spendByUnit không đổi', async () => {
    const unit = () => app.get(TenantContext).run(a, () => app.get(Acquisitions, { strict: false }).spendByUnit(year));
    const box = await fund(1_000_000);
    const { id } = await request(4, 100_000, [[2, 90_000], [1, 120_000]]);
    const before = await unit();
    expect((await assign(id, box)).status).toBe(200);
    // Chưa nhận 1 bản theo giá dự kiến; đã nhận 3 bản: 2 × 90.000 + 120.000.
    expect(await spentOf(box)).toMatchObject({ committed: 100_000, expended: 300_000 });

    const over = await call(clerk, 'POST', '/invoices', invoice([line(box, 2, 1, { requestId: id }), line(box, 2, 1, { requestId: id })]));
    expect(over.body.fields['lines.0.quantity']).toContain('3 bản');
    const part = await enter([line(box, 2, 110_000, { requestId: id })]);
    const rest = await call(clerk, 'POST', '/invoices', invoice([line(box, 2, 1, { requestId: id })]));
    expect(rest.body.fields['lines.0.quantity']).toContain('1 bản');
    expect((await ok('GET', '/invoices/sources')).requests.find((r: { id: string }) => r.id === id)).toMatchObject({ billable: 1, fundId: box, unitPrice: 100_000 });
    await ok('POST', `/invoices/${part}/approve`, {}, chief);
    // Hoá đơn 2 bản là 220.000, bản còn lại theo giá nhận bình quân 100.000.
    expect(await spentOf(box)).toMatchObject({ committed: 100_000, expended: 320_000 });
    const last = await enter([line(box, 1, 130_000, { requestId: id })]);
    await ok('POST', `/invoices/${last}/approve`, {}, chief);
    expect(await spentOf(box)).toMatchObject({ committed: 100_000, expended: 350_000 });
    await ok('POST', `/invoices/${last}/cancel`, {});
    expect(await spentOf(box)).toMatchObject({ expended: 320_000 });
    expect(await unit()).toEqual(before);
  });

  it('dòng hoá đơn: đề nghị phải đã đặt, một nguồn, quỹ đúng năm; lệch nhà cung cấp và vượt quỹ thì chỉ cảnh báo', async () => {
    const box = await fund(100);
    const approved = (await request(1, 1)).id;
    await refused('wrong_status', 'POST', '/invoices', invoice([line(box, 1, 1, { requestId: approved })]));
    const two = await call(clerk, 'POST', '/invoices', invoice([line(box, 1, 1, { requestId: approved, subscriptionId: approved })]));
    expect(two.body.fields['lines.0.source']).toBeTruthy();
    for (const field of ['requestId', 'subscriptionId', 'eresourceSubscriptionId']) {
      expect((await call(clerk, 'POST', '/invoices', invoice([line(box, 1, 1, { [field]: randomUUID() })]))).status, field).toBe(422);
    }
    expect((await call(clerk, 'POST', '/invoices', invoice([line(randomUUID(), 1, 1)]))).body.fields['lines.0.fundId']).toBeTruthy();
    const old = (await ok('GET', '/vendors')).vendors.find((v: { code: string }) => v.code === 'CU').id;
    expect((await call(clerk, 'POST', '/invoices', invoice([line(box, 1, 1)], { vendorId: old }))).body.fields.vendorId).toContain('ngừng dùng');

    const other = (await ok('POST', '/vendors', { code: 'KHAC', name: 'Đại lý khác' })).id;
    const got = await request(1, 50, [[1, 50]]);
    await ok('PUT', `/orders/${got.orderId}/vendor`, { vendorId: other });
    await assign(got.id, box);
    // Nhận 50, hoá đơn 90: quỹ 100 vẫn đủ vì hoá đơn thay cho giá nhận.
    const fits = await ok('POST', '/invoices', invoice([line(box, 1, 90, { requestId: got.id })]));
    expect(fits.warnings.map((w: { code: string }) => w.code)).toEqual(['vendor_mismatch']);
    const more = await ok('POST', '/invoices', invoice([line(box, 1, 60)]));
    expect(more.warnings.map((w: { code: string }) => w.code)).toEqual(['over_fund']);
    const approvedReply = await ok('POST', `/invoices/${more.id}/approve`, {}, chief);
    expect(approvedReply.warnings.map((w: { code: string }) => w.code)).toEqual(['over_fund']);
  });

  it('đơn đặt: xuất CSV và trang in, chống công thức và mã HTML, mỗi lần xuất ghi một dòng kèm băm', async () => {
    const { id: requestId } = await ok('POST', '/acquisitions/requests', { unitCode: 'CNTT', title: '=1+1 "<b>đậm</b>"', isbn: '9786040000002', quantity: 2, unitPrice: 1500 });
    await ok('POST', `/acquisitions/requests/${requestId}/approve`, {});
    const { id } = await ok('POST', '/acquisitions/orders', { vendor: 'Tên gõ tay', requestIds: [requestId] });
    expect((await call(clerk, 'GET', `/orders/${id}/file?format=pdf`)).status).toBe(400);
    const typed = await call(clerk, 'GET', `/orders/${id}/file?format=csv`);
    expect(typed.text).toContain('"Tên gõ tay"');
    await ok('PUT', `/orders/${id}/vendor`, { vendorId: vendor });
    const csv = await call(clerk, 'GET', `/orders/${id}/file?format=csv`);
    expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(csv.headers['content-disposition']).toContain('attachment');
    const [head, row, end] = csv.text.split('\r\n');
    expect(head!.startsWith('\ufeff"Số đơn"')).toBe(true);
    expect(row).toContain(`"NXB-1","Nhà xuất bản Giáo Dục","1","9786040000002","'=1+1 ""<b>đậm</b>"""`);
    expect(row!.endsWith('"2","1500","3000"')).toBe(true);
    expect(end).toBe('');
    const page = await call(clerk, 'GET', `/orders/${id}/file?format=html`);
    expect(page.text).toContain('=1+1 &quot;&lt;b&gt;đậm&lt;/b&gt;&quot;');
    expect(page.text).not.toContain('<b>');
    const { rows } = await admin.query('SELECT format, content_hash FROM acquisition.order_dispatch WHERE order_id = $1 ORDER BY exported_at', [id]);
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    expect(rows).toEqual([typed, csv, page].map((r, i) => ({ format: i === 2 ? 'html' : 'csv', content_hash: sha(r.text) })));
    const [listed] = (await ok('GET', `/orders?vendor=${vendor}`)).orders;
    expect(listed).toMatchObject({ id, vendorName: 'Nhà xuất bản Giáo Dục', lines: 1, amount: 3000 });
    await ok('POST', `/acquisitions/requests/${requestId}/cancel`, {});
    await refused('wrong_status', 'GET', `/orders/${id}/file?format=csv`);
  });

  it('đóng năm: chặn khi còn hoá đơn mở, đóng rồi thì không ghi được, mở lại phải có lý do', async () => {
    const past = year - 1;
    await ok('POST', '/fiscal-years', { year: past });
    const make = (more: object = {}) => ({ fiscalYear: past, code: 'CU', name: 'Quỹ cũ', allocated: 1000, ...more });
    const root = (await ok('POST', '/funds', make())).id;
    const leaf = (await ok('POST', '/funds', make({ code: 'CU1', parentId: root, unitCode: 'CNTT', allocated: 700 }))).id;
    // Năm mới khai: chuẩn bị quỹ được, chưa nhận hoá đơn.
    const bill = { fiscalYear: past, invoiceDate: `${past}-05-05` };
    await refused('year_closed', 'POST', '/invoices', invoice([line(leaf, 1, 100)], bill));
    await ok('POST', `/fiscal-years/${past}/open`, {});
    const [id, approved] = [await enter([line(leaf, 1, 100)], bill), await enter([line(leaf, 1, 200)], bill)];
    await ok('POST', `/invoices/${approved}/approve`, {}, chief);
    const blocked = await refused('wrong_status', 'POST', `/fiscal-years/${past}/close`, {});
    expect(blocked.invoices.map((i: { id: string }) => i.id)).toEqual([id]);
    await ok('POST', `/invoices/${id}/cancel`, {});
    await ok('POST', `/fiscal-years/${past}/close`, {});

    await refused('year_closed', 'POST', '/funds', make({ code: 'MOI' }));
    await refused('year_closed', 'PUT', `/funds/${root}`, make({ allocated: 2000 }));
    await refused('year_closed', 'POST', '/invoices', invoice([line(leaf, 1, 1)], bill));
    await refused('year_closed', 'POST', `/invoices/${approved}/cancel`, {});
    expect((await assign((await request(1, 1)).id, leaf)).body.code).toBe('year_closed');
    // Trả tiền thì không đổi số của năm.
    await ok('POST', `/invoices/${approved}/pay`, { paidOn: `${year}-01-05`, paymentRef: 'UNC' }, chief);

    expect((await call(clerk, 'POST', `/fiscal-years/${past}/open`, {})).body.fields.reason).toBeTruthy();
    await ok('POST', `/fiscal-years/${past}/open`, { reason: 'Bổ sung chứng từ' });
    const { rows } = await admin.query(`SELECT detail FROM platform.audit_log WHERE tenant_id = $1 AND action = 'acquisition.fiscal_year.reopen'`, [a.id]);
    expect(rows).toEqual([{ detail: { reason: 'Bổ sung chứng từ' } }]);
  });

  it('sao cấu trúc quỹ sang năm khác: đủ cấp, không mang số dư, không chép đè', async () => {
    const [from, to] = [year - 1, year + 1];
    expect(await ok('POST', '/funds/rollover', { fromYear: from, toYear: to })).toEqual({ year: to, funds: 2 });
    const { funds } = await ok('GET', `/funds?year=${to}`);
    const [root, leaf] = funds;
    expect(root).toMatchObject({ code: 'CU', parentId: null, allocated: 1000, committed: 0, expended: 0 });
    expect(leaf).toMatchObject({ code: 'CU1', parentId: root.id, unitCode: 'CNTT', allocated: 700 });
    expect((await ok('GET', '/fiscal-years')).years[0]).toMatchObject({ year: to, status: 'planned', startsOn: `${to}-01-01` });
    await refused('wrong_status', 'POST', '/funds/rollover', { fromYear: from, toYear: to });
  });

  it('trường khác không thấy gì và không chạm được', async () => {
    const other = await person(b, 'acquisitions');
    const there = (method: Method, path: string, payload?: object) => call(other, method, path, payload, b);
    expect((await there('GET', '/vendors')).body.vendors).toEqual([]);
    expect((await there('GET', `/funds?year=${year}`)).body).toMatchObject({ years: [], funds: [], requests: [] });
    expect((await there('GET', '/fiscal-years')).body.years).toEqual([]);
    expect((await there('GET', '/invoices')).body.invoices).toEqual([]);
    expect((await there('GET', '/orders')).body.orders).toEqual([]);
    expect((await there('GET', '/invoices/sources')).body).toMatchObject({ requests: [], subscriptions: [], eresources: [] });
    const box = await fund(10);
    const id = await enter([line(box, 1, 1)]);
    const { orders } = await ok('GET', '/orders');
    for (const [method, path, payload] of [
      ['GET', `/vendors/${vendor}`], ['PUT', `/vendors/${vendor}`, { code: 'X', name: 'X' }], ['GET', `/invoices/${id}`], ['POST', `/invoices/${id}/approve`, {}],
      ['POST', `/invoices/${id}/cancel`, {}], ['PUT', `/funds/${box}`, { code: 'X', name: 'X', allocated: 1 }], ['POST', `/fiscal-years/${year}/close`, {}],
      ['GET', `/orders/${orders[0].id}/file?format=csv`], ['PUT', `/orders/${orders[0].id}/vendor`, { vendorId: vendor }],
    ] as [Method, string, object?][]) expect((await there(method, path, payload)).status, path).toBe(404);
  });
});
