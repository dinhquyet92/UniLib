import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ClientIp } from '../src/http/client-ip.js';
import { type Context, decide, type Resource, type Subject } from '../src/modules/access/decide.js';
import { today } from '../src/modules/access/public.js';
import { createSchool } from './schools.js';

const COURSE = randomUUID();
const context: Context = { today: '2027-03-10', onsite: false, pagesPerHour: 1000 };
const member: Subject = { signedIn: true, personId: 'p', affiliations: ['undergraduate'], courseIds: [COURSE] };
const guest: Subject = { signedIn: true, personId: null, affiliations: [], courseIds: [] };
const nobody: Subject = { ...guest, signedIn: false };
const base: Resource = {
  published: true, level: 'read_online', hasFile: true, licenceFrom: '2027-01-01', licenceUntil: '2028-01-01', embargoUntil: null,
  affiliations: null, courseIds: null, onsiteOnly: false, reviewing: false, restricted: false, cleared: false, exception: false, allowDownload: false, copies: { limit: null, inUse: 0, mine: false },
};
const reason = (change: Partial<Resource>, subject = member, extra: Partial<Context> = {}, action: 'read' | 'download' = 'read') =>
  decide(subject, action, { ...base, ...change }, { ...context, ...extra }).reason;

describe('Quyết định quyền đọc', () => {
  it('Mỗi điều kiện sai cho đúng một lý do', () => {
    expect(reason({})).toBe('ok');
    expect(reason({ published: false })).toBe('withdrawn');
    expect(reason({ level: null })).toBe('closed');
    expect(reason({ level: 'closed' })).toBe('closed');
    expect(reason({ hasFile: false })).toBe('closed');
    expect(reason({ licenceFrom: '2027-03-11' })).toBe('licence_not_started');
    expect(reason({ licenceUntil: '2027-03-10' })).toBe('licence_expired'); // ngày cuối không gồm
    expect(reason({ licenceUntil: '2027-03-11' })).toBe('ok');
    expect(reason({ embargoUntil: '2027-03-11' })).toBe('embargo');
    expect(reason({ embargoUntil: '2027-03-10' })).toBe('ok'); // đúng ngày thì đọc được
    expect(reason({}, nobody)).toBe('sign_in');
    expect(reason({}, guest)).toBe('not_member');
    expect(reason({ affiliations: ['lecturer'] })).toBe('affiliation');
    expect(reason({ affiliations: [] })).toBe('affiliation');
    expect(reason({ courseIds: [randomUUID()] })).toBe('course');
    expect(reason({ courseIds: [COURSE] })).toBe('ok');
    expect(reason({ onsiteOnly: true })).toBe('offsite');
    expect(reason({ onsiteOnly: true }, member, { onsite: true })).toBe('ok');
  });

  it('Tài liệu mở không cần đăng nhập, trừ khi giới hạn nhóm hay học phần', () => {
    expect(reason({ level: 'open' }, nobody)).toBe('ok');
    expect(reason({ level: 'open', affiliations: ['lecturer'] }, nobody)).toBe('sign_in');
    expect(reason({ level: 'open', onsiteOnly: true }, nobody)).toBe('offsite');
  });

  it('Mượn số: hết chỗ thì từ chối, người đang giữ chỗ thì vẫn đọc', () => {
    const full = { level: 'controlled_loan', copies: { limit: 2, inUse: 2, mine: false } } as const;
    expect(reason(full)).toBe('no_copies');
    expect(reason({ ...full, copies: { ...full.copies, mine: true } })).toBe('ok');
    expect(reason({ ...full, copies: { ...full.copies, inUse: 1 } })).toBe('ok');
    expect(reason({ ...full, level: 'read_online' })).toBe('ok');
  });

  it('Sai nhiều điều một lúc: báo theo đúng thứ tự trong thiết kế', () => {
    const order: [Partial<Resource>, string][] = [
      [{ published: false }, 'withdrawn'], [{ licenceUntil: '2027-02-01' }, 'licence_expired'], [{ embargoUntil: '2027-12-01' }, 'embargo'],
      [{ affiliations: ['lecturer'] }, 'affiliation'], [{ courseIds: [] }, 'course'], [{ onsiteOnly: true }, 'offsite'],
      [{ copies: { limit: 1, inUse: 1, mine: false } }, 'no_copies'],
    ];
    for (let i = 0; i < order.length; i++) {
      const change = Object.assign({ level: 'controlled_loan' }, ...order.slice(i).map(([part]) => part));
      expect(reason(change)).toBe(order[i]?.[1]);
    }
  });

  it('Tải về và nghĩa vụ theo mức truy cập', () => {
    const kinds = (change: Partial<Resource>, subject = member) =>
      decide(subject, 'read', { ...base, ...change }, context).obligations.map(({ kind }) => kind);
    expect(reason({ level: 'open' }, nobody, {}, 'download')).toBe('ok');
    expect(reason({ level: 'authenticated', allowDownload: true }, member, {}, 'download')).toBe('ok');
    expect(reason({ level: 'authenticated' }, member, {}, 'download')).toBe('no_download');
    expect(reason({ level: 'read_online', allowDownload: true }, member, {}, 'download')).toBe('no_download');
    expect(reason({ level: 'controlled_loan', allowDownload: true }, member, {}, 'download')).toBe('no_download');
    expect(kinds({ level: 'open' })).toEqual([]);
    expect(kinds({ level: 'authenticated', allowDownload: true })).toEqual(['watermark', 'max_pages_per_hour']);
    expect(kinds({ level: 'read_online' })).toEqual(['watermark', 'no_download', 'max_pages_per_hour']);
  });
});

