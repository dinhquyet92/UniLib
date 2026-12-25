import { randomUUID } from 'node:crypto';
import { Controller, Get, Inject, Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { type TestUser, TestIdp } from '@unilib/test-idp';
import { SignJWT } from 'jose';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AppModule, createApp } from '../src/app.js';
import { Backoff } from '../src/auth/backoff.js';
import { Access } from '../src/auth/public.js';
import { Database } from '../src/database/database.js';
import { sql } from '../src/database/sql.js';
import { createSchool, type School } from './schools.js';

@Controller('test')
class GuardedController {
  constructor(@Inject(Database) private readonly db: Database) {}

  @Get('staff')
  @Access({ roles: ['cataloger'] })
  staff() {
    return 'ok';
  }

  @Get('notes')
  @Access('member')
  notes() {
    return this.db.transaction((tx) => tx.query(sql`SELECT body FROM engagement.annotation`));
  }
}
@Module({ imports: [AppModule], controllers: [GuardedController] })
class TestModule {}

let admin: Pool;
let app: NestFastifyApplication;
let idpA: TestIdp;
let idpB: TestIdp;
let a: School;
let b: School;
let twin: School; // trường thứ ba dùng CHUNG máy chủ định danh với trường A

const setOidc = (school: School, idp: TestIdp, prefix: string) =>
  admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`, [
    school.id,
    { issuer: idp.issuer, web_client_id: `${prefix}-web`, admin_client_id: `${prefix}-admin`, code_claim: 'student_code' },
  ]);
const addPerson = async (school: School, code: string, status = 'active') => {
  const { rows } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, full_name, status) VALUES ($1, $2, $3, $4) RETURNING id`,
    [school.id, code, `Người ${code}`, status],
  );
  return rows[0].id as string;
};
const user = (code?: string): TestUser => ({ sub: randomUUID(), ...(code && { code }) });
const call = (school: School, url: string, token?: string, payload?: object) =>
  app.inject({
    method: payload ? 'POST' : 'GET',
    url,
    headers: { host: school.host, ...(token && { authorization: `Bearer ${token}` }) },
    ...(payload && { payload }),
  });
const link = async (school: School, idp: TestIdp, client: string, u: TestUser) =>
  call(school, '/v1/auth/link', await idp.accessToken(u.sub, client), { idToken: await idp.idToken(u, client) });

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  a = await createSchool(admin, 'da');
  b = await createSchool(admin, 'db');
  twin = await createSchool(admin, 'dc');
  [idpA, idpB] = await Promise.all([TestIdp.start({}), TestIdp.start({})]);
  await setOidc(a, idpA, 'a');
  await setOidc(b, idpB, 'b');
  await setOidc(twin, idpA, 'c');
  process.env.DATABASE_URL = inject('appUrl');
  process.env.DATABASE_POOL_MAX = '3';
  process.env.ALLOW_HTTP = '1';
  app = await createApp(TestModule);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idpA?.stop(), idpB?.stop(), admin?.end()]);
});
afterEach(() => {
  idpA.tamper = null;
});

