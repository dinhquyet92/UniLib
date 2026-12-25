import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { SMTPServer } from 'smtp-server';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { Relay } from '../src/modules/events/relay.js';
import { Mailer } from '../src/modules/notification/mailer.js';
import { Notifier } from '../src/modules/notification/public/notify.js';
import { render, unknownVars } from '../src/modules/notification/render.js';
import { TEMPLATES } from '../src/modules/notification/templates.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import { createSchool, type School } from './schools.js';

interface Mail { readonly to: string[]; readonly raw: string; readonly user: string | undefined }
interface Reader { readonly school: School; readonly id: string; readonly code: string; readonly email: string; readonly token: string }

const TITLE = 'Nhan đề không được lộ';
const secretsDir = mkdtempSync(join(tmpdir(), 'unilib-thu-'));
const mails: Mail[] = [];
let refuse: (() => Error | null) = () => null;
let smtp: SMTPServer;
let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let a: School;
let b: School;
const never = new AbortController().signal;
vi.spyOn(console, 'error').mockImplementation(() => {});

const as = <T>(school: School, job: () => Promise<T>) => app.get(TenantContext).run(school, job);
const relay = (school = a) => as(school, () => app.get(Relay, { strict: false }).run(never));
const deliver = (school = a) => as(school, () => app.get(Mailer, { strict: false }).run(never));
const notify = (reader: Reader, template: string, data: object, ref = randomUUID()) =>
  as(reader.school, () => app.get(Notifier, { strict: false }).send({ personId: reader.id, template, data: data as Record<string, unknown>, ref }));
const emit = (reader: Reader, type: string, subject: string, data: object = {}) =>
  admin.query('INSERT INTO platform.outbox (tenant_id, type, subject, data) VALUES ($1, $2, $3, $4)',
    [reader.school.id, `vn.edu.unilib.${type}.v1`, subject, { personCode: reader.code, ...data }]);
/** Bỏ 5 phút chờ gộp thư. */
const ripe = () => admin.query(`UPDATE notification.message SET next_attempt_at = now() WHERE status = 'queued'`);
const messages = async (reader: Reader) => (await admin.query('SELECT * FROM notification.message WHERE person_id = $1 ORDER BY id', [reader.id])).rows;
/** Phần chữ của thư, đã giải mã. */
function textOf({ raw }: Mail): string {
  const part = /Content-Type: text\/plain[\s\S]*?\r\n\r\n([\s\S]*?)\r\n--/.exec(raw)!;
  if (/Content-Transfer-Encoding: base64/i.test(part[0])) return Buffer.from(part[1]!, 'base64').toString();
  return Buffer.from(part[1]!.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1').toString();
}

async function reader(school = a, { quiet = null as [string, string] | null, email = true as boolean | null, roles = [] as string[], client = 'web' } = {}): Promise<Reader> {
  const code = `sv${randomUUID().slice(0, 8)}`;
  const address = `${code}@truong.example`;
  const { rows: [{ id }] } = await admin.query(
    `INSERT INTO iam.person (tenant_id, external_id, idp_subject, email, full_name) VALUES ($1, $2, $2, $3, 'Người đọc') RETURNING id`, [school.id, code, address]);
  // Mặc định không có giờ yên lặng, để bài thử chạy được cả ban đêm.
  if (email !== null) {
    await admin.query('INSERT INTO notification.preference (tenant_id, person_id, email, quiet_from, quiet_to) VALUES ($1, $2, $3, $4, $5)', [school.id, id, email, quiet?.[0], quiet?.[1]]);
  }
  for (const role of roles) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [school.id, id, role]);
  return { school, id, code, email: address, token: await idp.accessToken(code, client) };
}
async function call(who: Reader, method: 'GET' | 'PUT' | 'DELETE', path: string, payload?: object) {
  const reply = await app.inject({ method, url: `/v1/notifications/${path}`, headers: { host: who.school.host, authorization: `Bearer ${who.token}` }, ...(payload && { payload }) });
  return { status: reply.statusCode, body: reply.body ? reply.json() : null };
}