describe('Ngoại lệ của yêu cầu bản sao đã duyệt', () => {
  const day = [null, '2027-03-10', '2027-03-11'] as const; // không có, đúng hôm nay, ngày mai
  const combos: Resource[] = [];
  for (const published of [true, false])
    for (const level of ['open', 'authenticated', 'read_online', 'controlled_loan', 'closed', null] as const)
      for (const hasFile of [true, false])
        for (const licenceFrom of day)
          for (const licenceUntil of day)
            for (const embargoUntil of day)
              for (const [affiliations, courseIds, onsiteOnly] of [
                [null, null, false], [['lecturer'], null, false], [null, [], false], [null, null, true], [['lecturer'], [], true],
              ] as const)
                for (const allowDownload of [true, false])
                  for (const inUse of [0, 1])
                    combos.push({
                      ...base, published, level, hasFile, licenceFrom, licenceUntil, embargoUntil, affiliations, courseIds, onsiteOnly, allowDownload,
                      copies: { limit: 1, inUse, mine: false },
                    });

  it('Chỉ mở tải về, và chỉ khi đã công bố, có tệp, giấy phép trong hạn và cho tải, mức không đóng', () => {
    const opened = new Set<string>();
    for (const plain of combos) {
      const with_ = { ...plain, exception: true };
      const why = JSON.stringify(plain);
      const before = decide(member, 'download', plain, context);
      const after = decide(member, 'download', with_, context);
      const may = plain.published && plain.hasFile && plain.level !== null && plain.level !== 'closed' && plain.allowDownload
        && (plain.licenceFrom === null || plain.licenceFrom <= context.today) && (plain.licenceUntil === null || context.today < plain.licenceUntil);
      if (may) {
        expect(after, why).toEqual({ allow: true, reason: 'ok', obligations: [] });
        opened.add(before.reason);
      } else expect(after, why).toEqual(before);
    }
    for (const reason of ['embargo', 'affiliation', 'course', 'offsite']) expect(opened).toContain(reason);
  });

  it('Không đổi gì cho việc đọc, cho khách, cho người chưa có hồ sơ', () => {
    for (const plain of combos) {
      const with_ = { ...plain, exception: true };
      expect(decide(member, 'read', with_, context)).toEqual(decide(member, 'read', plain, context));
      for (const who of [guest, nobody])
        for (const action of ['read', 'download'] as const) expect(decide(who, action, with_, context)).toEqual(decide(who, action, plain, context));
    }
  });

  it('Người duyệt luận văn có thêm ngoại lệ cũng không tải được bản chưa công bố', () => {
    expect(reason({ published: false, reviewing: true, exception: true, allowDownload: true }, member, {}, 'download')).toBe('withdrawn');
  });

  it('Tài liệu hạn chế: chỉ người có repository_restricted đọc thử được, không ai đọc theo đường thường', () => {
    const review = { published: false, level: null, reviewing: true, restricted: true } as const;
    expect(reason({ ...review, cleared: true })).toBe('ok');
    expect(reason(review)).toBe('withdrawn'); // GVHD, thủ thư kho số không có vai trò
    expect(reason({ ...review, cleared: true }, nobody)).toBe('withdrawn');
    expect(reason({ ...review, cleared: true }, member, {}, 'download')).toBe('withdrawn');
    expect(reason({ published: false, restricted: true, cleared: true })).toBe('withdrawn'); // có vai trò nhưng chưa xin đọc thử
    for (const level of ['open', 'authenticated', 'read_online', 'controlled_loan'] as const) {
      expect(reason({ level, restricted: true, cleared: true }), level).toBe('closed');
      expect(reason({ level, restricted: true, exception: true, allowDownload: true }, member, {}, 'download'), level).toBe('closed');
    }
  });
});

