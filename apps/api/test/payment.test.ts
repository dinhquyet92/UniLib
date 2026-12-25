// Thu phí bằng chuyển khoản (docs/dac-ta/payment.md): VietQR, mã nộp phí, đọc sao kê, đối soát, ghi sổ một lần.
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { PaymentIntake } from '../src/modules/payment/public/gateway.js';
import { externalRef } from '../src/modules/payment/reconcile.js';
import { ALPHABET, codesIn, newCode } from '../src/modules/payment/reference.js';
import { parseAmount, parseDate, readStatement, DEFAULT_FORMAT } from '../src/modules/payment/statement.js';
import { crc16, vietQr } from '../src/modules/payment/vietqr.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

describe('VietQR', () => {
  // Hai chuỗi mẫu công khai của thư viện vietnam-qr-pay, không phải tài khoản của trường nào.
  it('CRC đúng như chuỗi mẫu', () => {
    for (const sample of [
      '00020101021238530010A0000007270123000697041601092576788590208QRIBFTTA53037045405100005802VN62150811Chuyen tien630453E6',
      '00020101021138530010A0000007270123000697041601092576788590208QRIBFTTA53037045802VN6304AE9F',
    ]) expect(crc16(sample.slice(0, -4))).toBe(sample.slice(-4));
  });
  it('Dựng đúng từng trường', () => {
    const account = { bankBin: '970416', bankName: 'ACB', accountNumber: '257678859', accountName: 'x' };
    expect(vietQr({ account, amount: 10000, reference: 'Chuyen tien' }))
      .toBe('00020101021238530010A0000007270123000697041601092576788590208QRIBFTTA53037045405100005802VN62150811Chuyen tien630453E6');
  });
});

describe('Mã nộp phí', () => {
  it('Tìm được dù ngân hàng đổi hoa thường, chèn hay bỏ dấu cách, thêm chữ', () => {
    const code = newCode('TV');
    expect(code).toMatch(/^TV[2-9A-HJKMNP-Z]{8}$/);
    for (const content of [code, `CT DEN:123 ${code.toLowerCase()} FT25-x`, `MBVCB.99.${code.slice(0, 5)} ${code.slice(5)}.CT tu`]) {
      expect(codesIn(content, ['TV']), content).toEqual([code]);
    }
    expect(codesIn('nop phi thu vien', ['TV'])).toEqual([]);
    expect(codesIn(`${code} ${code}`, ['TV'])).toEqual([code]);
  });
  it('Gõ sai một ký tự hay đảo hai ký tự liền nhau thì không khớp', () => {
    for (let n = 0; n < 50; n++) {
      const code = newCode('TV');
      for (let i = 2; i < code.length; i++) {
        const other = ALPHABET[(ALPHABET.indexOf(code[i]!) + 1) % ALPHABET.length]!;
        expect(codesIn(code.slice(0, i) + other + code.slice(i + 1), ['TV'])).not.toContain(code);
        expect(codesIn(code.slice(0, i) + other + code.slice(i + 1), ['TV'])).toEqual([]);
        if (i + 1 < code.length && code[i] !== code[i + 1]) {
          expect(codesIn(code.slice(0, i) + code[i + 1] + code[i] + code.slice(i + 2), ['TV'])).toEqual([]);
        }
      }
    }
  });
});