beforeAll(async () => {
  smtp = new SMTPServer({
    authOptional: true, allowInsecureAuth: true, disabledCommands: ['STARTTLS'], logger: false,
    onAuth: ({ username, password }, _session, done) => (password === 'mat-khau-thu' ? done(null, { user: username }) : done(new Error('sai mật khẩu'))),
    onRcptTo: (address, _session, done) => done(address.address.startsWith('khong-co') ? Object.assign(new Error(`No such user ${address.address}`), { responseCode: 550 }) : null),
    onData: (stream, session, done) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        const error = refuse();
        if (!error) mails.push({ to: session.envelope.rcptTo.map(({ address }) => address), raw: Buffer.concat(chunks).toString(), user: session.user as string | undefined });
        done(error);
      });
    },
  });
  await new Promise<void>((resolve) => void smtp.listen(0, '127.0.0.1', resolve));
  const { port } = smtp.server.address() as AddressInfo;

  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 3 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'tba'), await createSchool(admin, 'tbb')];
  for (const school of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2), ($1, 'smtp', $3)`, [
      school.id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' },
      { host: '127.0.0.1', port, user: `thu-${school.slug}`, from: `thuvien@${school.slug}.example` },
    ]);
    mkdirSync(join(secretsDir, school.slug));
    writeFileSync(join(secretsDir, school.slug, 'smtp-password'), 'mat-khau-thu\n');
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'notification', true)`, [school.id]);
  }
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '6', ALLOW_HTTP: '1', SECRETS_DIR: secretsDir });
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});
beforeEach(async () => {
  mails.length = 0;
  refuse = () => null;
  await admin.query('DELETE FROM notification.message');
});
afterAll(async () => {
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end(), new Promise<void>((resolve) => smtp.close(() => resolve()))]);
  rmSync(secretsDir, { recursive: true });
});

describe('Từ sự kiện tới thư', () => {
  it('Ba cuốn sắp đến hạn thành một thư; thư có ngày và liên kết, không có nhan đề', async () => {
    const who = await reader();
    await admin.query('UPDATE catalog.instance SET title = $2 WHERE id = $1', [a.instanceId, TITLE]);
    const due = new Date(Date.now() + 2 * 86_400_000);
    for (const days of [1, 0, 2]) await emit(who, 'loan.due_soon', `loans/${randomUUID()}`, { dueAt: new Date(due.getTime() + days * 86_400_000).toISOString(), daysLeft: 2 });
    await relay();
    expect(await deliver()).toBe(0); // còn chờ gộp
    await ripe();
    expect(await deliver()).toBe(1);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: [who.email], user: `thu-${a.slug}` });
    const day = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(due);
    const text = textOf(mails[0]!);
    expect(text).toContain(`Bạn có 3 cuốn sách sắp đến hạn trả, sớm nhất là ngày ${day}.`);
    expect(text).toContain(`http://${a.host}/tai-khoan#dang-muon`);
    expect(mails[0]!.raw).toContain('Auto-Submitted: auto-generated');
    expect(mails[0]!.raw).not.toMatch(/\{\{|undefined/);
    expect(text).not.toContain(TITLE);
    expect((await messages(who)).map(({ status }) => status)).toEqual(['sent', 'sent', 'sent']);
    expect(await deliver()).toBe(0);
  });

  it('Trả sách trước khi thư đi thì không nhắc; quá hạn thì thay thư "sắp đến hạn"', async () => {
    const [returned, late] = [await reader(), await reader()];
    const [x, y] = [`loans/${randomUUID()}`, `loans/${randomUUID()}`];
    const dueAt = new Date(Date.now() + 86_400_000).toISOString();
    await emit(returned, 'loan.due_soon', x, { dueAt });
    await emit(late, 'loan.due_soon', y, { dueAt });
    await relay();
    await emit(returned, 'loan.returned', x);
    await emit(late, 'loan.overdue', y, { dueAt, personId: late.id, personCode: null });
    await relay();
    expect(await messages(returned)).toEqual([]);
    expect((await messages(late)).map(({ template }) => template)).toEqual(['loan_overdue']);
  });

  it('Sách đặt trước đã về; sự kiện tới quá muộn thì bỏ', async () => {
    const who = await reader();
    await emit(who, 'hold.ready', `holds/${randomUUID()}`, { pickupUntil: new Date(Date.now() + 86_400_000).toISOString() });
    await emit(who, 'hold.ready', `holds/${randomUUID()}`, { pickupUntil: new Date(Date.now() - 1000).toISOString() });
    await emit(who, 'loan.due_soon', `loans/${randomUUID()}`, { dueAt: new Date(Date.now() - 1000).toISOString() });
    await relay();
    await ripe();
    await deliver();
    expect(mails.map(textOf)).toEqual([expect.stringContaining('đang giữ 1 cuốn sách bạn đã đặt trước')]);
  });

  it('Luận văn: giảng viên nhận thư khi có bản chờ duyệt, người nộp nhận thư khi có kết quả', async () => {
    const [student, advisor] = [await reader(), await reader()];
    const [first, second] = [randomUUID(), randomUUID()];
    const change = (id: string, state: string) => emit(student, 'submission.state_changed', `submissions/${id}`, { submissionId: id, advisorCode: advisor.code, state });
    await change(first, 'submitted');
    await change(first, 'advisor_review');
    await change(second, 'changes_requested');
    await relay();
    await ripe();
    await deliver();
    const by = (email: string) => mails.filter(({ to }) => to[0] === email).map(textOf);
    expect(by(advisor.email)).toEqual([expect.stringContaining(`/tai-khoan/luan-van/${first}`)]);
    expect(by(student.email)).toEqual([expect.stringMatching(new RegExp(`trạng thái mới: cần sửa lại[^]*/tai-khoan/luan-van/${second}`))]);
  });

  it('Trường này không gửi thư của trường khác; trường chưa bật thì không ghi, không gửi', async () => {
    const [own, other] = [await reader(a), await reader(b)];
    await notify(own, 'loan_overdue', { dueAt: '2026-01-01' });
    await notify(other, 'loan_overdue', { dueAt: '2026-01-01' });
    await ripe();
    await deliver(b);
    expect(mails.map(({ to, user }) => [to[0], user])).toEqual([[other.email, `thu-${b.slug}`]]);
    await admin.query(`UPDATE platform.feature SET enabled = false WHERE tenant_id = $1`, [a.id]);
    try {
      expect(await deliver(a)).toBe(0);
      await notify(own, 'loan_overdue', { dueAt: '2026-01-01' });
      expect(await messages(own)).toHaveLength(1);
    } finally {
      await admin.query(`UPDATE platform.feature SET enabled = true WHERE tenant_id = $1`, [a.id]);
    }
  });
});

