import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../src/database/pool.js';
import { AuditPartitions } from '../src/tenancy/audit-partitions.js';
import { createSchool, type School } from './schools.js';

let admin: Pool;
let app: Pool;
let worker: Pool;
let school: School;

const now = new Date();
/** Đầu tháng thứ i kể từ tháng này, giờ UTC. */
const month = (i: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
const partition = (at: Date) => `platform.audit_log_${at.toISOString().slice(0, 7).replace('-', '')}`;
const log = (at: Date) =>
  app.query(
    `WITH t AS MATERIALIZED (SELECT set_config('app.tenant_id', $1, false))
     INSERT INTO platform.audit_log (tenant_id, at, actor_kind, action, resource)
     SELECT $1::uuid, $2, 'system', 'thu', 'x' FROM t RETURNING tableoid::regclass::text AS part`,
    [school.id, at],
  ).then(({ rows }) => rows[0].part as string);
const bounds = async () =>
  (await admin.query(
    `SELECT c.relname, pg_get_expr(c.relpartbound, c.oid) AS range FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'platform.audit_log'::regclass ORDER BY 1`)).rows;
const inZone = (zone: string) => {
  const url = new URL(inject('workerUrl'));
  url.searchParams.set('options', `-c timezone=${zone}`);
  return createPool({ url: url.href, max: 1 });
};

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  app = createPool({ url: inject('appUrl'), max: 1 });
  worker = createPool({ url: inject('workerUrl'), max: 2 });
  await app.query(`SELECT set_config('app.tenant_id', '', false)`);
  school = await createSchool(admin, 'nk');
});
// Giả làm hệ thống đã chạy tới tháng cuối cùng còn phân vùng.
beforeEach(async () => {
  for (const i of [1, 2, 3]) await admin.query(`DROP TABLE IF EXISTS ${partition(month(i))}`);
});
afterAll(async () => {
  await new AuditPartitions(worker).ensure();
  await Promise.all([app.end(), worker.end(), admin.end()]);
});