describe('Đọc sao kê', () => {
  it('Số tiền là số nguyên đồng', () => {
    expect(['50000', '50.000', '50,000', '+50,000 VND', '50,000.00', '1.234.567,00', '50000.00'].map(parseAmount))
      .toEqual([50000, 50000, 50000, 50000, 50000, 1234567, 50000]);
    expect(['', '0', '-', '-50,000'].map(parseAmount)).toEqual([0, 0, 0, 0]);
    expect(['50000.5', '1.00.000', 'abc', '1,5', '1.000,000', '9999999999999'].map(parseAmount)).toEqual([null, null, null, null, null, null]);
  });
  it('Ngày phải có thật', () => {
    expect(['05/10/2026', '5-10-2026 14:02:11', '2026-10-05T01:00:00'].map(parseDate)).toEqual(['2026-10-05', '2026-10-05', '2026-10-05']);
    expect(['31/02/2026', '2026-13-01', '10/05', ''].map(parseDate)).toEqual([null, null, null, null]);
  });
  it('Bỏ phần đầu của ngân hàng, dòng ghi nợ, dòng tổng; báo dòng sai; hiểu ô trong ngoặc kép', () => {
    const csv = [
      'SAO KÊ TÀI KHOẢN;;;', 'Số TK: 123;;;',
      'Ngày giao dịch;Số bút toán;  GHI CÓ ;Nội dung',
      '05/10/2026;FT1;"50.000";"nộp; phí ""TV""\nxuống dòng"', '05/10/2026;FT2;;chi', '05/10/2026;;10.000;thiếu số', '32/10/2026;FT3;1.000;x', ';;;', ';;60.000;Tổng cộng',
    ].join('\r\n');
    const statement = readStatement(Buffer.from(`\uFEFF${csv}`), DEFAULT_FORMAT);
    expect(statement.lines).toEqual([{ line: 4, bankRef: 'FT1', amount: 50000, occurredOn: '2026-10-05', content: 'nộp; phí "TV"\nxuống dòng' }]);
    expect(statement.errors.map((e) => e.line)).toEqual([6, 7]);
    expect(statement.skipped).toBe(2);
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(csv.replaceAll(';', '\t'), 'utf16le')]);
    expect(readStatement(utf16, DEFAULT_FORMAT).lines).toHaveLength(1);
    expect(() => readStatement(Buffer.from('a,b\n1,2'), DEFAULT_FORMAT)).toThrow('Không tìm thấy dòng tiêu đề');
    expect(() => readStatement(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xc3, 0x28]), DEFAULT_FORMAT)).toThrow('CSV UTF-8');
  });
  it('Mã ghi sổ ngắn, không quá 64 ký tự và khác nhau giữa hai tài khoản', () => {
    expect(externalRef('12345678', 'FT1')).toBe('bank:FT1/5678');
    const long = externalRef('12345678', 'x'.repeat(100));
    expect(long).toHaveLength(64);
    expect(long).not.toBe(externalRef('99999999', 'x'.repeat(100)));
  });
});

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
let cashier: string;
let manager: string;

