// Chạy qua PgBouncer (node ops/pgbouncer/kiem.mjs): trường không rò qua kết nối phía sau dùng chung, và hai giới hạn
// thời gian vẫn có hiệu lực.
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Database, type Tx } from '../../apps/api/src/database/database.js';
import { createPool } from '../../apps/api/src/database/pool.js';
import { sql } from '../../apps/api/src/database/sql.js';
import { TenantContext } from '../../apps/api/src/tenancy/tenant-context.js';
import { createSchool, type School } from '../../apps/api/test/schools.js';

const STATE = `SELECT pg_backend_pid() AS pid, coalesce(current_setting('app.tenant_id', true), '') AS tenant,
                      coalesce(current_setting('app.person_id', true), '') AS person`;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let admin: Pool;
let a: School;
let b: School;
const context = new TenantContext();
const open: Pool[] = [];
const pool = (url: string, max: number) => {
  const created = createPool({ url, max });
  open.push(created);
  return created;
};
const runAs = (db: Database) => <T>(school: School, fn: (tx: Tx) => Promise<T>) => context.run(school, () => db.transaction(fn));

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  [a, b] = [await createSchool(admin, 'ca'), await createSchool(admin, 'cb')];
});
afterAll(async () => {
  await Promise.all(open.map((p) => p.end()));
  await admin?.end();
});

describe('Kết nối phía sau dùng lại giữa các trường', () => {
  it('30 kết nối client trên pool phía sau rất nhỏ: 1.000 giao dịch xen kẽ không lẫn trường', async () => {
    const as = runAs(new Database(pool(inject('appUrl'), 30), context));
    const seen = await Promise.all(
      Array.from({ length: 1_000 }, async (_, i) => {
        const school = i % 2 ? a : b;
        const row = await as(school, async (tx) => {
          const [first] = await tx.query<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
          const people = await tx.query<{ name: string }>(sql`SELECT full_name AS name FROM iam.person`);
          const [last] = await tx.query<{ pid: number; tenant: string }>(
            sql`SELECT pg_backend_pid() AS pid, tenancy.current_tenant()::text AS tenant`,
          );
          expect(last!.pid).toBe(first!.pid); // cả giao dịch ở một kết nối phía sau
          expect(people).toEqual([{ name: school.slug }]);
          return last!;
        });
        expect(row.tenant).toBe(school.id);
        return { pid: row.pid, school: school.id };
      }),
    );
    const backends = new Set(seen.map((s) => s.pid));
    expect(backends.size).toBeLessThanOrEqual(inject('poolSize'));
    for (const pid of backends) expect(new Set(seen.filter((s) => s.pid === pid).map((s) => s.school)).size).toBe(2);
  });

  it('Sau COMMIT và ROLLBACK, client khác trên đúng kết nối đó không thấy app.tenant_id', async () => {
    const as = runAs(new Database(pool(inject('probeUrl'), 1), context));
    const other = pool(inject('probeUrl'), 1);
    const look = async () => (await other.query(STATE)).rows[0];

    const committed = await as(a, (tx) => tx.query(sql`SELECT pg_backend_pid() AS pid, tenancy.current_tenant()::text AS tenant`));
    expect(committed[0]).toMatchObject({ tenant: a.id });
    expect(await look()).toEqual({ pid: committed[0]!.pid, tenant: '', person: '' });

    let pid = 0;
    await expect(
      as(b, async (tx) => {
        pid = (await tx.query<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))[0]!.pid;
        await tx.query(sql`SELECT 1 / 0`);
      }),
    ).rejects.toThrow('division by zero');
    expect(await look()).toEqual({ pid, tenant: '', person: '' });
  });

  it('Đối chứng: set_config cho cả phiên THÌ rò sang client khác, nên bài này bắt được rò rỉ', async () => {
    const first = pool(inject('probeUrl'), 1);
    const second = pool(inject('probeUrl'), 1);
    await first.query(`SELECT set_config('app.tenant_id', '${a.id}', false)`);
    const leaked = (await second.query(STATE)).rows[0];
    await first.query('RESET ALL');
    expect(leaked.tenant).toBe(a.id);
  });
});

describe('Giới hạn thời gian qua PgBouncer', () => {
  const limits = async (url: string) =>
    (await pool(url, 1).query(`SELECT current_setting('statement_timeout') AS statement,
                                      current_setting('idle_in_transaction_session_timeout') AS idle`)).rows[0];

  it('Tài khoản API và worker có 10s và 15s', async () => {
    expect(await limits(inject('appUrl'))).toEqual({ statement: '10s', idle: '15s' });
    expect(await limits(inject('workerUrl'))).toEqual({ statement: '10s', idle: '15s' });
  });

  it('Đối chứng: thiếu timeouts.sql thì cả hai mất mà không báo lỗi', async () => {
    expect(await limits(inject('bareUrl'))).toEqual({ statement: '0', idle: '0' });
  });

  it('Câu lệnh quá 10 giây bị huỷ thật', async () => {
    const started = Date.now();
    await expect(pool(inject('appUrl'), 1).query('SELECT pg_sleep(13)')).rejects.toMatchObject({ code: '57014' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(9_900);
  });

  it('Giao dịch bỏ không quá 15 giây bị cắt thật', async () => {
    const client = await pool(inject('appUrl'), 1).connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      const [{ pid }] = (await client.query('SELECT pg_backend_pid() AS pid')).rows;
      await pause(17_000);
      await expect(client.query('SELECT 1')).rejects.toThrow();
      expect((await admin.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [pid])).rows).toEqual([]);
    } catch (error) {
      broken = error as Error;
      throw error;
    } finally {
      client.release(broken ?? true);
    }
  });
});
