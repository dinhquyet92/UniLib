import { erasedValues } from '../privacy/public/erased.js';
import { createHash } from 'node:crypto';
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { CsvError, fold } from './csv.js';
import {
  type Citation, type EnrolmentFeed, type Feed, type FeedKind, type FeedLine, readEnrolments, readReadings, readSections,
  type ReadingFeed, type SectionFeed,
} from './feed.js';
import { type Match, matchCitation } from './matching.js';
import { readingListUpdated } from './reading-events.js';

export type LineStatus = 'new' | 'update' | 'same' | 'skip' | 'error';
export interface PlanLine {
  readonly line: number;
  readonly status: LineStatus;
  readonly label: string;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  /** Chỉ với danh mục tài liệu: kết quả đối chiếu sẽ ghi. */
  readonly match?: { readonly kind: Match['kind'] | 'kept'; readonly title: string | null; readonly id: string | null };
}
export interface SectionChange {
  readonly code: string;
  readonly course: string;
  readonly before: number;
  readonly add: number;
  readonly remove: number;
  readonly removed: readonly string[];
  readonly guarded: boolean;
}
export interface Plan {
  readonly kind: FeedKind;
  readonly lines: readonly PlanLine[];
  readonly ignoredColumns: readonly string[];
  readonly summary: Readonly<Record<string, number>>;
  /** Danh sách lớp: thay đổi theo từng lớp. */
  readonly sections?: readonly SectionChange[];
  /** Danh mục tài liệu: dòng đang có mà tệp không nhắc tới. Được giữ nguyên. */
  readonly absent?: readonly { readonly course: string; readonly title: string }[];
  /** Cầu dao danh sách lớp: phải xác nhận mới nhập được. */
  readonly needsConfirm: boolean;
}
export interface Applied {
  /** null: cầu dao chặn, chưa ghi gì. */
  readonly importId: string | null;
  readonly summary: Readonly<Record<string, number>>;
  readonly plan: Plan;
}
interface Planned extends Plan {
  write(tx: Tx, importId: string): Promise<void>;
}

/** Bỏ người khỏi lớp: dừng lại hỏi khi quá tỷ lệ này ở lớp từ MIN_GUARDED người. Giả định, docs/15 mục 15.12. */
export const GUARD_SHARE = 0.2;
export const MIN_GUARDED = 10;
const MAX_LIST = 20;

const count = (lines: readonly PlanLine[], status: LineStatus) => lines.filter((line) => line.status === status).length;
const tally = (lines: readonly PlanLine[]) => ({
  new: count(lines, 'new'), update: count(lines, 'update'), same: count(lines, 'same'), skip: count(lines, 'skip'), error: count(lines, 'error'),
});
const ok = <T>(line: FeedLine<T>): line is FeedLine<T> & { record: T } => line.record !== null;

/** Khoá đối chiếu của một dòng đề cương: cùng học phần, nhan đề không dấu, năm, ISBN là cùng một dòng. */
export function citationKey(courseCode: string, citation: Citation): string {
  const title = fold(citation.title).replace(/[^a-z0-9]+/g, ' ').trim();
  return createHash('sha256').update(JSON.stringify([courseCode, title, citation.year, [...citation.isbn].sort()])).digest('hex').slice(0, 32);
}

/**
 * Áp dữ liệu học phần vào course.*. Không biết dữ liệu đến từ CSV hay API (docs/15, mục 15.4): nguồn chỉ cần
 * đưa vào Feed đã chuẩn hoá, qua apply(). Mỗi lần nhập là một giao dịch: đứt giữa chừng thì không ghi gì, gửi lại là đủ.
 */
@Injectable()
export class CourseSync {
  constructor(@Inject(Database) private readonly db: Database) {}

  async preview(kind: FeedKind, data: Buffer): Promise<Plan & { digest: string }> {
    const feed = read(kind, data);
    const { write: _, ...plan } = await this.db.transaction((tx) => this.plan(tx, kind, feed));
    return { ...plan, digest: digestOf(kind, data) };
  }

  async run(kind: FeedKind, data: Buffer, options: { digest: string; fileName: string; confirm: boolean }, user: Principal) {
    if (digestOf(kind, data) !== options.digest) throw invalid({ file: 'Tệp đã thay đổi sau khi xem trước. Hãy xem trước lại.' });
    const actor = actorOf(user);
    const feed = read(kind, data);
    const { importId, summary } = await this.apply(kind, feed, { fileName: options.fileName, confirm: options.confirm, actor });
    if (!importId) {
      throw new ConflictException({ code: 'confirm', message: 'Lần nhập này bỏ nhiều người khỏi lớp. Hãy kiểm tra lại rồi tích ô xác nhận.' });
    }
    return { importId, summary };
  }