interface Reader { id: string; code: string; token: string; school: School }
async function person(school: School, role?: string, client: 'web' | 'admin' = 'web'): Promise<Reader> {
  const code = `tp${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, $3) RETURNING id`, [school.id, code, `Người ${code}`]);
  if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return { id, code, school, token: await idp.accessToken(code, client) };
}
const debtor = async (amount: number, school = a) => {
  const reader = await person(school);
  if (amount) await admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES ($1, $2, 'fine', $3)`, [school.id, reader.id, amount]);
  return reader;
};
const balance = async (id: string) => Number((await admin.query('SELECT coalesce(sum(amount), 0) AS n FROM circulation.ledger WHERE person_id = $1', [id])).rows[0].n);

async function call(token: string, method: 'GET' | 'PUT' | 'POST', path: string, payload?: object | Buffer, school = a) {
  const reply = await app.inject({
    method, url: `/v1/payments/${path}`, ...(payload && { payload }),
    headers: { host: school.host, authorization: `Bearer ${token}`, ...(Buffer.isBuffer(payload) && { 'content-type': 'application/octet-stream' }) },
  });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}
const codeOf = async (reader: Reader) => (await call(reader.token, 'GET', 'me', undefined, reader.school)).body.reference as string;
const csv = (...rows: [ref: string, amount: number | string, content: string][]) =>
  Buffer.from(['Số bút toán,Ngày giao dịch,Ghi có,Nội dung', ...rows.map(([ref, amount, content]) => `${ref},05/10/2026,${amount},${content}`)].join('\n'));
const upload = async (file: Buffer, dry = false) => (await call(cashier, 'POST', `statements${dry ? '?dry=1' : ''}`, file)).body;
const list = async () => (await call(cashier, 'GET', 'transactions')).body;

const ACCOUNT = { bankBin: '970416', bankName: 'ACB', accountNumber: '1234 5678', accountName: 'Thư viện mẫu', prefix: 'tv' };

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'pya'), await createSchool(admin, 'pyb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '8', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  cashier = (await person(a, 'cashier', 'admin')).token;
  manager = (await person(a, 'tenant_admin', 'admin')).token;
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Cấu hình và quyền', () => {
  it('Chỉ quản trị trường khai tài khoản; chỉ thu ngân đối soát', async () => {
    const reader = await debtor(1000);
    expect((await call(cashier, 'PUT', 'account', ACCOUNT)).status).toBe(403);
    expect((await call(cashier, 'POST', 'statements', csv(['x', 1, 'x']))).status).toBe(409); // chưa khai tài khoản
    const bad = await call(manager, 'PUT', 'account', { bankBin: '1', accountNumber: 'a b', prefix: 'T1' });
    expect(Object.keys(bad.body.fields)).toEqual(['bankBin', 'bankName', 'accountNumber', 'accountName', 'prefix']);
    const saved = await call(manager, 'PUT', 'account', ACCOUNT);
    expect(saved.body).toMatchObject({ accountNumber: '12345678', prefix: 'TV' });
    expect((await call(cashier, 'GET', 'account')).body.format.amount).toBe('Ghi có');
    for (const token of [manager, reader.token]) {
      expect((await call(token, 'GET', 'transactions')).status).toBe(403);
      expect((await call(token, 'POST', 'statements', csv(['x', 1, 'x']))).status).toBe(403);
    }
    expect((await call(manager, 'PUT', 'format', {})).status).toBe(403);
    expect((await call(cashier, 'PUT', 'format', { ref: 'A', date: 'A', amount: 'B', content: 'C' })).status).toBe(422);
  });

  it('Bạn đọc chỉ thấy mã và QR khi trường bật tính năng và mình đang nợ', async () => {
    const reader = await debtor(15000);
    expect((await call(reader.token, 'GET', 'me')).body).toEqual({ enabled: false });
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'online_payment', true)`, [a.id]);
    const mine = (await call(reader.token, 'GET', 'me')).body;
    expect(mine).toMatchObject({ enabled: true, balance: 15000, account: { accountNumber: '12345678' } });
    expect(mine.reference).toMatch(/^TV[2-9A-Z]{8}$/);
    expect(mine.qr).toContain('540515000');
    expect(mine.qr).toContain(`0810${mine.reference}`);
    expect((await call(reader.token, 'GET', 'me')).body.reference).toBe(mine.reference); // mã cố định
    expect((await call((await debtor(0)).token, 'GET', 'me')).body).toMatchObject({ balance: 0, reference: null, qr: null });
  });
});