describe('Địa chỉ của bạn đọc', () => {
  const ip = new ClientIp(['10.0.0.0/8', '::1', '127.0.0.1']);
  it('Chỉ tin X-Forwarded-For do proxy của mình ghi, bỏ phần người gửi tự viết', () => {
    expect(ip.of('10.0.0.1', '203.0.113.7')).toBe('203.0.113.7');
    expect(ip.of('::ffff:10.0.0.1', '1.2.3.4, 203.0.113.7, 10.9.9.9')).toBe('203.0.113.7');
    expect(ip.of('203.0.113.7', '192.168.1.1')).toBe('203.0.113.7'); // người lạ tự gắn header
    expect(ip.of('10.0.0.1', 'rác')).toBeNull();
    expect(ip.of('10.0.0.1', undefined)).toBeNull();
    expect(new ClientIp([]).of('10.0.0.1', '192.168.1.1')).toBe('10.0.0.1');
  });
});

describe('Khớp với nhãn của tìm kiếm', () => {
  let admin: Pool;
  const SLOW = 90_000;
  beforeAll(() => {
    admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 1 });
  }, SLOW);
  afterAll(() => admin.end(), SLOW);

  it('Với mọi tổ hợp chính sách, view access.online_object và decide() nói cùng một điều', async () => {
    const school = await createSchool(admin, 'nh');
    const day = today();
    const shift = (days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
    const combos: { id: string; resource: Resource }[] = [];
    for (const level of ['open', 'authenticated', 'read_online', 'controlled_loan', 'closed'] as const)
      for (const [from, until] of [[-5, null], [-5, 0], [-5, 1], [1, null], [0, 5]] as const)
        for (const embargo of [null, -1, 0, 1, 9] as const)
          for (const [affiliations, courseIds, onsiteOnly] of [
            [null, null, false], [['lecturer'], null, false], [null, [COURSE], false], [null, null, true],
          ] as const)
            for (const hasFile of [true, false])
              combos.push({
                id: randomUUID(),
                resource: {
                  ...base, level, hasFile, affiliations, courseIds, onsiteOnly, licenceFrom: shift(from),
                  licenceUntil: until === null ? null : shift(until), embargoUntil: embargo === null ? null : shift(embargo),
                },
              });
    await admin.query('BEGIN');
    for (const { id, resource: r } of combos) {
      await admin.query(
        `WITH o AS (INSERT INTO repository.digital_object (tenant_id, id, instance_id, label) VALUES ($1, $2, $3, 'x') RETURNING id),
              l AS (INSERT INTO access.licence (tenant_id, name, basis, valid) VALUES ($1, 'x', 'author_grant', daterange($4::date, $5::date)) RETURNING id)
         INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, affiliations, course_ids, onsite_only, embargo_until)
         SELECT $1, o.id, l.id, $6, $7, $8::uuid[], $9, $10 FROM o, l`,
        [school.id, id, school.instanceId, r.licenceFrom, r.licenceUntil, r.level, r.affiliations, r.courseIds, r.onsiteOnly, r.embargoUntil],
      );
      await admin.query(
        `INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
         VALUES ($1, $2, 1, $3, $4, 'application/pdf', 1, sha256('x'), $5)`,
        // Không có bản đọc sạch: hoặc mới có bản gốc, hoặc bản đọc bị nhiễm.
        [school.id, id, r.hasFile || r.onsiteOnly ? 'reading' : 'original', id, r.hasFile || !r.onsiteOnly ? 'clean' : 'infected'],
      );
    }
    await admin.query('COMMIT');
    const { rows } = await admin.query(
      `SELECT digital_object_id AS id, access FROM access.online_object WHERE tenant_id = $1 AND ready @> $2::date`,
      [school.id, day],
    );
    const label = new Map(rows.map((row) => [row.id, row.access]));
    const everything: Subject = { ...member, affiliations: ['lecturer'] };
    const now = { ...context, today: day };
    for (const { id, resource } of combos) {
      const allowed = (subject: Subject, onsite: boolean) => decide(subject, 'read', resource, { ...now, onsite }).allow;
      const expected = !allowed(everything, true) ? undefined
        : allowed(nobody, false) ? 'open'
        : allowed({ ...member, affiliations: [], courseIds: [] }, false) && resource.level !== 'controlled_loan' ? 'signed_in'
        : 'restricted';
      expect(label.get(id), JSON.stringify(resource)).toBe(expected);
    }
    expect(new Set(label.values())).toEqual(new Set(['open', 'signed_in', 'restricted']));
  }, SLOW); // chạy cả lưới tổ hợp chính sách: gặp máy bận (CI, kiem-tra song song) thì quá 20 giây mặc định
});
