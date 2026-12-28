import { randomUUID } from 'node:crypto';
import { Body, Controller, Inject, Module, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule, createApp } from '../src/app.js';
import { Access } from '../src/auth/public.js';
import { Database, Tx } from '../src/database/database.js';
import { assertSafeRole, createPool } from '../src/database/pool.js';
import { sql } from '../src/database/sql.js';
import { MissingTenantError, TenantContext } from '../src/tenancy/tenant-context.js';
import { TenantDirectory } from '../src/tenancy/tenant-directory.js';
import { TenantRunner } from '../src/tenancy/tenant-runner.js';
import { createSchool, type School } from './schools.js';

const seenTenant = sql`SELECT tenancy.current_tenant()::text AS id`;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

@Controller('test/person')
class WriteController {
  constructor(@Inject(Database) private readonly db: Database) {}

  @Post()
  @Access('public')
  create(@Body() body: { code: string }) {
    return this.db.transaction(async (tx) => {
      await tx.query(sql`INSERT INTO iam.person (external_id, full_name) VALUES (${body.code}, 'x')`);
      return tx.query(sql`SELECT tenant_id AS "tenantId" FROM iam.person WHERE external_id = ${body.code}`);
    });
  }
}
@Module({ imports: [AppModule], controllers: [WriteController] })
class TestModule {}

let admin: Pool;
let app: NestFastifyApplication;
let a: School;
let b: School;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  [a, b] = [await createSchool(admin, 'aa'), await createSchool(admin, 'bb')];
  process.env.DATABASE_URL = inject('appUrl');
  process.env.DATABASE_POOL_MAX = '3'; // ít kết nối để các trường buộc phải dùng chung
  app = await createApp(TestModule);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
  await admin?.end();
});

const get = (host: string, url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, headers: { ...headers, host } });

describe('Qua HTTP', () => {
  it('2.000 yêu cầu xen kẽ của hai trường trên 3 kết nối: không yêu cầu nào nhận nhầm', async () => {
    const replies = await Promise.all(
      Array.from({ length: 2_000 }, async (_, i) => {
        const school = i % 2 ? a : b;
        const reply = await get(school.host, i % 3 ? '/v1/brand' : '/v1/instances');
        return { school, status: reply.statusCode, body: reply.body, isBrand: i % 3 !== 0 };
      }),
    );
    for (const { school, status, body, isBrand } of replies) {
      expect(status).toBe(200);
      const data = JSON.parse(body);
      if (isBrand) expect(data.schoolName.vi).toBe(school.slug);
      else expect(data.map((x: { id: string }) => x.id)).toEqual([school.instanceId]);
    }
  });

  it('Ghi dữ liệu có thân yêu cầu: mọi dòng vào đúng trường', async () => {
    const replies = await Promise.all(
      Array.from({ length: 200 }, async (_, i) => {
        const school = i % 2 ? a : b;
        const reply = await app.inject({
          method: 'POST',
          url: '/test/person',
          headers: { host: school.host },
          payload: { code: `W${i}`, tenantId: a.id, tenant_id: a.id },
        });
        return { school, reply };
      }),
    );
    for (const { school, reply } of replies) {
      expect(reply.statusCode).toBe(201);
      expect(reply.json()).toEqual([{ tenantId: school.id }]);
    }
  });

  it('Biết đúng id tài liệu của trường khác cũng chỉ nhận 404, giống hệt id không tồn tại', async () => {
    const foreign = await get(b.host, `/v1/instances/${a.instanceId}`);
    const missing = await get(b.host, `/v1/instances/${randomUUID()}`);
    expect(foreign.statusCode).toBe(404);
    const untraced = (text: string) => text.replace(/,"traceId":"[0-9a-f]{32}"/, ''); // traceId khác nhau theo từng yêu cầu
    expect(untraced(foreign.body)).toBe(untraced(missing.body));
    expect((await get(a.host, `/v1/instances/${a.instanceId}`)).statusCode).toBe(200);
  });

  it('Header và tham số giả mạo không đổi được trường', async () => {
    const reply = await get(b.host, `/v1/brand?tenant_id=${a.id}&tenant=${a.slug}`, {
      'x-forwarded-host': a.host,
      forwarded: `host=${a.host}`,
      'x-tenant-id': a.id,
      cookie: `tenant=${a.id}`,
    });
    expect(reply.json().schoolName.vi).toBe(b.slug);
  });

  it('Tên miền viết hoa hoặc kèm cổng vẫn đúng trường', async () => {
    expect((await get(`${a.host.toUpperCase()}:8443`, '/v1/brand')).json().schoolName.vi).toBe(a.slug);
  });

  it('Tên miền lạ, chưa xác minh hoặc trường tạm dừng: 404', async () => {
    const paused = await createSchool(admin, 'pp');
    await admin.query(`UPDATE tenancy.tenant SET status = 'suspended' WHERE id = $1`, [paused.id]);
    await admin.query(`INSERT INTO tenancy.domain VALUES ($1, $2, 'web', false, NULL)`, [`moi.${a.host}`, a.id]);
    for (const host of ['khong-co.example', 'localhost', '127.0.0.1', `moi.${a.host}`, paused.host, "x' OR 1=1"]) {
      expect((await get(host, '/v1/brand')).statusCode, host).toBe(404);
    }
    expect((await get('10.0.0.1', '/healthz')).statusCode).toBe(200);
  });
});