  /**
   * Ghi một Feed đã đọc sẵn. `actor` null: việc nền đồng bộ (module sis). Cầu dao bật mà chưa xác nhận thì không ghi gì và
   * `importId` là null.
   */
  apply(kind: FeedKind, feed: Feed<unknown>, options: { fileName: string; confirm: boolean; actor: string | null }): Promise<Applied> {
    const { fileName, actor } = options;
    return this.db.transaction(async (tx) => {
      const plan = await this.plan(tx, kind, feed);
      const summary = { ...plan.summary };
      if (plan.needsConfirm && !options.confirm) return { importId: null, summary, plan };
      const [batch] = await tx.query<{ id: string }>(sql`
        INSERT INTO course.feed_import (kind, source, file_name, summary, created_by)
        VALUES (${kind}, ${actor === null ? 'api' : 'csv'}, ${fileName}, ${JSON.stringify(summary)}, ${actor}) RETURNING id`);
      await plan.write(tx, batch!.id);
      await audit(tx, actor, `course.import.${kind}`, batch!.id, { file: fileName, summary });
      return { importId: batch!.id, summary, plan };
    });
  }

  recent() {
    return this.db.transaction((tx) =>
      tx.query(sql`
        SELECT f.id, f.kind, f.source, f.file_name AS "fileName", f.summary, f.created_at AS "createdAt", p.full_name AS by
          FROM course.feed_import f LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (f.tenant_id, f.created_by)
         ORDER BY f.id DESC LIMIT 10`),
    );
  }

  private plan(tx: Tx, kind: FeedKind, feed: Feed<unknown>): Promise<Planned> {
    if (kind === 'sections') return this.planSections(tx, feed as Feed<SectionFeed>);
    if (kind === 'enrolments') return this.planEnrolments(tx, feed as Feed<EnrolmentFeed>);
    return this.planReadings(tx, feed as Feed<ReadingFeed>);
  }

