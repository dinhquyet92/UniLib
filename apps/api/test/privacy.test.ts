// Dữ liệu của tôi (docs/dac-ta/phap-ly-vn.md, mục 3.1, 3.2): xem, xuất, đồng ý, yêu cầu; cô lập giữa người và giữa trường.
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { addWorkingDays } from '../src/modules/privacy/deadlines.js';
import { createSchool, type School } from './schools.js';

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;

interface Reader { id: string; code: string; token: string; school: School }
async function person(school: School, fullName?: string): Promise<Reader> {
  const code = `pv${randomUUID().slice(0, 8)}`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name, email) VALUES ($1, $2, $2, $3, $4) RETURNING id`,
    [school.id, code, fullName ?? `Người ${code}`, `${code}@example.test`]);
  return { id, code, school, token: await idp.accessToken(code, 'web') };
}
async function call(who: Reader, method: 'GET' | 'PUT' | 'POST', path: string, payload?: object) {
  const reply = await app.inject({ method, url: `/v1/me/data${path}`, ...(payload && { payload }), headers: { host: who.school.host, authorization: `Bearer ${who.token}` } });
  const type = String(reply.headers['content-type']);
  return { status: reply.statusCode, headers: reply.headers, raw: reply.rawPayload, body: type.includes('json') ? reply.json() : null };
}
const enable = (school: School) => admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'privacy_requests', true) ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = true`, [school.id]);
const text = (zip: Buffer) => zip.toString('utf8'); // ZIP không nén: nội dung đọc thẳng được

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'pva'), await createSchool(admin, 'pvb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
      school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '8', ALLOW_HTTP: '1' });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Dữ liệu của tôi', () => {
  it('Cờ privacy_requests tắt thì như không có; bật theo từng trường', async () => {
    const [x, y] = [await person(a), await person(b)];
    expect((await call(x, 'GET', '')).status).toBe(404);
    await enable(a);
    expect((await call(x, 'GET', '')).status).toBe(200);
    expect((await call(y, 'GET', '')).status).toBe(404);
    await enable(b);
  });

  it('Xem: nguồn, số mục, việc còn nghĩa vụ', async () => {
    const x = await person(a);
    await admin.query(`INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode) SELECT $1, $2, id, $3 FROM iam.library WHERE tenant_id = $1 LIMIT 1`, [a.id, a.instanceId, `B${x.code}`]);
    await admin.query(`INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount) VALUES ($1, $2, 'fine', 20000)`, [a.id, x.id]);
    const { body } = await call(x, 'GET', '');
    expect(body.holds.map((h: { code: string }) => h.code)).toContain('fee_balance');
    const keys = body.sources.map((s: { key: string }) => s.key);
    expect(keys).toEqual(expect.arrayContaining(['iam', 'circulation', 'access', 'engagement', 'notification']));
    expect(body.consents.map((c: { purpose: string }) => c.purpose)).toEqual(['history', 'optional_mail', 'personalisation', 'ai']);
    expect(body.consents.every((c: { granted: boolean }) => !c.granted)).toBe(true);
  });

  it('Xuất: ZIP có đủ dữ liệu của chính mình, không có của người khác hay trường khác; ô công thức bị vô hiệu', async () => {
    const [x, other, foreign] = [await person(a, '=HYPERLINK("http://x")'), await person(a), await person(b)];
    const reply = await call(x, 'POST', '/export');
    expect(reply.status).toBe(200);
    expect(reply.headers['content-type']).toBe('application/zip');
    expect(reply.headers['cache-control']).toBe('no-store');
    expect(reply.raw.subarray(0, 2).toString()).toBe('PK');
    const all = text(reply.raw);
    expect(all).toContain('du-lieu.json');
    expect(all).toContain(x.code);
    expect(all).not.toContain(other.code);
    expect(all).not.toContain(foreign.code);
    expect(all).toContain("'=HYPERLINK"); // trong CSV
    const [row] = (await admin.query(`SELECT count(*)::int AS n FROM privacy.request WHERE person_id = $1 AND kind = 'export' AND state = 'done'`, [x.id])).rows;
    expect(row.n).toBe(1);
  });

  it('Xuất tối đa 3 lần mỗi ngày', async () => {
    const x = await person(a);
    for (let i = 0; i < 3; i += 1) expect((await call(x, 'POST', '/export')).status).toBe(200);
    expect((await call(x, 'POST', '/export')).status).toBe(429);
  });

  it('Đồng ý: không có dòng là không; bật, rút ghi vết chỉ thêm; giữ lịch sử đồng bộ với hồ sơ', async () => {
    const x = await person(a);
    const on = await call(x, 'PUT', '/consents/history', { granted: true });
    expect(on.body.consents.find((c: { purpose: string }) => c.purpose === 'history')).toMatchObject({ granted: true, version: 'v1' });
    expect((await admin.query(`SELECT keep_history FROM iam.person WHERE id = $1`, [x.id])).rows[0].keep_history).toBe(true);
    await call(x, 'PUT', '/consents/history', { granted: false });
    expect((await admin.query(`SELECT keep_history FROM iam.person WHERE id = $1`, [x.id])).rows[0].keep_history).toBe(false);
    const events = (await admin.query(`SELECT granted FROM privacy.consent_event WHERE person_id = $1 ORDER BY at, id`, [x.id])).rows.map((r) => r.granted);
    expect(events).toEqual([true, false]);
    expect((await admin.query(`SELECT 1 FROM privacy.request WHERE person_id = $1 AND kind = 'withdraw' AND state = 'done'`, [x.id])).rowCount).toBe(1);
    await expect(admin.query(`UPDATE privacy.consent_event SET granted = true WHERE person_id = $1`, [x.id])).rejects.toThrow(/append-only/);
    expect((await call(x, 'PUT', '/consents/nope', { granted: true })).status).toBe(404);
    expect((await call(x, 'PUT', '/consents/ai', { granted: 'có' })).status).toBe(422);
  });

  it('Yêu cầu: hạn theo loại, một yêu cầu mở mỗi loại, huỷ được, người khác không thấy hay huỷ được', async () => {
    const [x, y] = [await person(a), await person(a)];
    const made = await call(x, 'POST', '/requests', { kind: 'erase', detail: 'Xoá giúp tôi' });
    expect(made.status).toBe(201);
    const days = (Date.parse(made.body.dueAt) - Date.parse(made.body.receivedAt)) / 86_400_000;
    expect(Math.round(days)).toBe(20);
    expect((await call(x, 'POST', '/requests', { kind: 'erase' })).status).toBe(409);
    expect((await call(x, 'POST', '/requests', { kind: 'export' })).status).toBe(422); // xuất là tự phục vụ
    expect((await call(y, 'POST', `/requests/${made.body.id}/cancel`)).status).toBe(404);
    expect((await call(y, 'GET', '')).body.requests).toEqual([]);
    expect((await call(x, 'POST', `/requests/${made.body.id}/cancel`)).status).toBe(200);
    expect((await call(x, 'POST', `/requests/${made.body.id}/cancel`)).status).toBe(404);
    expect((await call(x, 'POST', '/requests', { kind: 'erase' })).status).toBe(201); // huỷ rồi thì gửi lại được
  });

  it('Hạn phản hồi 2 ngày làm việc: nhận chiều thứ sáu thì hạn là thứ ba, giờ Việt Nam', () => {
    const friday = new Date('2027-01-08T15:00:00+07:00');
    expect(addWorkingDays(friday, 2).toISOString()).toBe(new Date('2027-01-12T15:00:00+07:00').toISOString());
    expect(addWorkingDays(new Date('2027-01-09T10:00:00+07:00'), 2).toISOString()).toBe(new Date('2027-01-12T10:00:00+07:00').toISOString());
  });
});