describe('Đối soát sao kê', () => {
  it('Xem trước không ghi; ghi một lần dù tải lại, kể cả hai người cùng tải', async () => {
    const reader = await debtor(30000);
    const code = await codeOf(reader);
    const file = csv(['A-1', 20000, `nop phi ${code}`], ['A-2', 20000, `${code} lan 2`], ['A-3', 5000, 'hoc phi']);
    const preview = await upload(file, true);
    expect(preview.lines.map((l: { result: string; posted: number; excess: number; reason: string }) => [l.result, l.posted, l.excess, l.reason]))
      .toEqual([['posted', 20000, 0, null], ['posted', 10000, 10000, null], ['pending', 0, 0, 'no_reference']]);
    expect(await balance(reader.id)).toBe(30000);
    expect((await admin.query('SELECT count(*)::int AS n FROM payment.transaction WHERE bank_ref LIKE $1', ['A-%'])).rows[0].n).toBe(0);

    const [one, two] = await Promise.all([upload(file), upload(file)]);
    const results = [...one.lines, ...two.lines].map((l: { result: string }) => l.result);
    expect(results.filter((r) => r === 'posted')).toHaveLength(2);
    expect(await balance(reader.id)).toBe(0);
    expect((await upload(file)).lines.map((l: { result: string }) => l.result)).toEqual(['already', 'already', 'already']);
    expect((await upload(csv(['A-1', 999, code]))).lines[0].result).toBe('conflict');
    expect(await balance(reader.id)).toBe(0);

    const { rows } = await admin.query(
      `SELECT amount::int, external_ref FROM circulation.ledger WHERE person_id = $1 AND kind = 'payment' ORDER BY amount`, [reader.id]);
    expect(rows).toEqual([{ amount: -20000, external_ref: 'bank:A-1/5678' }, { amount: -10000, external_ref: 'bank:A-2/5678' }]);
    const events = await admin.query(`SELECT data FROM platform.outbox WHERE tenant_id = $1 AND type = 'vn.edu.unilib.payment.received.v1' AND data->>'personId' = $2`, [a.id, reader.id]);
    expect(events.rows.map((r) => r.data.amount).sort()).toEqual([10000, 20000]);

    const excess = (await list()).excess.find((t: { bankRef: string }) => t.bankRef === 'A-2');
    expect(excess).toMatchObject({ amount: 20000, posted: 10000, code: reader.code });
    expect((await call(cashier, 'POST', `transactions/${excess.id}/excess`, {})).status).toBe(422);
    expect((await call(cashier, 'POST', `transactions/${excess.id}/excess`, { note: 'Đã hoàn tiền' })).status).toBe(200);
    expect((await call(cashier, 'POST', `transactions/${excess.id}/excess`, { note: 'Lần nữa' })).status).toBe(409);
  });

  it('Khoản chờ: gán theo mã bạn đọc hoặc bỏ qua, mỗi khoản một lần, có nhật ký', async () => {
    const reader = await debtor(0);
    const code = await codeOf(await debtor(1000));
    const other = await codeOf(await debtor(1000));
    await upload(csv(['B-1', 7000, 'quen ghi ma'], ['B-2', 7000, `${code} ${other}`], ['B-3', 7000, 'khong phai phi']));
    const pending = (await list()).pending as { id: string; bankRef: string; reason: string }[];
    const at = (ref: string) => pending.find((t) => t.bankRef === ref)!;
    expect([at('B-1').reason, at('B-2').reason]).toEqual(['no_reference', 'ambiguous']);

    const assign = (ref: string, patronCode: string) => call(cashier, 'POST', `transactions/${at(ref).id}/assign`, { patronCode });
    expect((await assign('B-1', 'khong-co')).body.fields.patronCode).toBeTruthy();
    expect((await assign('B-1', reader.code)).body).toMatchObject({ posted: 0, reason: 'no_debt' });
    await admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES ($1, $2, 'fine', 4000)`, [a.id, reader.id]);
    const [first, second] = await Promise.all([assign('B-1', reader.code), assign('B-1', reader.code)]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(await balance(reader.id)).toBe(0);
    expect((await call(cashier, 'POST', `transactions/${at('B-1').id}/ignore`, { note: 'x' })).status).toBe(409);
    expect((await call(cashier, 'POST', `transactions/${at('B-3').id}/ignore`, { note: 'Học phí chuyển nhầm' })).status).toBe(200);

    const { rows } = await admin.query(
      `SELECT action FROM platform.audit_log WHERE tenant_id = $1 AND resource = ANY($2) ORDER BY id`,
      [a.id, [`payment:${at('B-1').id}`, `payment:${at('B-3').id}`]]);
    expect(rows.map((r) => r.action)).toEqual(['payment.transaction.posted', 'payment.transaction.ignored']);
  });

  it('Trường khác không thấy và không chạm được', async () => {
    const other = (await person(b, 'cashier', 'admin')).token;
    expect((await call(other, 'GET', 'transactions', undefined, b)).body).toEqual({ pending: [], excess: [], recent: [] });
    const { rows: [{ id }] } = await admin.query(`SELECT id FROM payment.transaction WHERE tenant_id = $1 AND status = 'pending' LIMIT 1`, [a.id]);
    expect((await call(other, 'POST', `transactions/${id}/ignore`, { note: 'x' }, b)).status).toBe(404);
    expect((await call(cashier, 'GET', 'transactions', undefined, b)).status).toBeGreaterThanOrEqual(401);
  });

  it('Cổng thanh toán báo tiền về đi chung đường: khớp mã, ghi một lần', async () => {
    const reader = await debtor(9000);
    const code = await codeOf(reader);
    const receive = () => app.get(TenantContext).run(a, () => app.get(PaymentIntake).receive(
      [{ bankRef: 'GW-1', amount: 9000, content: code, occurredOn: '2026-10-05' }]));
    expect(await receive()).toEqual({ posted: 1, pending: 0 });
    expect(await receive()).toEqual({ posted: 0, pending: 0 });
    expect(await balance(reader.id)).toBe(0);
    const { rows } = await admin.query(`SELECT source, imported_by FROM payment.transaction WHERE bank_ref = 'GW-1'`);
    expect(rows).toEqual([{ source: 'gateway', imported_by: null }]);
  });
});