  private async planSections(tx: Tx, feed: Feed<SectionFeed>): Promise<Planned> {
    const records = feed.lines.filter(ok).map(({ record }) => record);
    const courses = new Map((await tx.query<{ code: string; vi: string; en: string | null; orgUnit: string | null }>(sql`
      SELECT code, title->>'vi' AS vi, title->>'en' AS en, org_unit AS "orgUnit" FROM course.course
       WHERE code = ANY (${[...new Set(records.map((r) => r.courseCode))]}::text[])`)).map((row) => [row.code, row]));
    const sections = new Map((await tx.query<{ code: string; course: string; term: string; from: string; to: string; size: number | null }>(sql`
      SELECT s.external_id AS code, c.code AS course, s.term, lower(s.valid)::text AS from, (upper(s.valid) - 1)::text AS to, s.planned_size AS size
        FROM course.section s JOIN course.course c ON (c.tenant_id, c.id) = (s.tenant_id, s.course_id)
       WHERE s.external_id = ANY (${records.map((r) => r.sectionCode)}::text[])`)).map((row) => [row.code, row]));

    const firstOfCourse = new Map<string, SectionFeed>();
    const touched = new Set<string>();
    const lines: PlanLine[] = feed.lines.map((line) => {
      const label = line.record ? `${line.record.courseCode} · lớp ${line.record.sectionCode}` : `Dòng ${line.line}`;
      if (!ok(line)) return { line: line.line, status: 'error', label, errors: line.errors, warnings: line.warnings };
      const r = line.record;
      if (line.warnings.some((w) => w.startsWith('Lặp lại'))) return { line: line.line, status: 'skip', label, errors: [], warnings: line.warnings };
      const course = firstOfCourse.get(r.courseCode) ?? r;
      firstOfCourse.set(r.courseCode, course);
      const old = sections.get(r.sectionCode);
      if (old && old.course !== r.courseCode) {
        return { line: line.line, status: 'error', label, warnings: line.warnings,
          errors: [`Lớp ${r.sectionCode} đang thuộc học phần ${old.course}, không chuyển sang học phần khác được`] };
      }
      const known = courses.get(r.courseCode);
      const courseChanged = !known || (!touched.has(r.courseCode) &&
        (known.vi !== course.courseTitle || known.en !== course.courseTitleEn || known.orgUnit !== course.orgUnit));
      touched.add(r.courseCode);
      const sectionChanged = !old || old.term !== r.term || old.from !== r.from || old.to !== r.to || old.size !== r.plannedSize;
      const status: LineStatus = !old ? 'new' : sectionChanged || courseChanged ? 'update' : 'same';
      return { line: line.line, status, label: `${label} · ${r.term}`, errors: [], warnings: line.warnings };
    });
    const valid = feed.lines.filter((line, i) => ok(line) && lines[i]!.status !== 'error' && lines[i]!.status !== 'skip').map(({ record }) => record!);
    const newCourses = [...firstOfCourse.keys()].filter((code) => !courses.has(code)).length;
    return {
      kind: 'sections', lines, ignoredColumns: feed.ignored, needsConfirm: false,
      summary: { ...tally(lines), courses: firstOfCourse.size, newCourses },
      write: async (tx) => {
        if (!valid.length) return;
        const list = [...new Map(valid.map((r) => [r.courseCode, firstOfCourse.get(r.courseCode)!])).values()];
        await tx.query(sql`
          INSERT INTO course.course (code, title, org_unit, synced_at)
          SELECT code, jsonb_strip_nulls(jsonb_build_object('vi', vi, 'en', en)), unit, now()
            FROM unnest(${list.map((c) => c.courseCode)}::text[], ${list.map((c) => c.courseTitle)}::text[],
                        ${list.map((c) => c.courseTitleEn)}::text[], ${list.map((c) => c.orgUnit)}::text[]) AS x(code, vi, en, unit)
          ON CONFLICT (tenant_id, code) DO UPDATE SET title = EXCLUDED.title, org_unit = EXCLUDED.org_unit, synced_at = now()`);
        await tx.query(sql`
          INSERT INTO course.section (course_id, external_id, term, valid, planned_size, synced_at)
          SELECT c.id, x.code, x.term, daterange(x.f, x.t, '[]'), x.size, now()
            FROM unnest(${valid.map((r) => r.sectionCode)}::text[], ${valid.map((r) => r.courseCode)}::text[], ${valid.map((r) => r.term)}::text[],
                        ${valid.map((r) => r.from)}::date[], ${valid.map((r) => r.to)}::date[], ${valid.map((r) => r.plannedSize)}::int[])
                 AS x(code, course, term, f, t, size)
            JOIN course.course c ON c.code = x.course
          ON CONFLICT (tenant_id, external_id) DO UPDATE
             SET term = EXCLUDED.term, valid = EXCLUDED.valid, planned_size = EXCLUDED.planned_size, synced_at = now()
           WHERE course.section.course_id = EXCLUDED.course_id`);
      },
    };
  }