describe('Độ phủ nguồn dữ liệu cá nhân', () => {
  // Cột chỉ nhân viên làm việc, là vết thao tác chứ không phải dữ liệu của bạn đọc.
  const STAFF_TRAIL = /^(created_by|updated_by|decided_by|released_by|received_by|started_by|closed_by|scanned_by|approved_by|imported_by|resolved_by|confirmed_by|lift_requested_by|lifted_by|off_by|requested_by|actor_id|granted_by|assignee_id|advisor_id|assessed_by|no_report_approved_by|erase_requested_by|erase_approved_by|paid_by|exported_by|assigned_by|sent_by|reviewer_id|added_by|market_checked_by|revoked_by)$/;
  const EXEMPT: Record<string, string> = {
    'catalog.authority_merge': 'Vết nhân viên gộp và hoàn tác authority (merged_by, undone_by), không phải dữ liệu bạn đọc.',
    'eresource.agreement': 'owner_id là nhân viên phụ trách hợp đồng CSDL, không phải dữ liệu bạn đọc.',
    'preservation.bulk_edit': 'applied_by, undone_by là biên mục viên chạy và hoàn tác lượt sửa hàng loạt, không phải dữ liệu bạn đọc.',
    'preservation.event': 'agent_id là nhân viên thực hiện thao tác bảo quản (nhật ký PREMIS), không phải dữ liệu bạn đọc.',
    'catalog.authority': 'Bản ghi tác giả nối với người: thông tin trích dẫn, không phải dữ liệu dùng dịch vụ (đợt E2 quyết định cách ẩn).',
  };

  it('Mọi bảng có cột trỏ tới iam.person đều có nguồn khai, hoặc là vết nhân viên, hoặc có lý do miễn', async () => {
    const { rows } = await admin.query(`
      SELECT DISTINCT n.nspname || '.' || c.relname AS tbl, a.attname AS col
        FROM pg_constraint k
        JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN LATERAL unnest(k.conkey) AS u(attnum) ON true
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = u.attnum
       WHERE k.contype = 'f' AND k.confrelid = 'iam.person'::regclass AND a.attname <> 'tenant_id' AND NOT c.relispartition`);
    const registry = app.get((await import('../src/modules/privacy/registry.js')).PersonalDataRegistry);
    const declared = new Set(registry.list().flatMap((s) => s.tables));
    const missing = rows.filter(({ tbl, col }) => !STAFF_TRAIL.test(col) && !declared.has(tbl) && !(tbl in EXEMPT)).map(({ tbl, col }) => `${tbl}.${col}`);
    expect(missing).toEqual([]);
    // Bảng khai mà không còn trong CSDL là khai sai tên.
    const known = new Set((await admin.query(`SELECT n.nspname || '.' || c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r','p')`)).rows.map((r) => r.t));
    expect([...declared].filter((t) => !known.has(t))).toEqual([]);
  });
});
