import { erasedValues } from '../privacy/public/erased.js';
import { Injectable } from '@nestjs/common';
import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { LineStatus } from '../course/public/sync.js';
import type { PeopleFeed, PersonFeed } from './public/feed.js';

/** Dừng lại hỏi khi một lần định cho ngừng quá tỷ lệ này trên số người đang hoạt động, từ MIN_GUARDED người (docs/04, mục 4.4). */
export const GUARD_SHARE = 0.05;
export const MIN_GUARDED = 20;
const CHUNK = 5_000;

export interface PeopleLine {
  readonly line: number;
  readonly status: LineStatus;
  readonly label: string;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}
export interface PeoplePlan {
  readonly lines: readonly PeopleLine[];
  readonly ignoredColumns: readonly string[];
  /** new, update, same, skip, error đếm theo dòng; stopped, absent, active đếm theo người. */
  readonly summary: Readonly<Record<string, number>>;
  /** Vài người đầu tiên sẽ ngừng hoạt động. */
  readonly stopped: readonly string[];
  readonly needsConfirm: boolean;
  write(tx: Tx): Promise<void>;
}

interface Known {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly email: string | null;
  readonly status: string;
  readonly source: string;
  /** Đã từng có trong dữ liệu Quản lý đào tạo. */
  readonly synced: boolean;
}
interface Range {
  readonly id: string;
  readonly personId: string;
  readonly kind: string;
  readonly orgUnit: string | null;
  readonly from: string;
  /** Ngày đầu tiên không còn hiệu lực. null: chưa biết. */
  readonly until: string | null;
}
interface Added {
  readonly code: string;
  readonly kind: string;
  readonly orgUnit: string | null;
  readonly from: string;
  readonly until: string | null;
}
interface Writes {
  readonly people: { code: string; name: string; email: string | null; status: string }[];
  readonly changed: { id: string; name: string; email: string | null; status: string }[];
  readonly added: Added[];
  readonly moved: { id: string; from: string; until: string | null }[];
  /** Tư cách chưa kịp bắt đầu mà nguồn đã bỏ: xoá, vì không có khoảng ngày nào để kết thúc. */
  readonly dropped: string[];
}

const dayAfter = (day: string) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
const later = (a: string, b: string) => (a > b ? a : b);
const keyOf = (kind: string, orgUnit: string | null) => `${kind}|${orgUnit ?? ''}`;
const STOPS = 'Sẽ ngừng hoạt động';

