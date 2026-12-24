/** Siêu dữ liệu sinh viên nhập khi nộp luận văn (docs/13, mục 13.3). */
export interface SubmissionMetadata {
  readonly title: string;
  readonly subtitle: string | null;
  readonly language: 'vi' | 'en';
  readonly year: number | null;
  readonly abstract: { readonly vi: string | null; readonly en: string | null };
  readonly keywords: readonly string[];
  /** Mã khoa, viện; tự điền từ hồ sơ đồng bộ, sinh viên sửa được. */
  readonly orgUnit: string | null;
  /** Ngành, chuyên ngành. */
  readonly program: string | null;
}
export type FieldErrors = Record<string, string>;

export const EMPTY: SubmissionMetadata = {
  title: '', subtitle: null, language: 'vi', year: null, abstract: { vi: null, en: null }, keywords: [], orgUnit: null, program: null,
};

const LIMITS = { title: 1000, abstract: 20_000, keyword: 200, keywords: 20, orgUnit: 100, program: 300 };
const oneLine = (value: string) => value.normalize('NFC').replace(/[\s\p{C}]+/gu, ' ').trim();
/** Giữ xuống dòng của tóm tắt, bỏ ký tự điều khiển khác. */
const paragraphs = (value: string) =>
  value.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/(?!\n)\p{C}/gu, '').replace(/\n{3,}/g, '\n\n').trim();

/**
 * Đọc biểu mẫu. Chỉ kiểm dạng và độ dài, chưa đòi đủ mục: bản nháp lưu được khi còn trống.
 * Lúc nộp, missing() mới kiểm các mục bắt buộc.
 */
export function parseMetadata(raw: unknown): { metadata: SubmissionMetadata } | { errors: FieldErrors } {
  const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const errors: FieldErrors = {};
  const text = (key: string, value: unknown, limit: number, clean = oneLine): string | null => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string') { errors[key] = 'Phải là chữ'; return null; }
    const cleaned = clean(value);
    if (cleaned.length > limit) errors[key] = `Tối đa ${limit.toLocaleString('vi-VN')} ký tự`;
    return cleaned || null;
  };
  const title = text('title', input.title, LIMITS.title) ?? '';
  const subtitle = text('subtitle', input.subtitle, LIMITS.title);
  const language = input.language === undefined || input.language === null || input.language === '' ? 'vi' : input.language;
  if (language !== 'vi' && language !== 'en') errors.language = 'Chọn tiếng Việt hoặc tiếng Anh';

  let year: number | null = null;
  if (input.year !== undefined && input.year !== null && input.year !== '') {
    const value = typeof input.year === 'string' ? Number(input.year) : input.year;
    if (!Number.isInteger(value) || (value as number) < 1950 || (value as number) > 2200) errors.year = 'Năm không đúng';
    else year = value as number;
  }
  const abstract = (typeof input.abstract === 'object' && input.abstract !== null ? input.abstract : {}) as Record<string, unknown>;
  const vi = text('abstract.vi', abstract.vi, LIMITS.abstract, paragraphs);
  const en = text('abstract.en', abstract.en, LIMITS.abstract, paragraphs);

  const keywords: string[] = [];
  const list = input.keywords ?? [];
  if (!Array.isArray(list)) errors.keywords = 'Danh sách từ khoá không đúng';
  else {
    for (const item of list) {
      const keyword = text('keywords', item, LIMITS.keyword);
      if (keyword && !keywords.some((known) => known.toLowerCase() === keyword.toLowerCase())) keywords.push(keyword);
    }
    if (keywords.length > LIMITS.keywords) errors.keywords = `Tối đa ${LIMITS.keywords} từ khoá`;
  }
  const orgUnit = text('orgUnit', input.orgUnit, LIMITS.orgUnit);
  const program = text('program', input.program, LIMITS.program);
  if (Object.keys(errors).length) return { errors };
  return { metadata: { title, subtitle, language: language as 'vi' | 'en', year, abstract: { vi, en }, keywords, orgUnit, program } };
}

/** Các mục còn thiếu để nộp được, theo tên ô của biểu mẫu. */
export function missing(metadata: SubmissionMetadata): FieldErrors {
  const errors: FieldErrors = {};
  if (!metadata.title) errors.title = 'Hãy nhập nhan đề';
  if (metadata.year === null) errors.year = 'Hãy nhập năm bảo vệ';
  if (!metadata.abstract.vi) errors['abstract.vi'] = 'Hãy nhập tóm tắt tiếng Việt';
  if (!metadata.keywords.length) errors.keywords = 'Hãy nhập ít nhất một từ khoá';
  return errors;
}

/** Bản ghi cũ hoặc ghi tay có thể thiếu mục: luôn trả về đủ hình dạng. */
export const metadataOf = (stored: unknown): SubmissionMetadata => {
  const parsed = parseMetadata(stored);
  return 'metadata' in parsed ? parsed.metadata : EMPTY;
};
