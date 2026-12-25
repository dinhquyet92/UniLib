import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable, Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { DomainEvent } from '@unilib/contracts/event';
import type { CirculationEvents } from '@unilib/contracts/events/circulation';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { AppModule, createApp } from '../src/app.js';
import type { Principal } from '../src/auth/public.js';
import { Database } from '../src/database/database.js';
import { sql } from '../src/database/sql.js';
import { findJobs } from '../src/jobs/background-job.js';
import { Desk, SUGGESTED_RULES } from '../src/modules/circulation/public.js';
import { consumerOf, EventConsumer } from '../src/modules/events/public/consumer.js';
import { emitter } from '../src/modules/events/public/emit.js';
import { declareFeature, Features } from '../src/modules/events/public/features.js';
import { Relay } from '../src/modules/events/relay.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

/** Hai consumer thử. Mỗi lần xử lý ghi một dòng vào platform.idempotency_key, nên đếm được số lần thật sự có hiệu lực. */
@Injectable()
class Probe {
  before: (event: DomainEvent) => Promise<void> = async () => {};
  after: (event: DomainEvent) => Promise<void> = async () => {};
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(TenantContext) private readonly tenants: TenantContext,
  ) {}

  @EventConsumer({ name: 'thu.muon', types: ['vn.edu.unilib.loan.*.v1'] })
  async loans(event: DomainEvent) {
    await this.before(event);
    await this.write('thu.muon', event);
    await this.after(event);
  }

  @EventConsumer({ name: 'thu.tat-ca', types: ['vn.edu.unilib.*.*.v1'] })
  async all(event: DomainEvent) {
    await this.write('thu.tat-ca', event);
  }

  private write(consumer: string, event: DomainEvent) {
    return this.db.transaction((tx) =>
      tx.query(sql`INSERT INTO platform.idempotency_key (client_id, key, request_hash, response)
        VALUES (${consumer}, ${randomUUID()}, '', ${JSON.stringify({ ...event, tenant: this.tenants.require().slug })})`));
  }
}
@Module({ imports: [AppModule], providers: [Probe, declareFeature('thu_nghiem', 'Tính năng thử', 'Chỉ có trong bài thử')] })
class TestModule {}

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let relay: Relay;
let probe: Probe;
let a: School;
let b: School;
const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
const never = new AbortController().signal;
const emit = emitter<CirculationEvents>();

const as = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);
const send = (school: School, code = 'SV1') =>
  as(school, () => app.get(Database).transaction(async (tx) => {
    await emit(tx, 'vn.edu.unilib.loan.returned.v1', `loans/${randomUUID()}`, { personId: randomUUID(), personCode: code });
    const [row] = await tx.query<{ id: string }>(sql`SELECT max(id::text) AS id FROM platform.outbox`);
    return row!.id;
  }));