/** Áp danh sách người học, cán bộ vào iam.person và iam.affiliation (docs/dac-ta/sis.md, mục 5). Không xoá hồ sơ nào. */
@Injectable()
export class PeopleSync {
  async plan(tx: Tx, feed: PeopleFeed, complete: boolean): Promise<PeoplePlan> {
    const [{ today }] = (await tx.query<{ today: string }>(sql`SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS today`)) as [{ today: string }];
    const byCode = new Map<string, PersonFeed[]>();
    for (const { record } of feed.lines) if (record) (byCode.get(record.code) ?? byCode.set(record.code, []).get(record.code)!).push(record);
    const codes = [...byCode.keys()];
    const known = new Map((await tx.query<Known & Record<string, unknown>>(sql`
      SELECT id, external_id AS code, full_name AS name, email, status, source, synced_at IS NOT NULL AS synced FROM iam.person WHERE external_id = ANY (${codes}::text[])`))
      .map((person) => [person.code, person]));
    // Chỉ xét người Quản lý đào tạo từng gửi: người quản trị do người vận hành thêm tay không bị khoá vì vắng mặt.
    const absent = !complete ? [] : (await tx.query<{ id: string; code: string; name: string; status: string }>(sql`
      SELECT id, external_id AS code, full_name AS name, status FROM iam.person
       WHERE source = 'sis' AND synced_at IS NOT NULL AND external_id IS NOT NULL AND status IN ('active', 'suspended') ORDER BY external_id`))
      .filter(({ code }) => !feed.codes.has(code));
    const emails = new Map((await tx.query<{ email: string; code: string | null }>(sql`
      SELECT email, external_id AS code FROM iam.person WHERE email = ANY (${[...byCode.values()].flat().flatMap(({ email }) => email ?? [])}::text[])`))
      .map(({ email, code }) => [email, code]));
    const erased = await erasedValues(tx, 'code', codes);
    const ranges = new Map<string, Range[]>();
    const touched = [...[...known.values()].map(({ id }) => id), ...absent.map(({ id }) => id)];
    for (const range of await tx.query<Range & Record<string, unknown>>(sql`
      SELECT id, person_id AS "personId", kind, org_unit AS "orgUnit", lower(valid)::text AS from, upper(valid)::text AS until
        FROM iam.affiliation WHERE person_id = ANY (${touched}::uuid[]) AND NOT isempty(valid) ORDER BY lower(valid)`)) {
      (ranges.get(range.personId) ?? ranges.set(range.personId, []).get(range.personId)!).push(range);
    }

    const writes: Writes = { people: [], changed: [], added: [], moved: [], dropped: [] };
    const stopped: string[] = [];
    const outcome = new Map<string, { status: LineStatus; warnings: string[] }>();
    for (const [code, records] of byCode) {
      outcome.set(code, feed.broken.has(code)
        ? { status: 'skip', warnings: ['Người này còn dòng khác bị lỗi; sửa dòng đó rồi nhập lại'] }
        : this.person(code, records, { known: known.get(code), ranges, emails, today, writes, stopped, erased }));
    }
    for (const { id, code, name, status } of absent) {
      if (status === 'active') stopped.push(`${code} ${name}`);
      writes.changed.push({ id, name, email: null, status: 'departed' });
      for (const range of ranges.get(id) ?? []) if (range.kind !== 'guest') this.end(range, today, writes);
    }

    const [{ active }] = (await tx.query<{ active: number }>(sql`
      SELECT count(*)::int AS active FROM iam.person WHERE source = 'sis' AND synced_at IS NOT NULL AND status = 'active'`)) as [{ active: number }];
    const seen = new Map<string, number>();
    const lines = feed.lines.map(({ line, record, errors, warnings }): PeopleLine => {
      if (!record) return { line, status: 'error', label: `Dòng ${line}`, errors, warnings };
      const label = `${record.code} ${record.fullName}`;
      const key = `${record.code}|${keyOf(record.kind, record.orgUnit)}`;
      const before = seen.get(key);
      if (before) return { line, status: 'skip', label, errors: [], warnings: [...warnings, `Cùng người, cùng loại và khoa với dòng ${before}`] };
      seen.set(key, line);
      const { status, warnings: about } = outcome.get(record.code)!;
      return { line, status, label, errors: [], warnings: [...warnings, ...about] };
    });
    const count = (status: LineStatus) => lines.filter((line) => line.status === status).length;
    return {
      lines, ignoredColumns: feed.ignored, stopped: stopped.slice(0, 20),
      needsConfirm: active >= MIN_GUARDED && stopped.length > active * GUARD_SHARE,
      summary: {
        new: count('new'), update: count('update'), same: count('same'), skip: count('skip'), error: count('error'),
        stopped: stopped.length, absent: absent.length, active,
      },
      write: (tx) => this.write(tx, writes),
    };
  }

  private person(code: string, records: readonly PersonFeed[], { known, ranges, emails, today, writes, stopped, erased }: {
    known: Known | undefined; ranges: Map<string, Range[]>; emails: Map<string, string | null>; today: string; writes: Writes; stopped: string[]; erased: Set<string>;
  }): { status: LineStatus; warnings: string[] } {
    const warnings: string[] = [];
    // Người đã yêu cầu xoá dữ liệu: không tạo lại hồ sơ cho tới khi người phụ trách dữ liệu cá nhân gỡ dấu (docs/dac-ta/phap-ly-vn.md, mục 3.3).
    if (erased.has(code)) return { status: 'skip', warnings: ['Người này đã yêu cầu xoá dữ liệu cá nhân; không tạo lại hồ sơ'] };
    // Còn một tư cách đang hoạt động thì người đó còn hoạt động: tốt nghiệp đại học rồi học tiếp cao học.
    const status = (['active', 'suspended', 'departed'] as const).find((one) => records.some((r) => r.status === one))!;
    if (!known && status === 'departed') return { status: 'skip', warnings: ['Đã nghỉ và chưa có hồ sơ; không tạo'] };
    if (known && (known.source !== 'sis' || known.status === 'erased')) {
      return { status: 'skip', warnings: [known.status === 'erased' ? 'Hồ sơ đã xoá danh tính' : 'Hồ sơ do thư viện hoặc phòng nhân sự quản lý; không sửa theo tệp'] };
    }
    const { fullName: name } = records.find((r) => r.status === status)!;
    let email = records.find((r) => r.email)?.email ?? known?.email ?? null;
    if (email && email !== known?.email) {
      if (emails.has(email) && emails.get(email) !== code) {
        warnings.push(`Email ${email} đã thuộc hồ sơ khác; ${known?.email ? 'giữ email cũ' : 'để trống'}`);
        email = known?.email ?? null;
      } else emails.set(email, code); // người sau trong cùng tệp không lấy lại được
    }
    if (known && known.status !== status) {
      if (known.status === 'active') stopped.push(`${code} ${known.name}`);
      warnings.push(status === 'active' ? 'Hoạt động trở lại' : STOPS);
    }

    const size = () => writes.added.length + writes.moved.length + writes.dropped.length;
    const before = size();
    const current = (known && ranges.get(known.id)) ?? [];
    const wanted = new Map<string, PersonFeed>();
    for (const record of records) {
      const key = keyOf(record.kind, record.orgUnit);
      if (record.status !== 'departed' && !wanted.has(key)) wanted.set(key, record);
    }
    for (const [key, record] of wanted) this.place(code, record, current.filter((range) => keyOf(range.kind, range.orgUnit) === key), today, writes);
    for (const range of current) if (range.kind !== 'guest' && !wanted.has(keyOf(range.kind, range.orgUnit))) this.end(range, today, writes);

    if (!known) {
      writes.people.push({ code, name, email, status });
      return { status: 'new', warnings };
    }
    const changed = known.name !== name || known.email !== email || known.status !== status || !known.synced;
    if (changed) writes.changed.push({ id: known.id, name, email, status });
    return { status: changed || size() !== before ? 'update' : 'same', warnings };
  }