  private async planEnrolments(tx: Tx, feed: Feed<EnrolmentFeed>): Promise<Planned> {
    const records = feed.lines.filter(ok).map(({ record }) => record);
    const sections = new Map((await tx.query<{ id: string; code: string; course: string }>(sql`
      SELECT s.id, s.external_id AS code, c.code AS course FROM course.section s
        JOIN course.course c ON (c.tenant_id, c.id) = (s.tenant_id, s.course_id)
       WHERE s.external_id = ANY (${[...new Set(records.map((r) => r.sectionCode))]}::text[])`)).map((row) => [row.code, row]));
    const people = new Map((await tx.query<{ id: string; code: string; name: string; status: string }>(sql`
      SELECT id, external_id AS code, full_name AS name, status FROM iam.person
       WHERE external_id = ANY (${[...new Set(records.map((r) => r.personCode))]}::text[])`)).map((row) => [row.code, row]));
    const erased = await erasedValues(tx, 'code', [...new Set(records.map((r) => r.personCode))]);
    const emailOwners = new Map((await tx.query<{ email: string; code: string | null }>(sql`
      SELECT email, external_id AS code FROM iam.person WHERE email = ANY (${records.flatMap((r) => r.email ?? [])}::text[])`))
      .map((row) => [row.email, row.code]));
    const current = await tx.query<{ section: string; code: string | null; name: string; role: string }>(sql`
      SELECT s.external_id AS section, p.external_id AS code, p.full_name AS name, e.role FROM course.enrolment e
        JOIN course.section s ON (s.tenant_id, s.id) = (e.tenant_id, e.section_id)
        JOIN iam.person p ON (p.tenant_id, p.id) = (e.tenant_id, e.person_id)
       WHERE e.section_id = ANY (${[...sections.values()].map((s) => s.id)}::uuid[])`);
    const have = new Set(current.map((row) => `${row.section}|${row.code}|${row.role}`));

    const wanted = new Map<string, EnrolmentFeed>();
    const created = new Map<string, EnrolmentFeed>();
    const lines: PlanLine[] = feed.lines.map((line) => {
      const label = line.record ? `${line.record.personCode} ${line.record.fullName} · lớp ${line.record.sectionCode}` : `Dòng ${line.line}`;
      if (!ok(line)) return { line: line.line, status: 'error', label, errors: line.errors, warnings: line.warnings };
      const r = line.record;
      if (!sections.has(r.sectionCode)) {
        return { line: line.line, status: 'error', label, warnings: line.warnings,
          errors: [`Chưa có lớp ${r.sectionCode}. Hãy nhập tệp học phần và lớp học phần trước.`] };
      }
      if (erased.has(r.personCode)) {
        return { line: line.line, status: 'skip', label, errors: [], warnings: [...line.warnings, 'Người này đã yêu cầu xoá dữ liệu cá nhân; không tạo lại hồ sơ'] };
      }
      const key = `${r.sectionCode}|${r.personCode}|${r.role}`;
      if (wanted.has(key)) return { line: line.line, status: 'skip', label, errors: [], warnings: line.warnings };
      wanted.set(key, r);
      const warnings = [...line.warnings];
      const person = people.get(r.personCode);
      if (person && fold(person.name) !== fold(r.fullName)) warnings.push(`Hệ thống ghi tên là “${person.name}”; không sửa theo tệp`);
      if (person && person.status !== 'active') warnings.push('Hồ sơ này đang không hoạt động');
      if (!person) {
        const owner = r.email ? emailOwners.get(r.email) : undefined;
        if (owner !== undefined && owner !== r.personCode) warnings.push('Email đã thuộc hồ sơ khác; tạo hồ sơ mới không kèm email');
        if (!created.has(r.personCode)) {
          created.set(r.personCode, owner !== undefined && owner !== r.personCode ? { ...r, email: null } : r);
          warnings.push('Chưa có hồ sơ; sẽ tạo mới để lần đầu đăng nhập nối được theo mã');
        }
      }
      return { line: line.line, status: have.has(key) ? 'same' : 'new', label, errors: [], warnings };
    });

    const changes: SectionChange[] = [...new Set([...wanted.values()].map((r) => r.sectionCode))].map((code) => {
      const before = current.filter((row) => row.section === code);
      const removed = before.filter((row) => !wanted.has(`${row.section}|${row.code}|${row.role}`));
      const add = [...wanted.keys()].filter((key) => key.startsWith(`${code}|`) && !have.has(key)).length;
      return {
        code, course: sections.get(code)!.course, before: before.length, add, remove: removed.length,
        removed: removed.slice(0, MAX_LIST).map((row) => `${row.code ?? ''} ${row.name}`.trim()),
        guarded: before.length >= MIN_GUARDED && removed.length > before.length * GUARD_SHARE,
      };
    });
    const wantedList = [...wanted.values()];
    return {
      kind: 'enrolments', lines, ignoredColumns: feed.ignored, sections: changes,
      needsConfirm: changes.some(({ guarded }) => guarded),
      summary: { ...tally(lines), sections: changes.length, people: created.size, removed: changes.reduce((n, c) => n + c.remove, 0) },
      write: async (tx) => {
        const fresh = [...created.values()];
        if (fresh.length) {
          await tx.query(sql`
            INSERT INTO iam.person (external_id, full_name, email, source, synced_at)
            SELECT code, name, email, 'sis', now()
              FROM unnest(${fresh.map((r) => r.personCode)}::text[], ${fresh.map((r) => r.fullName)}::text[], ${fresh.map((r) => r.email)}::text[])
                   AS x(code, name, email)
            ON CONFLICT (tenant_id, external_id) DO NOTHING`);
        }
        const ids = changes.map(({ code }) => sections.get(code)!.id);
        await tx.query(sql`
          DELETE FROM course.enrolment e USING iam.person p
           WHERE (p.tenant_id, p.id) = (e.tenant_id, e.person_id) AND e.section_id = ANY (${ids}::uuid[])
             AND (e.section_id, coalesce(p.external_id, ''), e.role) NOT IN (
               SELECT s.id, x.code, x.role
                 FROM unnest(${wantedList.map((r) => r.sectionCode)}::text[], ${wantedList.map((r) => r.personCode)}::text[],
                             ${wantedList.map((r) => r.role)}::text[]) AS x(section, code, role)
                 JOIN course.section s ON s.external_id = x.section)`);
        await tx.query(sql`
          INSERT INTO course.enrolment (section_id, person_id, role)
          SELECT s.id, p.id, x.role
            FROM unnest(${wantedList.map((r) => r.sectionCode)}::text[], ${wantedList.map((r) => r.personCode)}::text[],
                        ${wantedList.map((r) => r.role)}::text[]) AS x(section, code, role)
            JOIN course.section s ON s.external_id = x.section
            JOIN iam.person p ON p.external_id = x.code
          ON CONFLICT DO NOTHING`);
      },
    };
  }