describe('Lựa chọn của bạn đọc', () => {
  it('Tắt email, chưa có địa chỉ hay hồ sơ bị khoá thì bỏ qua', async () => {
    const [off, none, locked] = [await reader(a, { email: false }), await reader(), await reader()];
    await admin.query('UPDATE iam.person SET email = NULL WHERE id = $1', [none.id]);
    await admin.query(`UPDATE iam.person SET status = 'suspended' WHERE id = $1`, [locked.id]);
    for (const who of [off, none, locked]) await notify(who, 'loan_overdue', { dueAt: '2026-01-01' });
    await ripe();
    await deliver();
    expect(mails).toEqual([]);
    for (const who of [off, none, locked]) expect((await messages(who))[0].status).toBe('skipped');
  });

  it('Trong giờ yên lặng thì chờ, hết giờ thì gửi', async () => {
    const clock = (hours: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }).format(Date.now() + hours * 3_600_000);
    const who = await reader(a, { quiet: [clock(-1), clock(1)] });
    await notify(who, 'loan_overdue', { dueAt: '2026-01-01' });
    await ripe();
    expect(await deliver()).toBe(0);
    await admin.query('UPDATE notification.preference SET quiet_from = $2, quiet_to = $3 WHERE person_id = $1', [who.id, clock(1), clock(3)]);
    expect(await deliver()).toBe(1);
  });

  it('Xem và đổi lựa chọn của mình; giá trị sai được chỉ đúng chỗ; đổi sang tiếng Anh thì thư bằng tiếng Anh', async () => {
    const who = await reader(a, { email: null });
    expect((await call(who, 'GET', 'preference')).body).toEqual({ enabled: true, address: who.email, email: true, lang: 'vi', quiet: { from: '21:00', to: '07:00' } });
    expect(Object.keys((await call(who, 'PUT', 'preference', { email: 'có', lang: 'fr', quiet: { from: '25:00', to: '07:00' } })).body.fields)).toEqual(['email', 'lang', 'quiet']);
    expect((await call(who, 'PUT', 'preference', { email: true, lang: 'en', quiet: { from: '07:00', to: '07:00' } })).status).toBe(422);
    const saved = await call(who, 'PUT', 'preference', { email: true, lang: 'en', quiet: null });
    expect(saved).toEqual({ status: 200, body: { enabled: true, address: who.email, email: true, lang: 'en', quiet: null } });
    await notify(who, 'loan_overdue', { dueAt: '2026-01-02T00:00:00Z' });
    await ripe();
    await deliver();
    expect(textOf(mails[0]!)).toContain('Overdue loans: 1. The earliest was due on 02/01/2026.');
  });
});