describe('Kiểm token', () => {
  it('Token đúng của trường mình thì vào được, dưới dạng khách nếu chưa nối hồ sơ', async () => {
    const reply = await call(a, '/v1/me', await idpA.accessToken(randomUUID(), 'a-web'));
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toEqual({ kind: 'guest', name: null, roles: [] });
  });

  it('Token của trường này không dùng được ở trường khác, kể cả khi hai trường chung máy chủ định danh', async () => {
    const token = await idpA.accessToken(randomUUID(), 'a-web');
    expect((await call(a, '/v1/me', token)).statusCode).toBe(200);
    expect((await call(b, '/v1/me', token)).statusCode).toBe(401); // khác máy chủ định danh
    expect((await call(twin, '/v1/me', token)).statusCode).toBe(401); // chung máy chủ, khác ứng dụng
  });

  it('Từ chối: thiếu token, sai chữ ký, hết hạn, sai aud, ID token thay access token, alg none/HS256', async () => {
    const sub = randomUUID();
    const good = await idpA.accessToken(sub, 'a-web');
    const other = await idpB.accessToken(sub, 'a-web', { iss: idpA.issuer }); // khoá của máy chủ khác
    const now = Math.floor(Date.now() / 1000);
    const [, body] = good.split('.');
    const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const bad: Record<string, string | undefined> = {
      'thiếu token': undefined,
      rác: 'abc',
      'sửa chữ ký': `${good.slice(0, -6)}AAAAAA`,
      'khoá khác': other,
      'hết hạn': await idpA.sign({ sub, aud: 'a-web', azp: 'a-web', exp: now - 60 }, 'at+jwt'),
      'aud lạ': await idpA.accessToken(sub, 'app-khac'),
      'azp lạ': await idpA.accessToken(sub, 'a-web', { azp: 'app-khac' }),
      'chỉ aud lạ': await idpA.accessToken(sub, 'a-web', { aud: 'app-khac' }),
      'iss lạ': await idpA.accessToken(sub, 'a-web', { iss: idpB.issuer }),
      'ID token': await idpA.idToken({ sub }, 'a-web'),
      'alg none': `${b64({ alg: 'none', typ: 'at+jwt' })}.${body}.AA`,
      HS256: await new SignJWT({ sub, aud: 'a-web', azp: 'a-web', iss: idpA.issuer })
        .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt', kid: 'k1' })
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(new TextEncoder().encode('khoá đoán mò khoá đoán mò khoá đoán mò')),
    };
    for (const [name, token] of Object.entries(bad)) {
      expect((await call(a, '/v1/me', token)).statusCode, name).toBe(401);
    }
  });

  it('Máy chủ định danh hỏng thì báo 503, không nhầm thành token sai; sống lại thì chạy tiếp', async () => {
    const dead = await createSchool(admin, 'dd');
    const temporary = await TestIdp.start({});
    await setOidc(dead, temporary, 'd');
    const token = await temporary.accessToken(randomUUID(), 'd-web');
    const real = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    expect((await call(dead, '/v1/me', token)).statusCode).toBe(503);
    spy.mockImplementation(real);
    expect((await call(dead, '/v1/me', token)).statusCode).toBe(200);
    spy.mockRestore();
    await temporary.stop();
  });

  it('Máy chủ định danh hỏng kéo dài: báo 503 ngay, không gọi dồn dập; token đã xác nhận được khoá thì vẫn chạy', async () => {
    const [down, fine] = [await createSchool(admin, 'df'), await createSchool(admin, 'dg')];
    const [bad, good] = [await TestIdp.start({}), await TestIdp.start({})];
    await setOidc(down, bad, 'f');
    await setOidc(fine, good, 'g');
    const token = await bad.accessToken(randomUUID(), 'f-web');
    const known = await good.accessToken(randomUUID(), 'g-web');
    expect((await call(fine, '/v1/me', known)).statusCode).toBe(200); // đã nhớ khoá
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    for (let i = 0; i < 20; i++) expect((await call(down, '/v1/me', token)).statusCode).toBe(503);
    expect(spy).toHaveBeenCalledTimes(2); // lần đầu và một lần thử lại ngay
    expect((await call(fine, '/v1/me', known)).statusCode).toBe(200); // trường khác không bị vạ lây
    spy.mockRestore();
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect((await call(down, '/v1/me', token)).statusCode).toBe(200);
    await Promise.all([bad.stop(), good.stop()]);
  });

  it('Khoảng nghỉ tăng dần, có trần, và về không khi chạy lại được', async () => {
    let clock = 0;
    const backoff = new Backoff(() => clock);
    let calls = 0;
    const fail = () => backoff.run('x', async () => { calls++; throw new Error('hỏng'); }).catch(() => {});
    const pauses: number[] = [];
    await fail();
    for (let i = 0; i < 8; i++) {
      const [before, start] = [calls, clock];
      for (await fail(); calls === before; await fail()) clock += 500;
      pauses.push(clock - start);
    }
    expect(pauses).toEqual([0, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    clock += 30_000;
    expect(await backoff.run('x', async () => 'ok')).toBe('ok');
    await fail();
    expect(await backoff.run('x', async () => 'ok')).toBe('ok'); // lần hỏng đầu tiên lại được thử ngay
  });

  it('Trường chưa cấu hình đăng nhập: phần công khai vẫn chạy, phần cần đăng nhập báo 503', async () => {
    const bare = await createSchool(admin, 'de');
    expect((await call(bare, '/v1/brand')).statusCode).toBe(200);
    expect((await call(bare, '/v1/auth/config')).statusCode).toBe(404);
    expect((await call(bare, '/v1/me', await idpA.accessToken('x', 'a-web'))).statusCode).toBe(503);
  });

  it('Địa chỉ cấu hình không lộ bí mật và đúng trường', async () => {
    const config = (await call(b, '/v1/auth/config')).json();
    expect(config).toMatchObject({ tenant: b.slug, issuer: idpB.issuer, webClientId: 'b-web' });
    expect(JSON.stringify(config)).not.toMatch(/secret|vault/i);
  });
});

describe('Nối tài khoản', () => {
  it('Lần đầu khớp theo mã sinh viên; sau đó nhận ra theo sub', async () => {
    await addPerson(a, 'SV-1');
    const u = user('SV-1');
    expect((await link(a, idpA, 'a-web', u)).json()).toEqual({ result: 'linked' });
    const me = await call(a, '/v1/me', await idpA.accessToken(u.sub, 'a-web'));
    expect(me.json()).toEqual({ kind: 'member', name: 'Người SV-1', roles: [] });
    // Mã trên máy chủ định danh đổi về sau: vẫn là người cũ.
    await addPerson(a, 'SV-1B');
    expect((await link(a, idpA, 'a-web', { ...u, code: 'SV-1B' })).json()).toEqual({ result: 'linked' });
    expect((await call(a, '/v1/me', await idpA.accessToken(u.sub, 'a-web'))).json().name).toBe('Người SV-1');
  });

  it('Tài khoản thứ hai mang cùng mã không chiếm được hồ sơ, và thủ thư thấy trong nhật ký', async () => {
    await addPerson(a, 'SV-2');
    const owner = user('SV-2');
    const thief = user('SV-2');
    await link(a, idpA, 'a-web', owner);
    expect((await link(a, idpA, 'a-web', thief)).json()).toEqual({ result: 'conflict' });
    expect((await call(a, '/v1/me', await idpA.accessToken(thief.sub, 'a-web'))).json().kind).toBe('guest');
    const { rows } = await admin.query(
      `SELECT tenant_id, detail->>'sub' AS sub FROM platform.audit_log
        WHERE action = 'iam.account.link_conflict' AND resource = 'SV-2'`,
    );
    expect(rows).toEqual([{ tenant_id: a.id, sub: thief.sub }]);
  });

  it('20 lần đăng nhập đầu cùng lúc của 2 tài khoản tranh một mã: đúng một người được', async () => {
    const id = await addPerson(a, 'SV-3');
    const [x, y] = [user('SV-3'), user('SV-3')];
    const results = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        const u = i % 2 ? x : y;
        return { sub: u.sub, result: (await link(a, idpA, 'a-web', u)).json().result };
      }),
    );
    const { rows } = await admin.query('SELECT idp_subject FROM iam.person WHERE id = $1 AND tenant_id = $2', [id, a.id]);
    for (const { sub, result } of results) {
      expect(result).toBe(sub === rows[0].idp_subject ? 'linked' : 'conflict');
    }
  });

  it('Mã giống nhau ở hai trường là hai người khác nhau', async () => {
    await addPerson(a, 'SV-4');
    await addPerson(twin, 'SV-4');
    const u = user('SV-4');
    await link(a, idpA, 'a-web', u);
    expect((await call(twin, '/v1/me', await idpA.accessToken(u.sub, 'c-web'))).json().kind).toBe('guest');
  });

  it('Không có mã hoặc mã lạ: vào với tư cách khách, không tự tạo hồ sơ', async () => {
    const count = async () => (await admin.query('SELECT count(*) FROM iam.person WHERE tenant_id = $1', [a.id])).rows[0].count;
    const before = await count();
    expect((await link(a, idpA, 'a-web', user())).json()).toEqual({ result: 'no_code' });
    expect((await link(a, idpA, 'a-web', user('KHONG-CO'))).json()).toEqual({ result: 'not_found' });
    expect(await count()).toBe(before);
  });

  it('Không nối được bằng ID token của người khác, hoặc bằng access token giả làm ID token', async () => {
    await addPerson(a, 'SV-5');
    const [victim, attacker] = [user('SV-5'), user()];
    const access = await idpA.accessToken(attacker.sub, 'a-web');
    const fakes = [
      await idpA.idToken(victim, 'a-web'),
      await idpA.accessToken(attacker.sub, 'a-web', { student_code: 'SV-5', scope: 'openid' }),
      await idpA.logoutToken('a-web', { sub: attacker.sub, student_code: 'SV-5' }),
    ];
    for (const idToken of fakes) {
      expect((await call(a, '/v1/auth/link', access, { idToken })).statusCode).toBe(401);
    }
  });

  it('Khoá hồ sơ ở UniLib có hiệu lực ngay, dù token còn hạn', async () => {
    const id = await addPerson(a, 'SV-6');
    const u = user('SV-6');
    await link(a, idpA, 'a-web', u);
    const token = await idpA.accessToken(u.sub, 'a-web');
    expect((await call(a, '/v1/me', token)).statusCode).toBe(200);
    await admin.query(`UPDATE iam.person SET status = 'suspended' WHERE id = $1`, [id]);
    expect((await call(a, '/v1/me', token)).statusCode).toBe(403);
  });
});