  /** Đưa một tư cách về đúng khoảng ngày của nguồn, không chồng lên lịch sử đã có của chính tư cách đó. */
  private place(code: string, { kind, orgUnit, from, to }: PersonFeed, same: readonly Range[], today: string, writes: Writes): void {
    const until = to && dayAfter(to);
    const last = same.at(-1);
    const floor = same.slice(0, -1).reduce((max, range) => later(max, range.until ?? ''), '');
    if (last && (last.until === null || last.until > today)) {
      const start = later(from ?? last.from, floor);
      if ((start !== last.from || until !== last.until) && (until === null || until > start)) writes.moved.push({ id: last.id, from: start, until });
      return;
    }
    // Tư cách cũ đã kết thúc: nguồn cũng nói đã kết thúc thì thôi, còn không thì mở khoảng mới nối tiếp.
    if (last && until !== null && until <= later(today, last.until!)) return;
    const start = last ? later(from ?? today, last.until!) : from ?? (until !== null && until <= today ? to! : today);
    writes.added.push({ code, kind, orgUnit, from: start, until });
  }

  private end({ id, from, until }: Range, today: string, writes: Writes): void {
    if (until !== null && until <= today) return;
    if (from < today) writes.moved.push({ id, from, until: today });
    else writes.dropped.push(id);
  }

  private async write(tx: Tx, { people, changed, added, moved, dropped }: Writes): Promise<void> {
    for (const part of chunks(people)) {
      await tx.query(sql`
        INSERT INTO iam.person (external_id, full_name, email, status, source, synced_at)
        SELECT code, name, email, status, 'sis', now()
          FROM unnest(${part.map((p) => p.code)}::text[], ${part.map((p) => p.name)}::text[], ${part.map((p) => p.email)}::text[],
                      ${part.map((p) => p.status)}::text[]) AS x(code, name, email, status)`);
    }
    for (const part of chunks(changed)) {
      // coalesce: người vắng mặt chỉ đổi trạng thái, email giữ nguyên.
      await tx.query(sql`
        UPDATE iam.person p SET full_name = x.name, email = coalesce(x.email, p.email), status = x.status, synced_at = now()
          FROM unnest(${part.map((p) => p.id)}::uuid[], ${part.map((p) => p.name)}::text[], ${part.map((p) => p.email)}::text[],
                      ${part.map((p) => p.status)}::text[]) AS x(id, name, email, status)
         WHERE p.id = x.id AND p.source = 'sis' AND p.status <> 'erased'`);
    }
    for (const part of chunks(dropped)) await tx.query(sql`DELETE FROM iam.affiliation WHERE id = ANY (${part}::uuid[])`);
    for (const part of chunks(moved)) {
      await tx.query(sql`
        UPDATE iam.affiliation a SET valid = daterange(x.start, x.until)
          FROM unnest(${part.map((r) => r.id)}::uuid[], ${part.map((r) => r.from)}::date[], ${part.map((r) => r.until)}::date[]) AS x(id, start, until)
         WHERE a.id = x.id`);
    }
    for (const part of chunks(added)) {
      await tx.query(sql`
        INSERT INTO iam.affiliation (person_id, kind, org_unit, valid)
        SELECT p.id, x.kind, x.unit, daterange(x.start, x.until)
          FROM unnest(${part.map((r) => r.code)}::text[], ${part.map((r) => r.kind)}::text[], ${part.map((r) => r.orgUnit)}::text[],
                      ${part.map((r) => r.from)}::date[], ${part.map((r) => r.until)}::date[]) AS x(code, kind, unit, start, until)
          JOIN iam.person p ON p.external_id = x.code`);
    }
  }
}

function* chunks<T>(all: readonly T[]): Generator<readonly T[]> {
  for (let i = 0; i < all.length; i += CHUNK) yield all.slice(i, i + CHUNK);
}