const outbox = async (id: string) => (await admin.query('SELECT * FROM platform.outbox WHERE id = $1', [id])).rows[0];
const dueNow = (id: string) => admin.query('UPDATE platform.outbox SET next_attempt_at = now() WHERE id = $1', [id]);
/** Những lần xử lý có hiệu lực của một sự kiện. */
const handled = async (id: string, consumer = 'thu.muon') =>
  (await admin.query(`SELECT tenant_id, response FROM platform.idempotency_key WHERE client_id = $1 AND response->>'id' = $2`, [consumer, id])).rows;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'ska'), await createSchool(admin, 'skb')];
  await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`,
    [a.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '8', ALLOW_HTTP: '1' });
  app = await createApp(TestModule);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  relay = app.get(Relay, { strict: false });
  probe = app.get(Probe);
});
beforeEach(() => {
  probe.before = probe.after = async () => {};
  errors.mockClear();
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});

describe('Giao sự kiện', () => {
  it('loan.created do quầy mượn trả ghi ra tới consumer đúng một lần, trong ngữ cảnh của trường đó', async () => {
    const { rows: [person] } = await admin.query(`SELECT id FROM iam.person WHERE tenant_id = $1`, [a.id]);
    await admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, 'undergraduate', '[2020-01-01,2100-01-01)')`, [a.id, person.id]);
    const { rows: [staff] } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES ($1, 'CB1', 'Thủ thư') RETURNING id`, [a.id]);
    const user: Principal = { sub: 'x', app: 'admin', person: { id: staff.id, fullName: 'Thủ thư' }, roles: [{ role: 'circulation_manager', libraryId: null }] };
    const desk = app.get(Desk, { strict: false });
    const { loan } = await as(a, async () => {
      await desk.replaceRules({ rules: SUGGESTED_RULES.map((rule) => ({ ...rule, libraryId: null })) }, user);
      return desk.checkout(person.id, 'BC1', { kind: 'staff', user });
    });
    expect(await as(b, () => relay.run(never))).toBe(0); // trường khác không thấy
    expect(await as(a, () => relay.run(never))).toBe(1);
    while (await as(a, () => relay.run(never))); // consumer của module khác có thể phát tiếp sự kiện của nó
    const { rows: [event] } = await admin.query('SELECT * FROM platform.outbox WHERE subject = $1', [`loans/${loan.id}`]);
    expect(event).toMatchObject({ type: 'vn.edu.unilib.loan.created.v1', attempts: 1, failed_at: null });
    expect(event.published_at).not.toBeNull();
    for (const consumer of ['thu.muon', 'thu.tat-ca']) {
      const rows = await handled(event.id, consumer);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        tenant_id: a.id,
        response: { tenant: a.slug, type: event.type, subject: event.subject, time: event.occurred_at.toISOString(), data: { personCode: 'SV1', dueAt: expect.any(String) } },
      });
    }
  });

  it('Hai worker cùng chạy: mỗi sự kiện vẫn chỉ xử lý một lần', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 50; i++) ids.push(await send(a));
    const drain = async () => {
      while (await as(a, () => relay.run(never)));
    };
    await Promise.all([drain(), drain(), drain()]);
    for (const id of ids) {
      expect(await handled(id)).toHaveLength(1);
      expect(await outbox(id)).toMatchObject({ attempts: 1, published_at: expect.any(Date) });
    }
  });

  it('Worker thứ hai nhận lại sự kiện khi worker đầu còn đang xử lý: nó chờ rồi bỏ qua', async () => {
    const id = await send(a);
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    probe.after = async () => {
      started();
      await sleep(300);
    };
    const first = as(a, () => relay.run(never));
    await running;
    await dueNow(id); // như khi quá 5 phút
    await as(a, () => relay.run(never));
    await first;
    expect(await handled(id)).toHaveLength(1);
    expect((await outbox(id)).published_at).not.toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it('Consumer lỗi giữa chừng: phần đã ghi bị huỷ, consumer khác không bị ảnh hưởng, lần sau chỉ chạy lại consumer lỗi', async () => {
    const id = await send(a);
    probe.after = async () => {
      throw new Error('hỏng giữa chừng');
    };
    await as(a, () => relay.run(never));
    expect(await handled(id)).toHaveLength(0);
    expect(await handled(id, 'thu.tat-ca')).toHaveLength(1);
    const row = await outbox(id);
    expect(row).toMatchObject({ published_at: null, failed_at: null, attempts: 1, last_error: 'thu.muon: hỏng giữa chừng' });
    expect(row.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 20_000);
    expect(await as(a, () => relay.run(never))).toBe(0); // chưa tới giờ thử lại

    probe.after = async () => {};
    await dueNow(id);
    await as(a, () => relay.run(never));
    expect(await handled(id)).toHaveLength(1);
    expect(await handled(id, 'thu.tat-ca')).toHaveLength(1);
    expect(await outbox(id)).toMatchObject({ published_at: expect.any(Date), last_error: null, attempts: 2 });
  });

  it('Consumer nuốt lỗi SQL thì vẫn bị coi là lỗi, không mất sự kiện', async () => {
    const id = await send(a);
    probe.after = () => app.get(Database).transaction(async (tx) => {
      await tx.query(sql`SELECT 1/0`).catch(() => {});
    });
    await as(a, () => relay.run(never));
    expect(await handled(id)).toHaveLength(0);
    expect(await outbox(id)).toMatchObject({ published_at: null, last_error: expect.stringContaining('thu.muon') });
    await admin.query('DELETE FROM platform.outbox WHERE id = $1', [id]);
  });

  it('Lỗi mãi thì dừng sau 30 lần và để lại lý do; worker chết ở lần cuối cũng vậy', async () => {
    const [id, crashed] = [await send(a), await send(a)];
    probe.before = async () => {
      throw new Error('luôn hỏng');
    };
    await admin.query('UPDATE platform.outbox SET attempts = 29 WHERE id = $1', [id]);
    await admin.query('UPDATE platform.outbox SET attempts = 30 WHERE id = $1', [crashed]);
    await as(a, () => relay.run(never));
    expect(await outbox(id)).toMatchObject({ failed_at: expect.any(Date), published_at: null, last_error: 'thu.muon: luôn hỏng' });
    expect(await outbox(crashed)).toMatchObject({ failed_at: expect.any(Date), last_error: 'worker dừng đột ngột khi đang xử lý' });
    await dueNow(id);
    expect(await as(a, () => relay.run(never))).toBe(0);
    expect(errors.mock.calls.flat().join()).toContain('không thử nữa');
  });

  it('Worker đang tắt thì trả lại phần chưa làm để worker khác nhận ngay', async () => {
    const id = await send(b);
    await as(b, () => relay.run(AbortSignal.abort()));
    expect(await outbox(id)).toMatchObject({ attempts: 0, published_at: null });
    await as(b, () => relay.run(never));
    expect(await handled(id)).toMatchObject([{ tenant_id: b.id, response: { tenant: b.slug } }]);
  });

  it('Xoá sự kiện đã xong hoặc đã bỏ quá 30 ngày, giữ sự kiện mới và sự kiện đang chờ', async () => {
    const [old, fresh, waiting, failed] = [await send(b), await send(b), await send(b), await send(b)];
    await as(b, () => relay.run(never));
    const age = `now() - interval '31 days'`;
    await admin.query(`UPDATE platform.outbox SET published_at = ${age} WHERE id = $1`, [old]);
    await admin.query(`UPDATE platform.outbox SET published_at = NULL, occurred_at = ${age}, next_attempt_at = now() + interval '1 hour' WHERE id = $1`, [waiting]);
    await admin.query(`UPDATE platform.outbox SET published_at = NULL, failed_at = ${age} WHERE id = $1`, [failed]);
    expect(await as(b, () => relay.purge())).toBe(2);
    expect(await Promise.all([old, fresh, waiting, failed].map(async (id) => !!(await outbox(id))))).toEqual([false, true, true, false]);
    const { rows } = await admin.query('SELECT DISTINCT event_id FROM platform.inbox WHERE event_id = ANY ($1)', [[old, fresh, waiting, failed]]);
    expect(rows.map((row) => row.event_id).sort()).toEqual([fresh, waiting].sort());
  });
});

describe('Khai consumer', () => {
  it('Worker tự thấy hai việc nền của phần này', () => {
    expect(findJobs([relay]).map(({ name, scope }) => [name, scope])).toEqual([['Giao sự kiện', 'tenant'], ['Xoá sự kiện cũ', 'tenant']]);
  });

  it('Loại sai dạng hay trùng tên thì báo ngay; dấu * chỉ thay cho một phần', () => {
    expect(() => EventConsumer({ name: 'x', types: ['loan.created'] })).toThrow('loan.created');
    const consumer = consumerOf(probe, Probe.prototype.loans)!;
    expect(consumer.accepts('vn.edu.unilib.loan.due_soon.v1')).toBe(true);
    expect(consumer.accepts('vn.edu.unilib.hold.ready.v1')).toBe(false);
    expect(consumer.accepts('vn.edu.unilib.loan.created.v2')).toBe(false);
    expect(() => relay.register(consumer)).toThrow('Hai consumer cùng tên "thu.muon"');
  });
});

describe('Cờ tính năng', () => {
  async function staff(role: string) {
    const sub = randomUUID();
    const { rows: [person] } = await admin.query(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'x') RETURNING id`, [a.id, sub]);
    await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [a.id, person.id, role]);
    return idp.accessToken(sub, 'admin');
  }
  const call = async (token: string, method: 'GET' | 'PUT', path = '', payload?: object) => {
    const reply = await app.inject({ method, url: `/v1/tenant-admin/features${path}`, headers: { host: a.host, authorization: `Bearer ${token}` }, ...(payload && { payload }) });
    return { status: reply.statusCode, body: reply.json() };
  };
  const isOn = (school: School) => as(school, () => app.get(Features, { strict: false }).isOn('thu_nghiem'));

  it('Mặc định tắt; quản trị trường bật cho trường mình, có nhật ký, trường khác không đổi', async () => {
    const token = await staff('tenant_admin');
    expect((await call(token, 'GET')).body.features).toContainEqual({ key: 'thu_nghiem', label: 'Tính năng thử', about: 'Chỉ có trong bài thử', enabled: false });
    expect(await isOn(a)).toBe(false);
    for (let i = 0; i < 2; i++) expect(await call(token, 'PUT', '/thu_nghiem', { enabled: true })).toEqual({ status: 200, body: { key: 'thu_nghiem', enabled: true } });
    expect([await isOn(a), await isOn(b)]).toEqual([true, false]);
    const { rows } = await admin.query(`SELECT detail FROM platform.audit_log WHERE tenant_id = $1 AND action = 'platform.feature.updated'`, [a.id]);
    expect(rows).toEqual([{ detail: { enabled: true } }]); // lần thứ hai không đổi gì nên không ghi
    await call(token, 'PUT', '/thu_nghiem', { enabled: false });
    expect(await isOn(a)).toBe(false);
  });

  it('Vai trò khác không bật được; khoá lạ và giá trị sai bị từ chối', async () => {
    expect((await call(await staff('cataloger'), 'PUT', '/thu_nghiem', { enabled: true })).status).toBe(403);
    const token = await staff('tenant_admin');
    expect((await call(token, 'PUT', '/khong_co', { enabled: true })).status).toBe(404);
    expect((await call(token, 'PUT', '/thu_nghiem', { enabled: 'có' })).status).toBeGreaterThanOrEqual(400);
    await expect(as(a, () => app.get(Features, { strict: false }).isOn('go_sai'))).rejects.toThrow('go_sai');
  });
});