describe('Khi máy chủ thư hỏng', () => {
  it('Lỗi tạm thời: giữ lại, thử lại sau và gửi đúng một thư; địa chỉ người nhận không nằm trong lỗi', async () => {
    const [one, two] = [await reader(), await reader()];
    for (const who of [one, two]) await notify(who, 'loan_overdue', { dueAt: '2026-01-01' });
    await ripe();
    refuse = () => Object.assign(new Error('quá hạn mức của thuvien@truong.example'), { responseCode: 451 });
    await expect(deliver()).rejects.toThrow('Không gửi được thư');
    for (const who of [one, two]) {
      const [row] = await messages(who);
      expect(row).toMatchObject({ status: 'queued', attempts: 1, last_error: expect.stringContaining('(địa chỉ)') });
      expect(row.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 30_000);
    }
    refuse = () => null;
    await ripe();
    expect(await deliver()).toBe(2);
    expect(mails).toHaveLength(2);
  });

  it('Địa chỉ không có thật thì bỏ ngay, thư của người khác vẫn đi', async () => {
    const [bad, good] = [await reader(), await reader()];
    await admin.query('UPDATE iam.person SET email = $2 WHERE id = $1', [bad.id, `khong-co-${bad.code}@truong.example`]);
    for (const who of [bad, good]) await notify(who, 'loan_overdue', { dueAt: '2026-01-01' });
    await ripe();
    await deliver();
    expect((await messages(bad))[0]).toMatchObject({ status: 'failed', last_error: expect.not.stringContaining(bad.code) });
    expect(mails.map(({ to }) => to[0])).toEqual([good.email]);
  });

  it('Sai mật khẩu thì không mất thư; quá 48 giờ thì bỏ', async () => {
    const who = await reader();
    await notify(who, 'loan_overdue', { dueAt: '2026-01-01' });
    await ripe();
    const file = join(secretsDir, a.slug, 'smtp-password');
    writeFileSync(file, 'sai');
    try {
      await expect(deliver()).rejects.toThrow('Không gửi được thư');
    } finally {
      writeFileSync(file, 'mat-khau-thu');
    }
    expect((await messages(who))[0].status).toBe('queued');
    await admin.query(`UPDATE notification.message SET created_at = now() - interval '49 hours', next_attempt_at = now() WHERE person_id = $1`, [who.id]);
    expect(await deliver()).toBe(0);
    expect((await messages(who))[0]).toMatchObject({ status: 'failed', last_error: expect.stringContaining('Quá 48 giờ') });
  });

  it('Hai worker cùng gửi: mỗi người một thư; worker chết giữa chừng thì thư được gửi lại', async () => {
    const readers = await Promise.all(Array.from({ length: 12 }, () => reader()));
    for (const who of readers) for (let i = 0; i < 3; i++) await notify(who, 'loan_overdue', { dueAt: '2026-01-01' });
    await admin.query(`UPDATE notification.message SET status = 'sending', next_attempt_at = now() - interval '1 second' WHERE person_id = $1`, [readers[0]!.id]);
    await ripe();
    await Promise.all([deliver(), deliver(), deliver()]);
    while (await deliver());
    expect(mails.map(({ to }) => to[0]).sort()).toEqual(readers.map(({ email }) => email).sort());
  });

  it('Worker đang tắt thì trả thư về hàng chờ', async () => {
    const who = await reader();
    await notify(who, 'loan_overdue', { dueAt: '2026-01-01' });
    await ripe();
    await as(a, () => app.get(Mailer, { strict: false }).run(AbortSignal.abort()));
    expect((await messages(who))[0]).toMatchObject({ status: 'queued', attempts: 0 });
    expect(mails).toEqual([]);
  });
});