  private async planReadings(tx: Tx, feed: Feed<ReadingFeed>): Promise<Planned> {
    const records = feed.lines.filter(ok).map(({ record }) => record);
    const courses = new Map((await tx.query<{ id: string; code: string }>(sql`
      SELECT id, code FROM course.course WHERE code = ANY (${[...new Set(records.map((r) => r.courseCode))]}::text[])`))
      .map((row) => [row.code, row.id]));
    interface Existing {
      id: string; course: string; key: string | null; title: string | null; requirement: string; week: number | null;
      locator: string | null; position: number; citation: Citation | null; instanceId: string | null; suggestedId: string | null;
      rejected: string[];
    }
    const existing = await tx.query<Existing>(sql`
      SELECT r.id, c.code AS course, r.citation_key AS key, r.citation->>'title' AS title, r.requirement, r.week, r.locator,
             r.position, r.citation, r.instance_id AS "instanceId", r.suggested_id AS "suggestedId", r.rejected_ids AS rejected
        FROM course.reading_item r JOIN course.course c ON (c.tenant_id, c.id) = (r.tenant_id, r.course_id)
       WHERE r.course_id = ANY (${[...courses.values()]}::uuid[])`);
    const byKey = new Map(existing.filter((row) => row.key).map((row) => [`${row.course}|${row.key}`, row]));
    const taken = new Map<string, Set<string>>();
    for (const row of existing) if (row.instanceId) (taken.get(row.course) ?? taken.set(row.course, new Set()).get(row.course)!).add(row.instanceId);

    type Write = { course: string; key: string; record: ReadingFeed; position: number; match: Match | null; old: Existing | null; changed: boolean };
    const writes: Write[] = [];
    const seen = new Map<string, number>();
    const positions = new Map<string, number>();
    const titles = new Map<string, string>();
    const lines: PlanLine[] = [];
    for (const line of feed.lines) {
      const label = line.record ? `${line.record.courseCode} · ${line.record.citation.title}` : `Dòng ${line.line}`;
      if (!ok(line)) {
        lines.push({ line: line.line, status: 'error', label, errors: line.errors, warnings: line.warnings });
        continue;
      }
      const r = line.record;
      if (!courses.has(r.courseCode)) {
        lines.push({ line: line.line, status: 'error', label, warnings: line.warnings,
          errors: [`Chưa có học phần ${r.courseCode}. Hãy nhập tệp học phần và lớp học phần trước.`] });
        continue;
      }
      const key = citationKey(r.courseCode, r.citation);
      const before = seen.get(`${r.courseCode}|${key}`);
      if (before) {
        lines.push({ line: line.line, status: 'skip', label, errors: [], warnings: [...line.warnings, `Lặp lại dòng ${before}`] });
        continue;
      }
      seen.set(`${r.courseCode}|${key}`, line.line);
      const position = positions.get(r.courseCode) ?? 0;
      positions.set(r.courseCode, position + 1);
      const old = byKey.get(`${r.courseCode}|${key}`) ?? null;
      const courseTaken = taken.get(r.courseCode) ?? taken.set(r.courseCode, new Set()).get(r.courseCode)!;
      // Dòng đã gắn biểu ghi (do ISBN hay do thủ thư) giữ nguyên; dòng chưa gắn được đối chiếu lại.
      const match = old?.instanceId ? null : await matchCitation(tx, r.citation, { rejected: old?.rejected ?? [], taken: courseTaken });
      if (match?.kind === 'found') courseTaken.add(match.instanceId);
      const changed = !old || old.requirement !== r.requirement || old.week !== r.week || old.locator !== r.locator ||
        old.position !== position || !sameCitation(old.citation, r.citation) ||
        (match !== null && (match.kind === 'found' || (match.kind === 'suggested' ? match.instanceId : null) !== old.suggestedId));
      const warnings = [...line.warnings];
      if (match?.kind === 'taken') warnings.push('Tài liệu này đã có ở một dòng khác của học phần');
      const shown = match ? (match.kind === 'missing' ? null : match.instanceId) : old!.instanceId;
      lines.push({
        line: line.line, status: !old ? 'new' : changed ? 'update' : 'same', label, errors: [], warnings,
        match: { kind: match ? match.kind : 'kept', id: shown, title: null },
      });
      if (shown) titles.set(shown, '');
      writes.push({ course: r.courseCode, key, record: r, position, match, old, changed });
    }
    const named = await tx.query<{ id: string; title: string }>(sql`SELECT id, repository.shown_title(tenant_id, id, title) AS title FROM catalog.instance WHERE id = ANY (${[...titles.keys()]}::uuid[])`);
    for (const { id, title } of named) titles.set(id, title);
    const absent = existing
      .filter((row) => row.key && records.some((r) => r.courseCode === row.course) && !seen.has(`${row.course}|${row.key}`))
      .map((row) => ({ course: row.course, title: row.title ?? '' }));
    return {
      kind: 'readings', ignoredColumns: feed.ignored, needsConfirm: false, absent: absent.slice(0, 200),
      lines: lines.map((line) => (line.match ? { ...line, match: { ...line.match, title: line.match.id ? titles.get(line.match.id) ?? null : null } } : line)),
      summary: {
        ...tally(lines), absent: absent.length,
        found: lines.filter((l) => l.match?.kind === 'found').length,
        suggested: lines.filter((l) => l.match?.kind === 'suggested').length,
        missing: lines.filter((l) => l.match?.kind === 'missing' || l.match?.kind === 'taken').length,
      },
      write: async (tx, importId) => {
        for (const { course, key, record: r, position, match, old } of writes) {
          const instanceId = match?.kind === 'found' ? match.instanceId : old?.instanceId ?? null;
          const suggestedId = instanceId ? null : match?.kind === 'suggested' ? match.instanceId : null;
          const matchedBy = match?.kind === 'found' ? 'isbn' : null;
          await tx.query(sql`
            INSERT INTO course.reading_item (course_id, requirement, week, locator, position, citation, citation_key,
                                             instance_id, suggested_id, matched_by, import_id)
            VALUES (${courses.get(course)}, ${r.requirement}, ${r.week}, ${r.locator}, ${position}, ${JSON.stringify(r.citation)},
                    ${key}, ${instanceId}, ${suggestedId}, ${instanceId ? matchedBy ?? 'librarian' : null}, ${importId})
            ON CONFLICT (tenant_id, course_id, citation_key) DO UPDATE
               SET requirement = EXCLUDED.requirement, week = EXCLUDED.week, locator = EXCLUDED.locator,
                   position = EXCLUDED.position, citation = EXCLUDED.citation, import_id = EXCLUDED.import_id, updated_at = now(),
                   instance_id = coalesce(course.reading_item.instance_id, EXCLUDED.instance_id),
                   matched_by = coalesce(course.reading_item.matched_by, ${matchedBy}),
                   suggested_id = CASE WHEN coalesce(course.reading_item.instance_id, EXCLUDED.instance_id) IS NULL
                                       THEN EXCLUDED.suggested_id END`);
        }
        await readingListUpdated(tx, writes.filter(({ changed }) => changed).map(({ course }) => courses.get(course)!));
      },
    };
  }
}

function read(kind: FeedKind, data: Buffer): Feed<unknown> {
  try {
    if (kind === 'sections') return readSections(data);
    if (kind === 'enrolments') return readEnrolments(data);
    return readReadings(data);
  } catch (error) {
    if (error instanceof CsvError) throw invalid({ file: error.message });
    throw error;
  }
}

function sameCitation(a: Citation | null, b: Citation): boolean {
  const flat = (c: Citation) => JSON.stringify([c.title, c.authors, c.year, c.publisher, c.isbn]);
  return a !== null && flat(a) === flat(b);
}

const digestOf = (kind: FeedKind, data: Buffer) => createHash('sha256').update(kind).update(data).digest('hex');
