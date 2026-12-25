import { normalizeIsbn } from '../catalog/public.js';
import { columnKey, type CsvRow, parseDate, readCsv } from './csv.js';

/**
 * Bản ghi đã chuẩn hoá từ Quản lý đào tạo. Hôm nay đến từ tệp CSV; khi có API thì một bộ đọc khác trả về
 * đúng các kiểu này, còn CourseSync và phần đối chiếu giữ nguyên (docs/15, mục 15.4).
 */
export interface SectionFeed {
  readonly courseCode: string;
  readonly courseTitle: string;
  readonly courseTitleEn: string | null;
  readonly orgUnit: string | null;
  readonly sectionCode: string;
  readonly term: string;
  /** Ngày đầu, ngày cuối (gồm cả hai), YYYY-MM-DD. */
  readonly from: string;
  readonly to: string;
  readonly plannedSize: number | null;
}
export type EnrolmentRole = 'student' | 'teacher' | 'assistant';
export interface EnrolmentFeed {
  readonly sectionCode: string;
  readonly personCode: string;
  readonly fullName: string;
  readonly email: string | null;
  readonly role: EnrolmentRole;
}
export type Requirement = 'textbook' | 'required' | 'recommended';
export interface Citation {
  readonly title: string;
  readonly authors: readonly string[];
  readonly year: number | null;
  readonly publisher: string | null;
  readonly isbn: readonly string[];
}
export interface ReadingFeed {
  readonly courseCode: string;
  readonly requirement: Requirement;
  readonly week: number | null;
  readonly locator: string | null;
  readonly citation: Citation;
}
export type FeedKind = 'sections' | 'enrolments' | 'readings';

export interface FeedLine<T> {
  readonly line: number;
  readonly record: T | null;
  readonly errors: string[];
  readonly warnings: string[];
}
export interface Feed<T> {
  readonly lines: FeedLine<T>[];
  /** Cột có trong tệp nhưng không dùng. */
  readonly ignored: readonly string[];
}

const SECTION_COLUMNS = ['ma_hoc_phan', 'ten_hoc_phan', 'ten_tieng_anh', 'khoa', 'ma_lop_hoc_phan', 'hoc_ky', 'tu_ngay', 'den_ngay', 'si_so'];
const ENROLMENT_COLUMNS = ['ma_lop_hoc_phan', 'ma_so', 'ho_ten', 'email', 'vai_tro'];
const READING_COLUMNS = ['ma_hoc_phan', 'loai', 'tuan', 'nhan_de', 'tac_gia', 'nam', 'nha_xuat_ban', 'isbn', 'vi_tri'];

export const COLUMNS: Record<FeedKind, readonly string[]> = { sections: SECTION_COLUMNS, enrolments: ENROLMENT_COLUMNS, readings: READING_COLUMNS };
export const REQUIRED: Record<FeedKind, readonly string[]> = {
  sections: ['ma_hoc_phan', 'ten_hoc_phan', 'ma_lop_hoc_phan', 'hoc_ky', 'tu_ngay', 'den_ngay'],
  enrolments: ['ma_lop_hoc_phan', 'ma_so', 'ho_ten'],
  readings: ['ma_hoc_phan', 'nhan_de'],
};

const ROLES: Record<string, EnrolmentRole> = {
  '': 'student', sinh_vien: 'student', hoc_vien: 'student', student: 'student',
  giang_vien: 'teacher', teacher: 'teacher', tro_giang: 'assistant', assistant: 'assistant',
};
const REQUIREMENTS: Record<string, Requirement> = {
  '': 'required', giao_trinh: 'textbook', textbook: 'textbook', bat_buoc: 'required', required: 'required',
  tham_khao: 'recommended', recommended: 'recommended',
};
export const pick = <T>(map: Record<string, T>, raw: string): T | undefined => {
  const key = columnKey(raw);
  return Object.hasOwn(map, key) ? map[key] : undefined;
};
/** Mã của hệ thống khác: chữ, số và vài dấu, không khoảng trắng. */
const CODE = /^[\p{L}\p{N}._\-/]{1,50}$/u;

