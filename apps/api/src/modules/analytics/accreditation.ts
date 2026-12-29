import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { today } from '../access/public.js';
import { type CourseCoverage, courseCoverage, enrolledStudents } from '../course/public/coverage.js';
import { loadSettings, type Settings } from './settings.js';
import { type Cell, csv } from './table.js';

export interface Count {
  readonly listed: number;
  readonly available: number;
  readonly enough: number;
}
export type CourseStatus = 'met' | 'short' | 'no_list';
export interface CourseRow {
  readonly code: string;
  readonly title: string;
  readonly unit: string | null;
  readonly learners: number;
  readonly textbook: Count;
  readonly required: Count;
  readonly recommended: Count;
  readonly status: CourseStatus;
}

/** Số bản cần cho một dòng; null khi chưa có người học hay loại không xét. */
export const needed = (rate: number | null, learners: number): number | null =>
  rate && learners > 0 ? Math.max(1, Math.ceil((learners * rate) / 1000)) : null;

export function judge(course: CourseCoverage, settings: Settings): CourseRow {
  const count = (requirement: 'textbook' | 'required' | 'recommended', rate: number | null): Count => {
    const items = course.items.filter((i) => i.requirement === requirement);
    const need = needed(rate, course.learners);
    const available = items.filter(({ holdings: h }) => h && (h.unlimited || h.copies + h.seats > 0));
    const enough = available.filter(({ holdings: h }) => h!.unlimited || need === null || h!.copies + h!.seats >= need);
    return { listed: items.length, available: available.length, enough: enough.length };
  };
  const textbook = count('textbook', settings.textbookPer1000);
  const required = count('required', settings.requiredPer1000);
  const listed = textbook.listed + required.listed;
  const status = listed === 0 ? 'no_list' : (textbook.enough + required.enough) * 100 >= settings.coveragePercent * listed ? 'met' : 'short';
  return {
    code: course.code, title: course.title, unit: course.orgUnit, learners: course.learners,
    // Tham khảo có cùng định mức với bắt buộc (TT 14/2023 Đ.4 k.2c, chưa đối chiếu nguyên văn) nhưng không tính vào kết luận của học phần.
    textbook, required, recommended: count('recommended', settings.requiredPer1000), status,
  };
}

export async function accreditation(tx: Tx) {
  const day = today();
  const settings = await loadSettings(tx);
  const courses = (await courseCoverage(tx, day)).map((c) => judge(c, settings));
  const names = await tx.query<{ code: string; name: string }>(sql`SELECT code, name->>'vi' AS name FROM iam.org_unit`);
  const unitName = new Map(names.map((u) => [u.code, u.name]));
  const [held] = await tx.query<{ titles: number; copies: number }>(sql`
    SELECT count(DISTINCT instance_id)::int AS titles, count(*)::int AS copies FROM catalog.item WHERE condition = 'normal'`);
  const [digital] = await tx.query<{ n: number }>(sql`SELECT count(DISTINCT instance_id)::int AS n FROM repository.digital_object`);
  const students = await enrolledStudents(tx, day);

  const summarize = (rows: readonly CourseRow[]) => {
    const total = (value: (r: CourseRow) => number) => rows.reduce((n, r) => n + value(r), 0);
    return {
      courses: rows.length,
      withList: rows.filter((r) => r.status !== 'no_list').length,
      meeting: rows.filter((r) => r.status === 'met').length,
      listed: total((r) => r.textbook.listed + r.required.listed),
      available: total((r) => r.textbook.available + r.required.available),
      enough: total((r) => r.textbook.enough + r.required.enough),
    };
  };
  const units = [...new Set(courses.map((c) => c.unit))].sort().map((unit) => ({
    unit, name: unit === null ? 'Chưa ghi đơn vị' : unitName.get(unit) ?? unit, ...summarize(courses.filter((c) => c.unit === unit)),
  }));
  return {
    settings,
    day,
    summary: {
      ...summarize(courses), students, titles: held!.titles, copies: held!.copies, digitalTitles: digital!.n,
      copiesPerStudent: students ? Math.round((held!.copies / students) * 100) / 100 : null,
    },
    units,
    courses,
  };
}

const STATUS: Record<CourseStatus, string> = { met: 'Đạt', short: 'Chưa đạt', no_list: 'Chưa có danh mục' };

export async function accreditationCsv(tx: Tx): Promise<string> {
  const report = await accreditation(tx);
  const { settings: s } = report;
  const note: Cell[] = [`Ngày ${report.day}. Ngưỡng (giả định, cần đối chiếu văn bản gốc): giáo trình ${s.textbookPer1000}/1000, bắt buộc và tham khảo ${s.requiredPer1000}/1000, học phần đạt khi ${s.coveragePercent}% đầu tài liệu đủ bản`];
  const head: Cell[] = [
    'Đơn vị', 'Mã học phần', 'Tên học phần', 'Người học', 'Giáo trình', 'Giáo trình có', 'Giáo trình đủ',
    'Bắt buộc', 'Bắt buộc có', 'Bắt buộc đủ', 'Tham khảo', 'Tham khảo có', 'Tham khảo đủ', 'Kết quả',
  ];
  return csv([note, head, ...report.courses.map((c) => [
    c.unit, c.code, c.title, c.learners, c.textbook.listed, c.textbook.available, c.textbook.enough,
    c.required.listed, c.required.available, c.required.enough, c.recommended.listed, c.recommended.available, c.recommended.enough, STATUS[c.status],
  ])]);
}