describe('Kết nối dùng chung', () => {
  // Một kết nối duy nhất: mọi giao dịch chắc chắn dùng lại đúng kết nối trước đó.
  let pool: Pool;
  let context: TenantContext;
  let db: Database;
  const as = <T>(school: School, fn: (tx: Tx) => Promise<T>) => context.run(school, () => db.transaction(fn));
  const leftover = async () =>
    (await pool.query(`SELECT coalesce(current_setting('app.tenant_id', true), '') AS id`)).rows[0].id;

  beforeAll(() => {
    pool = createPool({ url: inject('appUrl'), max: 1 });
    context = new TenantContext();
    db = new Database(pool, context);
  });
  afterAll(() => pool.end());

  it('Không có trường thì báo lỗi trước khi lấy kết nối', async () => {
    await expect(db.transaction((tx) => tx.query(seenTenant))).rejects.toThrow(MissingTenantError);
  });

  it('Xong giao dịch, kết nối không còn mang mã trường', async () => {
    expect(await as(a, (tx) => tx.query(seenTenant))).toEqual([{ id: a.id }]);
    expect(await leftover()).toBe('');
    expect(await as(b, (tx) => tx.query(seenTenant))).toEqual([{ id: b.id }]);
  });

  it('Lỗi giữa chừng: hoàn tác, và kết nối sạch cho trường sau', async () => {
    await expect(
      as(a, async (tx) => {
        await tx.query(sql`INSERT INTO iam.person (external_id, full_name) VALUES ('ROLLBACK', 'x')`);
        await tx.query(sql`SELECT 1 / 0`);
      }),
    ).rejects.toThrow('division by zero');
    expect(await leftover()).toBe('');
    const found = await as(a, (tx) => tx.query(sql`SELECT 1 FROM iam.person WHERE external_id = 'ROLLBACK'`));
    expect(found).toEqual([]);
  });

  it('Mã đặt mã trường cho cả phiên cũng không lây sang yêu cầu sau', async () => {
    await as(a, (tx) => tx.query(sql`SELECT set_config('app.tenant_id', ${a.id}, false),
                                            set_config('app.person_id', ${randomUUID()}, false)`));
    const [row] = await as(b, (tx) =>
      tx.query(sql`SELECT tenancy.current_tenant()::text AS tenant, current_setting('app.person_id') AS person`),
    );
    expect(row).toEqual({ tenant: b.id, person: '' });
  });

  it('Giữ tx lại dùng sau khi xong thì bị chặn, không chạy trên kết nối của trường khác', async () => {
    let kept: Tx | undefined;
    await as(a, async (tx) => void (kept = tx));
    await as(b, async () => {
      await expect(kept!.query(sql`SELECT * FROM iam.person`)).rejects.toThrow('đã kết thúc');
    });
  });

  it('Quên await: truy vấn trễ hoặc chạy đúng trường, hoặc bị chặn', async () => {
    let late!: Promise<unknown>;
    await as(a, async (tx) => {
      late = pause(20).then(() => tx.query(seenTenant));
      late.catch(() => {});
    });
    await as(b, async () => {
      await pause(40);
      await expect(late).rejects.toThrow('đã kết thúc');
    });
  });

  it('Kết nối đứt giữa giao dịch: bị huỷ, yêu cầu sau dùng kết nối mới', async () => {
    const pid = async (tx: Tx) => (await tx.query<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))[0]!.pid;
    let old = 0;
    await expect(
      as(a, async (tx) => {
        old = await pid(tx);
        await admin.query('SELECT pg_terminate_backend($1)', [old]);
        await tx.query(sql`SELECT 1`);
      }),
    ).rejects.toThrow();
    expect(await as(b, pid)).not.toBe(old);
    expect(await as(b, (tx) => tx.query(seenTenant))).toEqual([{ id: b.id }]);
  });

  it('Giao dịch lồng nhau dùng chung kết nối, không tự khoá; đổi trường ở giữa thì báo lỗi', async () => {
    await as(a, async (outer) => {
      expect(await db.transaction(async (inner) => inner === outer)).toBe(true);
      await expect(as(b, (tx) => tx.query(seenTenant))).rejects.toThrow('Không đổi trường');
    });
  });

  it('Chỉ nhận SQL có tham số', async () => {
    const evil = "x' OR true --";
    expect(await as(a, (tx) => tx.query(sql`SELECT 1 FROM iam.person WHERE external_id = ${evil}`))).toEqual([]);
    await expect(as(a, (tx) => tx.query(`SELECT '${evil}'` as never))).rejects.toThrow(TypeError);
    expect(() => sql([`SELECT '${evil}'`] as never)).toThrow(TypeError);
  });
});