/** Đọc từng dòng: lỗi của dòng nào gắn với dòng đó, dòng khác vẫn dùng được. */
export function each<T>(rows: readonly CsvRow[], build: (cell: (name: string) => string, problem: Problems) => T | null): FeedLine<T>[] {
  return rows.map(({ line, cells }) => {
    const problem = new Problems();
    const record = build((name) => cells[name] ?? '', problem);
    return { line, record: problem.errors.length ? null : record, errors: problem.errors, warnings: problem.warnings };
  });
}

export class Problems {
  readonly errors: string[] = [];
  readonly warnings: string[] = [];
  need(value: string, label: string): string {
    if (!value) this.errors.push(`Thiếu ${label}`);
    return value;
  }
  code(value: string, label: string): string {
    if (value && !CODE.test(value)) this.errors.push(`${label} “${value.slice(0, 60)}” không hợp lệ: chỉ gồm chữ, số, dấu chấm, gạch, tối đa 50 ký tự`);
    return value;
  }
  text(value: string, label: string, max: number): string | null {
    if (value.length > max) this.errors.push(`${label} dài quá ${max.toLocaleString('vi')} ký tự`);
    return value || null;
  }
  integer(value: string, label: string, min: number, max: number): number | null {
    if (!value) return null;
    const n = Number(value.replace(/[.\s]/g, ''));
    if (!Number.isInteger(n) || n < min || n > max) {
      this.errors.push(`${label} “${value.slice(0, 20)}” phải là số nguyên từ ${min} tới ${max.toLocaleString('vi')}`);
      return null;
    }
    return n;
  }
}

export function readSections(data: Buffer): Feed<SectionFeed> {
  const table = readCsv(data, SECTION_COLUMNS, REQUIRED.sections);
  const lines = each<SectionFeed>(table.rows, (cell, p) => {
    const courseCode = p.code(p.need(cell('ma_hoc_phan'), 'mã học phần'), 'Mã học phần');
    const courseTitle = p.need(cell('ten_hoc_phan'), 'tên học phần');
    p.text(courseTitle, 'Tên học phần', 500);
    const sectionCode = p.code(p.need(cell('ma_lop_hoc_phan'), 'mã lớp học phần'), 'Mã lớp học phần');
    const term = p.need(cell('hoc_ky'), 'học kỳ');
    p.text(term, 'Học kỳ', 50);
    const from = cell('tu_ngay') ? parseDate(cell('tu_ngay')) : null;
    const to = cell('den_ngay') ? parseDate(cell('den_ngay')) : null;
    if (!cell('tu_ngay') || !cell('den_ngay')) p.errors.push('Thiếu ngày bắt đầu hoặc ngày kết thúc');
    else if (!from || !to) p.errors.push('Ngày phải viết dạng 2026-09-07 hoặc 07/09/2026');
    else if (to < from) p.errors.push('Ngày kết thúc trước ngày bắt đầu');
    return {
      courseCode, courseTitle, courseTitleEn: p.text(cell('ten_tieng_anh'), 'Tên tiếng Anh', 500),
      orgUnit: p.text(cell('khoa'), 'Khoa', 100), sectionCode, term, from: from ?? '', to: to ?? '',
      plannedSize: p.integer(cell('si_so'), 'Sĩ số', 0, 100_000),
    };
  });
  // Cùng một lớp hai lần: giống hệt thì bỏ qua dòng sau, khác nhau thì dòng sau sai.
  const sections = new Map<string, { line: number; key: string }>();
  const titles = new Map<string, string>();
  for (const line of lines) {
    const r = line.record;
    if (!r) continue;
    const key = JSON.stringify([r.courseCode, r.term, r.from, r.to, r.plannedSize]);
    const before = sections.get(r.sectionCode);
    if (before && before.key !== key) {
      line.errors.push(`Lớp ${r.sectionCode} đã có ở dòng ${before.line} với thông tin khác`);
    } else if (before) line.warnings.push(`Lặp lại dòng ${before.line}`);
    else sections.set(r.sectionCode, { line: line.line, key });
    const title = titles.get(r.courseCode);
    if (title === undefined) titles.set(r.courseCode, r.courseTitle);
    else if (title !== r.courseTitle) line.warnings.push(`Tên học phần khác với dòng trước; dùng “${title}”`);
  }
  return { lines: lines.map((line) => (line.errors.length ? { ...line, record: null } : line)), ignored: table.unknown };
}