describe('Phân vùng nhật ký kiểm toán', () => {
  it('Sang tháng mà chưa có phân vùng thì ghi lỗi; worker chạy một lần là các tháng sau ghi được', async () => {
    await expect(log(month(1))).rejects.toMatchObject({ code: '23514' });
    expect(await new AuditPartitions(worker).ensure()).toBeNull();
    // Đúng ranh giới tháng theo giờ UTC, không hở và không chồng.
    expect(await log(new Date(month(1).getTime() - 1))).toBe(partition(now));
    for (const i of [1, 2, 3]) {
      expect(await log(month(i))).toBe(partition(month(i)));
      expect(await log(new Date(month(i + 1).getTime() - 1))).toBe(partition(month(i)));
    }
    await expect(log(month(4))).rejects.toMatchObject({ code: '23514' });
  });

  it('Nhiều worker ở nhiều múi giờ gọi cùng lúc: không ai lỗi, ranh giới vẫn theo UTC', async () => {
    const zones = ['UTC', 'Asia/Ho_Chi_Minh', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/New_York', 'Asia/Kolkata'];
    const pools = zones.map(inZone);
    expect((await pools[1]!.query('SHOW timezone')).rows[0].TimeZone).toBe('Asia/Ho_Chi_Minh');
    const answers = await Promise.all(pools.map((pool) => new AuditPartitions(pool).ensure()));
    expect(answers).toEqual(zones.map(() => null));
    const day = (at: Date) => `'${at.toISOString().slice(0, 10)} 00:00:00+00'`;
    const all = await bounds();
    for (const i of [0, 1, 2, 3]) {
      expect(all).toContainEqual({ relname: partition(month(i)).slice(9), range: `FOR VALUES FROM (${day(month(i))}) TO (${day(month(i + 1))})` });
    }
    await Promise.all(pools.map((pool) => pool.end()));
  });

  it('Đang có giao dịch ghi nhật ký dở thì không bên nào phải chờ bên nào', async () => {
    const writing = await admin.connect();
    const creating = await worker.connect();
    try {
      await writing.query('BEGIN');
      await writing.query(`INSERT INTO platform.audit_log (tenant_id, actor_kind, action, resource) VALUES ($1, 'system', 'thu', 'x')`, [school.id]);
      await creating.query('BEGIN');
      expect((await creating.query('SELECT platform.ensure_audit_partitions() AS ahead')).rows[0].ahead).toBe(3);
      await app.query(`SET lock_timeout = '1s'`);
      expect(await log(now)).toBe(partition(now)); // phân vùng mới chưa COMMIT mà vẫn ghi được
      await creating.query('COMMIT');
      await writing.query('COMMIT');
    } finally {
      await app.query('RESET lock_timeout');
      writing.release(true);
      creating.release(true);
    }
  });

  it('Không tạo được thì nói rõ còn mấy tháng và vì sao', async () => {
    const warning = await new AuditPartitions(app).ensure();
    expect(warning).toContain('KHẨN CẤP');
    expect(warning).toContain('hết tháng này');
    expect(warning).toContain('unilib_worker');
    await admin.query(`CREATE TABLE ${partition(month(2))} (x int)`); // có bảng lạ chiếm tên
    expect(await new AuditPartitions(worker).ensure()).toMatch(/already exists/);
    await admin.query(`DROP TABLE ${partition(month(2))}`);
    expect(await new AuditPartitions({ query: async () => { throw new Error('mất kết nối'); } } as unknown as Pool).ensure())
      .toBe('Không rõ nhật ký kiểm toán còn chỗ ghi mấy tháng. Không tạo được phân vùng: mất kết nối');
  });
});

describe('Gỡ phân vùng nhật ký quá 24 tháng', () => {
  /** Giả làm hệ thống đã chạy lâu: gắn phân vùng của tháng thứ i trước tháng này. */
  const attachOld = async (i: number) => {
    const from = month(-i);
    await admin.query(`CREATE TABLE ${partition(from)} (LIKE platform.audit_log INCLUDING ALL)`);
    await admin.query(`ALTER TABLE platform.audit_log ATTACH PARTITION ${partition(from)} FOR VALUES FROM ('${from.toISOString()}') TO ('${month(-i + 1).toISOString()}')`);
    await admin.query('SELECT tenancy.protect_all()');
  };
  const exists = async (at: Date) => (await admin.query('SELECT to_regclass($1) IS NOT NULL AS ok', [partition(at)])).rows[0].ok as boolean;
  afterAll(() => admin.query(`DROP TABLE IF EXISTS ${partition(month(-24))}, ${partition(month(-25))}, ${partition(month(-26))}`));

  it('Gỡ cả tháng đã quá 24 tháng, giữ tháng vừa tròn 24 tháng; tài khoản API không gọi được', async () => {
    for (const i of [26, 25, 24]) await attachOld(i);
    expect(await log(new Date(month(-26).getTime() + 1))).toBe(partition(month(-26)));
    expect(await log(month(-24))).toBe(partition(month(-24)));

    expect(await new AuditPartitions(app).dropExpired()).toMatch(/unilib_worker/);
    expect(await exists(month(-26))).toBe(true);

    expect(await new AuditPartitions(worker).dropExpired()).toBe(2);
    expect([await exists(month(-26)), await exists(month(-25)), await exists(month(-24)), await exists(now)]).toEqual([false, false, true, true]);
    expect(await new AuditPartitions(worker).dropExpired()).toBe(0);
  });

  it('Đang có giao dịch ghi nhật ký dở thì chờ tối đa 1 giây rồi lùi lại, không chặn người ghi lâu', async () => {
    await attachOld(25);
    const writing = await admin.connect();
    try {
      await writing.query('BEGIN');
      await writing.query(`INSERT INTO platform.audit_log (tenant_id, actor_kind, action, resource) VALUES ($1, 'system', 'thu', 'x')`, [school.id]);
      const started = Date.now();
      expect(await new AuditPartitions(worker).dropExpired()).toMatch(/bảng đang bận/);
      expect(Date.now() - started).toBeLessThan(2_500);
      await writing.query('COMMIT');
    } finally {
      writing.release(true);
    }
    expect(await exists(month(-25))).toBe(true);
    expect(await new AuditPartitions(worker).dropExpired()).toBe(1);
    expect(await exists(month(-25))).toBe(false);
  });
});