describe('Quyền', () => {
  it('Vai trò chỉ có tác dụng trong ứng dụng quản trị, đúng trường, còn hạn', async () => {
    const id = await addPerson(a, 'CB-1');
    const u = user('CB-1');
    await link(a, idpA, 'a-admin', u);
    const status = async (client = 'a-admin') =>
      (await call(a, '/test/staff', await idpA.accessToken(u.sub, client))).statusCode;
    expect(await status()).toBe(403); // chưa có vai trò
    await admin.query(`INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, 'cataloger')`, [a.id, id]);
    expect(await status()).toBe(200);
    expect(await status('a-web')).toBe(403); // token của cổng bạn đọc
    await admin.query(`UPDATE iam.role_grant SET expires_at = now() - interval '1 minute' WHERE person_id = $1`, [id]);
    expect(await status()).toBe(403);
  });

  it('Ghi chú riêng tư: mỗi người chỉ thấy của mình, qua đúng đường HTTP', async () => {
    const { rows: [object] } = await admin.query(
      `INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, 'Toàn văn') RETURNING id`, [a.id, a.instanceId]);
    const people = await Promise.all(
      ['GC-1', 'GC-2'].map(async (code) => {
        const id = await addPerson(a, code);
        const u = user(code);
        await link(a, idpA, 'a-web', u);
        await admin.query(
          `INSERT INTO engagement.annotation (tenant_id, person_id, digital_object_id, target, body)
           VALUES ($1, $2, $4, '{}', $3)`,
          [a.id, id, code, object.id],
        );
        return { code, token: await idpA.accessToken(u.sub, 'a-web') };
      }),
    );
    const replies = await Promise.all(
      Array.from({ length: 200 }, async (_, i) => {
        const { code, token } = people[i % 2]!;
        return { code, body: (await call(a, '/test/notes', token)).json() };
      }),
    );
    for (const { code, body } of replies) expect(body).toEqual([{ body: code }]);
    expect((await call(a, '/test/notes', await idpA.accessToken(randomUUID(), 'a-web'))).statusCode).toBe(403);
  });

  it('Endpoint quên khai báo quyền thì API không khởi động', async () => {
    @Controller('quen')
    class ForgotController {
      @Get()
      oops() {
        return 'lộ';
      }
    }
    @Module({ imports: [AppModule], controllers: [ForgotController] })
    class ForgotModule {}
    const broken = await createApp(ForgotModule);
    await expect(broken.init()).rejects.toThrow('ForgotController.oops');
    await broken.close().catch(() => {});
  });
});
