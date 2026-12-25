import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseCounter } from '../src/modules/eresource/counter.js';
import { Eresources } from '../src/modules/eresource/eresources.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let staff: string;

const json = (performance: object, more: object = {}) => JSON.stringify({
  Report_Header: { Report_ID: 'TR_J1', Release: '5.1' },
  Report_Items: [{ Title: 'Tạp chí', Attribute_Performance: [{ Access_Method: 'Regular', Performance: performance }, { Access_Method: 'TDM', Performance: performance }] }],
  ...more,
});
const tsv = ['Report_Name\tPlatform Master Report', 'Report_ID\tPR', 'Release\t5.1', '',
  'Platform\tMetric_Type\tReporting_Period_Total\tJan-2026\tFeb-2026', 'X\tUnique_Item_Requests\t12\t5\t7', 'X\tSearches_Platform\t3\t3\t'].join('\r\n');

async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: object | Buffer) {
  const reply = await app.inject({
    method, url: `/v1/eresources${path}`,
    headers: { host: a.host, authorization: `Bearer ${staff}`, ...(Buffer.isBuffer(payload) && { 'content-type': 'application/octet-stream' }) },
    ...(payload && { payload }),
  });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}
const day = (offset: number) => new Date(Date.now() + 7 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

describe('Đọc báo cáo COUNTER 5.1', () => {
  it('JSON: cộng theo tháng và số đo, bỏ TDM', () => {
    expect(parseCounter(json({ Total_Item_Requests: { '2026-01': 4, '2026-02': 1 } }))).toEqual({
      report: 'TR_J1',
      counts: [{ month: '2026-01-01', metric: 'Total_Item_Requests', count: 4 }, { month: '2026-02-01', metric: 'Total_Item_Requests', count: 1 }],
    });
  });
  it('TSV: đọc cột tháng', () => {
    expect(parseCounter(tsv).counts).toContainEqual({ month: '2026-02-01', metric: 'Unique_Item_Requests', count: 7 });
  });
  it.each([
    ['bản 5.0', tsv.replace('Release\t5.1', 'Release\t5')],
    ['không phải báo cáo', 'a,b,c'],
    ['JSON hỏng', '{'],
    ['số âm', json({ Total_Item_Requests: { '2026-01': -1 } })],
  ])('từ chối %s', (_, content) => expect(() => parseCounter(content)).toThrow());
});

describe('Cơ sở dữ liệu mua', () => {
  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
    idp = await TestIdp.start({});
    a = await createSchool(admin, 'csdl');
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [a.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'acquisitions', true)`, [a.id]);
    const code = `er${randomUUID().slice(0, 8)}`;
    const { rows: [{ id }] } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Cán bộ') RETURNING id`, [a.id, code]);
    await admin.query(`INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, 'eresource_manager')`, [a.id, id]);
    staff = await idp.accessToken(code, 'admin');
      Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1' });
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });
  afterAll(async () => {
    await app?.close();
    await idp.stop();
    await admin.end();
  });

  it('nhập lại không nhân đôi, tính chi phí mỗi lượt, nhắc hết hạn một lần', async () => {
    const { body: { id } } = await call('POST', '', { name: 'ScienceDirect', provider: 'Elsevier' });
    expect((await call('POST', '', { name: 'ScienceDirect' })).status).toBe(422);
    expect((await call('POST', `/${id}/subscriptions`, { startsOn: '2026-01-01', endsOn: '2025-01-01', cost: 1 })).status).toBe(422);
    await call('POST', `/${id}/subscriptions`, { startsOn: '2026-01-01', endsOn: day(30), cost: 1_200_000, contractNo: 'HD-1' });

    for (let i = 0; i < 2; i++) expect((await call('POST', `/${id}/usage`, Buffer.from(tsv))).body).toEqual({ report: 'PR', months: ['2026-01', '2026-02'] });
    // Báo cáo khác cùng tháng, nhỏ hơn: không cộng trùng.
    await call('POST', `/${id}/usage`, Buffer.from(json({ Unique_Item_Requests: { '2026-01': 2 } })));
    const bad = await call('POST', `/${id}/usage`, Buffer.from('rác'));
    expect([bad.status, bad.body.fields.file]).toEqual([422, expect.any(String)]);

    const [resource] = (await call('GET', '')).body.resources;
    expect(resource.subscriptions[0]).toMatchObject({ uses: 12, costPerUse: 100_000, daysLeft: 30 });

    const warn = () => app.get(TenantContext).run(a, () => app.get(Eresources, { strict: false }).warnExpiring());
    await warn();
    await warn();
    const events = await admin.query(`SELECT data FROM platform.outbox WHERE tenant_id = $1 AND type = 'vn.edu.unilib.eresource.expiring.v1'`, [a.id]);
    expect(events.rows.map((r) => r.data)).toEqual([{ resourceId: id, endsOn: day(30), daysLeft: 30 }]);

    const sub = resource.subscriptions[0].id;
    expect((await call('DELETE', `/subscriptions/${sub}`)).status).toBe(200);
    expect((await call('DELETE', `/subscriptions/${sub}`)).status).toBe(404);
  });
});