describe('Mẫu thư', () => {
  it('Mọi mẫu gốc đều dựng được ở hai ngôn ngữ, không còn chỗ điền trống', () => {
    const sender = { library: 'Thư viện <A&B>', origin: 'https://lib.example', color: '#123a63' };
    for (const info of TEMPLATES) for (const lang of ['vi', 'en'] as const) {
      expect(unknownVars(info, info.wording[lang].subject + info.wording[lang].body)).toEqual([]);
      const letter = render(info, info.wording[lang], info.sample, lang, sender);
      expect(Object.values(letter).join()).not.toMatch(/\{\{|\}\}|undefined|Invalid/);
      expect(letter.html).toContain('Thư viện &#60;A&#38;B&#62;');
      expect(letter.html).toContain(`<a href="https://lib.example/tai-khoan`);
    }
    expect(unknownVars(TEMPLATES[0]!, '{{so_cuon}} {{ten_sach}} {{ ngay }}')).toEqual(['{{ten_sach}}', '{{']);
  });

  it('Người quản lý thông báo sửa mẫu, HTML thành chữ thường, dùng lại được mẫu gốc; có nhật ký', async () => {
    const [manager, who] = [await reader(a, { roles: ['notification_admin'], client: 'admin' }), await reader()];
    const find = async () => (await call(manager, 'GET', 'templates')).body.templates.find((t: { key: string }) => t.key === 'loan_overdue');
    const original = (await find()).wordings[0];
    expect(original).toMatchObject({ lang: 'vi', custom: false, preview: { subject: 'Sách đã quá hạn trả' } });

    const wrong = await call(manager, 'PUT', 'templates/loan_overdue/vi', { subject: 'Hai\ndòng', body: 'Cuốn {{ten_sach}}' });
    expect(wrong.status).toBe(422);
    expect(wrong.body.fields).toMatchObject({ subject: expect.stringContaining('một dòng'), body: expect.stringContaining('{{ten_sach}}') });
    expect((await call(manager, 'PUT', 'templates/loan_overdue/vi', { subject: 'Trả sách nhé', body: 'Còn {{so_cuon}} cuốn <b>quá hạn</b>. {{lien_ket}}' })).status).toBe(200);
    expect((await find()).wordings[0]).toMatchObject({ custom: true, subject: 'Trả sách nhé' });
    await notify(who, 'loan_overdue', { dueAt: '2026-01-01' });
    await ripe();
    await deliver();
    expect(textOf(mails[0]!)).toContain('Còn 1 cuốn <b>quá hạn</b>.');
    expect(mails[0]!.raw).not.toMatch(/Content-Type: text\/html[^]*<b>/);

    expect((await call(manager, 'DELETE', 'templates/loan_overdue/vi')).status).toBe(200);
    expect((await find()).wordings[0]).toEqual(original);
    expect((await call(manager, 'PUT', 'templates/khong_co/vi', { subject: 'x', body: 'x' })).status).toBe(404);
    const { rows } = await admin.query(`SELECT action FROM platform.audit_log WHERE actor_id = $1 ORDER BY id`, [manager.id]);
    expect(rows.map(({ action }) => action)).toEqual(['notification.template.updated', 'notification.template.reset']);
  });

  it('Tình trạng gửi thư chỉ có số đếm và lỗi, không có người nhận; vai trò khác không xem được', async () => {
    const [manager, clerk, who] = [await reader(a, { roles: ['notification_admin'], client: 'admin' }), await reader(a, { roles: ['cataloger'], client: 'admin' }), await reader()];
    await admin.query('UPDATE iam.person SET email = $2 WHERE id = $1', [who.id, `khong-co-${who.code}@truong.example`]);
    await notify(who, 'loan_overdue', { dueAt: '2026-01-01' });
    await ripe();
    await deliver();
    const { body } = await call(manager, 'GET', 'status');
    expect(body).toMatchObject({ enabled: true, server: true, week: { waiting: 0, sent: 0, failed: 1, skipped: 0 }, errors: [{ count: 1 }] });
    expect(JSON.stringify(body)).not.toMatch(new RegExp(`${who.code}|${who.id}`));
    for (const path of ['status', 'templates']) expect((await call(clerk, 'GET', path)).status).toBe(403);
  });
});