describe('Cố ghi chéo trường', () => {
  const as = <T>(school: School, fn: (tx: Tx) => Promise<T>) =>
    app.get(TenantContext).run(school, () => app.get(Database).transaction(fn));

  it('Không mượn được sách của trường khác dù biết đúng id', async () => {
    const [item] = await as(a, (tx) => tx.query<{ id: string }>(sql`SELECT id FROM catalog.item`));
    await expect(
      as(b, (tx) =>
        tx.query(sql`INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot)
                     SELECT ${item!.id}, p.id, l.id, now() + interval '1 day', '{}'
                       FROM iam.person p, iam.library l WHERE p.external_id = 'SV1'`),
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('Không ghi được dòng mang mã trường khác, và sửa/xoá không chạm tới trường khác', async () => {
    await expect(
      as(b, (tx) => tx.query(sql`INSERT INTO iam.person (tenant_id, full_name) VALUES (${a.id}, 'x')`)),
    ).rejects.toMatchObject({ code: '42501' });
    await as(b, async (tx) => {
      expect(await tx.query(sql`UPDATE catalog.instance SET title = 'x' WHERE id = ${a.instanceId} RETURNING 1`)).toEqual([]);
      expect(await tx.query(sql`DELETE FROM iam.person WHERE tenant_id = ${a.id} RETURNING 1`)).toEqual([]);
    });
  });
});

describe('Tác vụ nền', () => {
  let worker: Pool;
  let runner: TenantRunner;
  beforeAll(() => {
    worker = createPool({ url: inject('workerUrl'), max: 1 });
    runner = new TenantRunner(new TenantDirectory(worker), app.get(TenantContext));
  });
  afterAll(() => worker.end());

  it('API không liệt kê được các trường, và báo rõ cần tài khoản nào', async () => {
    await expect(app.get(TenantRunner).forEach(async () => {})).rejects.toThrow('unilib_worker');
    await expect(app.get(TenantDirectory).closing(a.slug)).rejects.toThrow('unilib_worker');
  });

  it('Đi từng trường đang hoạt động; một trường lỗi không chặn trường khác', async () => {
    const seen = new Map<string, string>();
    const failures = await runner.forEach(async (tenant) => {
      if (tenant.id === a.id) throw new Error('hỏng');
      const [row] = await app.get(Database).transaction((tx) => tx.query<{ id: string }>(seenTenant));
      seen.set(tenant.id, row!.id);
    });
    expect(failures.map((f) => f.tenant.id)).toEqual([a.id]);
    expect(seen.get(b.id)).toBe(b.id);
    for (const [expected, actual] of seen) expect(actual).toBe(expected);
  });

  it('Việc của trường không hoạt động bị từ chối', async () => {
    await expect(runner.runFor(randomUUID(), async () => 1)).rejects.toThrow('không hoạt động');
  });
});

describe('Khởi động và danh bạ', () => {
  it('Tài khoản của worker cũng không bỏ qua được RLS', async () => {
    const worker = new pg.Pool({ connectionString: inject('workerUrl'), max: 1 });
    await expect(assertSafeRole(worker)).resolves.toBeUndefined();
    expect((await worker.query('SELECT 1 FROM iam.person')).rows).toEqual([]);
    await worker.end();
  });

  it('Không chạy với tài khoản bỏ qua được RLS', async () => {
    await expect(assertSafeRole(admin)).rejects.toThrow('bỏ qua được RLS');
  });

  it('Lỗi CSDL khi tra tên miền không bị nhớ lại', async () => {
    let calls = 0;
    const flaky = {
      query: async () => {
        if (++calls === 1) throw new Error('mất kết nối');
        return { rows: [{ id: a.id, slug: a.slug }] };
      },
    } as unknown as Pool;
    const directory = new TenantDirectory(flaky);
    await expect(directory.resolve(a.host)).rejects.toThrow('mất kết nối');
    expect((await directory.resolve(a.host))?.id).toBe(a.id);
    await directory.resolve(a.host);
    expect(calls).toBe(2);
  });

  it('Bộ nhớ tên miền có trần, nên gửi Host ngẫu nhiên không làm đầy bộ nhớ', async () => {
    const directory = new TenantDirectory({ query: async () => ({ rows: [] }) } as unknown as Pool, 60_000, 10);
    for (let i = 0; i < 100; i++) await directory.resolve(`h${i}.example`);
    expect((directory as unknown as { cache: Map<string, unknown> }).cache.size).toBe(10);
  });
});