export function readEnrolments(data: Buffer): Feed<EnrolmentFeed> {
  const table = readCsv(data, ENROLMENT_COLUMNS, REQUIRED.enrolments);
  const seen = new Map<string, number>();
  const lines = each<EnrolmentFeed>(table.rows, (cell, p) => {
    const sectionCode = p.code(p.need(cell('ma_lop_hoc_phan'), 'mã lớp học phần'), 'Mã lớp học phần');
    const personCode = p.code(p.need(cell('ma_so'), 'mã số'), 'Mã số');
    const fullName = p.need(cell('ho_ten'), 'họ tên');
    p.text(fullName, 'Họ tên', 200);
    const email = cell('email').toLowerCase() || null;
    if (email && !/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(email)) p.errors.push(`Email “${email.slice(0, 60)}” không hợp lệ`);
    const role = pick(ROLES, cell('vai_tro'));
    if (!role) p.errors.push(`Vai trò “${cell('vai_tro').slice(0, 30)}” không hợp lệ: dùng sinh_vien, giang_vien hoặc tro_giang`);
    return { sectionCode, personCode, fullName, email, role: role ?? 'student' };
  });
  for (const line of lines) {
    const r = line.record;
    if (!r) continue;
    const key = `${r.sectionCode}|${r.personCode}|${r.role}`;
    const before = seen.get(key);
    if (before) line.warnings.push(`Lặp lại dòng ${before}`);
    else seen.set(key, line.line);
  }
  return { lines, ignored: table.unknown };
}

export function readReadings(data: Buffer): Feed<ReadingFeed> {
  const table = readCsv(data, READING_COLUMNS, REQUIRED.readings);
  const lines = each<ReadingFeed>(table.rows, (cell, p) => {
    const courseCode = p.code(p.need(cell('ma_hoc_phan'), 'mã học phần'), 'Mã học phần');
    const requirement = pick(REQUIREMENTS, cell('loai'));
    if (!requirement) p.errors.push(`Loại “${cell('loai').slice(0, 30)}” không hợp lệ: dùng giao_trinh, bat_buoc hoặc tham_khao`);
    const title = p.need(cell('nhan_de'), 'nhan đề');
    p.text(title, 'Nhan đề', 1000);
    const isbn: string[] = [];
    for (const raw of cell('isbn').split(/[;,|]/).map((v) => v.trim()).filter(Boolean)) {
      const normal = normalizeIsbn(raw);
      if (normal) {
        if (!isbn.includes(normal)) isbn.push(normal);
      } else p.warnings.push(`ISBN “${raw.slice(0, 30)}” sai, sẽ đối chiếu bằng nhan đề`);
    }
    const authors = cell('tac_gia').split(';').map((v) => v.trim()).filter(Boolean);
    if (authors.length > 30 || authors.some((a) => a.length > 300)) p.errors.push('Tác giả quá dài');
    return {
      courseCode,
      requirement: requirement ?? 'required',
      week: p.integer(cell('tuan'), 'Tuần', 1, 60),
      locator: p.text(cell('vi_tri'), 'Vị trí', 300),
      citation: {
        title, authors,
        year: p.integer(cell('nam'), 'Năm', 1000, 2100),
        publisher: p.text(cell('nha_xuat_ban'), 'Nhà xuất bản', 300),
        isbn,
      },
    };
  });
  return { lines, ignored: table.unknown };
}
