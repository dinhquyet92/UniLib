import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/app.js';
import { findJobs } from '../src/jobs/background-job.js';
import { EmbargoRelease } from '../src/modules/repo-seo/embargo-release.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

// Việc nền báo hết embargo cho OAI-PMH và chỉ mục (docs/dac-ta/repo-chuan.md, mục 3.5), với PostgreSQL thật.
const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
let admin: pg.Pool;
let app: NestFastifyApplication;
let a: School;
let b: School;

// Các bài thử khác dùng cùng dãy mã tài liệu ở trường khác: luôn lọc theo trường.
const stamp = async (n: number, school = a) => (await admin.query(`SELECT updated_at FROM catalog.instance WHERE tenant_id = $1 AND id = $2`, [school.id, id(n)])).rows[0].updated_at as Date;
const release = (school: School) => app.get(TenantContext).run(school, () => app.get(EmbargoRelease, { strict: false }).release());
const queued = async (n: number) => (await admin.query(`SELECT count(*)::int AS n FROM discovery.index_queue WHERE tenant_id = $1 AND instance_id = $2`, [a.id, id(n)])).rows[0].n;

/** Tài liệu công khai có một tệp với embargo_until; `updated_at` đặt lại về quá khứ xa sau khi dựng. */
async function add(school: School, n: number, embargo: string | null, visibility = 'public') {
  const run = (text: string, ...values: unknown[]) => admin.query(text, [school.id, ...values]);
  await run(`INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at) VALUES ($1, $2, 'book', 'T', $3, '2020-01-01')`, id(n), visibility);
  await run(`INSERT INTO repository.digital_object (tenant_id, id, instance_id, label) VALUES ($1, $2, $3, 'Toàn văn')`, id(100 + n), id(n));
  await run(`INSERT INTO access.licence (tenant_id, id, name, basis, valid) VALUES ($1, $2, 'GP', 'open_licence', daterange('2000-01-01', NULL))`, id(200 + n));
  await run(`INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, embargo_until) VALUES ($1, $2, $3, 'open', $4)`, id(100 + n), id(200 + n), embargo);
  await run(`UPDATE catalog.instance SET updated_at = '2021-01-01T00:00:00Z' WHERE tenant_id = $1 AND id = $2`, id(n));
  await run(`DELETE FROM discovery.index_queue WHERE tenant_id = $1 AND instance_id = $2`, id(n));
}

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  [a, b] = [await createSchool(admin, 'ema'), await createSchool(admin, 'emb')];
  await add(a, 1, '2022-06-01'); // đã hết hạn, chưa ai biết
  await add(a, 2, '2999-01-01'); // còn embargo
  await add(a, 3, null); // không có embargo
  await add(a, 4, '2022-06-01', 'withdrawn'); // đã gỡ: không phải việc của OAI "đang công bố"
  await add(b, 5, '2022-06-01'); // trường khác
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '4' });
  app = await createApp();
  await app.init();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

describe('Báo hết embargo', () => {
  it('Việc nền được khai cho worker, chạy mỗi giờ theo từng trường', () => {
    const [job] = findJobs([app.get(EmbargoRelease, { strict: false })]);
    expect(job).toMatchObject({ everyMs: 3_600_000, scope: 'tenant', drain: true });
  });

  it('Chạm updated_at và xếp hàng chỉ mục cho tài liệu vừa hết embargo; không chạm cái còn lại', async () => {
    const before = [await stamp(1), await stamp(2), await stamp(3), await stamp(4)];
    expect(await release(a)).toBe(1);
    expect((await stamp(1)).getTime()).toBeGreaterThan(before[0]!.getTime() + 86_400_000);
    expect(await queued(1)).toBe(1);
    for (const [i, n] of [2, 3, 4].entries()) {
      expect((await stamp(n)).getTime(), String(n)).toBe(before[i + 1]!.getTime());
      expect(await queued(n)).toBe(0);
    }
    // Trường khác chưa chạy thì chưa bị chạm.
    expect((await stamp(5, b)).getFullYear()).toBe(2021);
  });

  it('Chạy lại không chạm lần nữa: một lần hết hạn chỉ một lần báo', async () => {
    const touched = await stamp(1);
    expect(await release(a)).toBe(0);
    expect((await stamp(1)).getTime()).toBe(touched.getTime());
  });

  it('Mỗi trường tách riêng; embargo mới đặt rồi hết hạn lại được báo lần nữa', async () => {
    expect(await release(b)).toBe(1);
    expect((await stamp(5, b)).getFullYear()).toBeGreaterThan(2021);
    // Embargo gia hạn tới ngày đã qua nhưng muộn hơn lần chạm trước: cần mốc sau updated_at.
    await admin.query(`UPDATE access.policy SET embargo_until = current_date - 1 WHERE tenant_id = $1 AND digital_object_id = $2`, [a.id, id(102)]);
    await admin.query(`UPDATE catalog.instance SET updated_at = now() - interval '3 days' WHERE tenant_id = $1 AND id = $2`, [a.id, id(2)]);
    expect(await release(a)).toBe(1);
  });
});
