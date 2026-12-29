import type { Level } from './decide.js';

export const LEVELS: readonly Level[] = ['open', 'authenticated', 'read_online', 'controlled_loan', 'closed'];
export const BASES = ['open_licence', 'public_domain', 'author_grant', 'publisher_contract', 'statutory_exception'] as const;
export const GROUPS = ['undergraduate', 'postgraduate', 'lecturer', 'staff', 'alumni', 'guest'] as const;

/** Quyền đọc của một tài liệu số và giấy phép đứng sau nó. Ngày dạng YYYY-MM-DD. */
export interface PolicySettings {
  readonly level: Level;
  readonly licenceName: string;
  readonly basis: string;
  readonly allowDownload: boolean;
  /** Số người đọc cùng lúc, chỉ với controlled_loan. */
  readonly concurrentLimit: number | null;
  readonly validFrom: string;
  /** Tới ngày này (không gồm). null: không thời hạn. */
  readonly validUntil: string | null;
  /** null: mọi nhóm. */
  readonly affiliations: readonly string[] | null;
  readonly onsiteOnly: boolean;
  readonly embargoUntil: string | null;
  /** Giấy phép cho đưa nội dung vào trợ lý AI (access.licence.allow_ai). Không ghi là không. */
  readonly allowAi: boolean;
  /** Cho bạn đọc lưu đệm mã hoá trên máy để đọc lại nhanh (docs/dac-ta/doc-offline.md). Chỉ có tác dụng với tài liệu không cho tải. */
  readonly offlineAllowed: boolean;
}
export type PolicyErrors = Partial<Record<keyof PolicySettings, string>>;

/**
 * Đọc quyền do người dùng nhập, cho cả màn hình lẫn lệnh ingest. settings null: chọn "chưa cho ai đọc"
 * mà chưa khai giấy phép; khi đó không ghi chính sách nào, và không có chính sách nghĩa là không ai đọc.
 */
export function parsePolicy(raw: unknown, today: string): { settings: PolicySettings | null } | { errors: PolicyErrors } {
  const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const errors: PolicyErrors = {};
  const level = input.level as Level;
  if (!LEVELS.includes(level)) errors.level = 'Hãy chọn ai được đọc';

  const licenceName = typeof input.licenceName === 'string' ? input.licenceName.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  const noBasis = input.basis === undefined || input.basis === null || input.basis === '';
  if (level === 'closed' && !licenceName && noBasis) return { settings: null };
  if (!licenceName) errors.licenceName = 'Hãy ghi tên giấy phép hoặc số hợp đồng';
  else if (licenceName.length > 300 || licenceName.includes('\u0000')) errors.licenceName = 'Tối đa 300 ký tự';
  if (!BASES.includes(input.basis as never)) errors.basis = 'Hãy chọn căn cứ bản quyền';

  // Ba loại ngoại lệ kia chỉ cho giữ bản sao, không cho đọc trực tuyến (docs/dac-ta/phap-ly-vn.md, mục 3.10).
  if (input.basis === 'statutory_exception' && LEVELS.includes(level) && level !== 'controlled_loan' && level !== 'closed') {
    errors.level = 'Ngoại lệ bản quyền chỉ cho đọc khi giới hạn số người đọc cùng lúc, theo số bản thư viện nắm giữ';
  }

  const day = (key: 'validFrom' | 'validUntil' | 'embargoUntil') => {
    const value = input[key];
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'string' && isDay(value)) return value;
    errors[key] = 'Ngày không đúng';
    return null;
  };
  const validFrom = day('validFrom') ?? today;
  const validUntil = day('validUntil');
  const embargoUntil = day('embargoUntil');
  if (validUntil !== null && validUntil <= validFrom) errors.validUntil ??= 'Ngày hết hạn phải sau ngày bắt đầu';
  if (embargoUntil !== null && validUntil !== null && embargoUntil >= validUntil) {
    errors.embargoUntil ??= 'Tới ngày này thì giấy phép đã hết hạn, nên sẽ không ai đọc được';
  }

  const limit = input.concurrentLimit ?? null;
  if (level === 'controlled_loan') {
    if (limit === null) errors.concurrentLimit = 'Hãy nhập số người đọc cùng lúc';
    else if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 100_000) errors.concurrentLimit = 'Phải là số nguyên từ 1 tới 100.000';
  } else if (limit !== null && level !== 'closed') errors.concurrentLimit = 'Chỉ dùng khi giới hạn số người đọc cùng lúc';

  let affiliations: string[] | null = null;
  if (input.affiliations !== undefined && input.affiliations !== null) {
    const chosen = Array.isArray(input.affiliations) ? input.affiliations : [];
    affiliations = GROUPS.filter((group) => chosen.includes(group));
    // Danh sách rỗng không được lặng lẽ thành "mọi nhóm" hay "không ai".
    if (!affiliations.length || chosen.some((item) => !GROUPS.includes(item as never))) errors.affiliations = 'Hãy chọn ít nhất một nhóm trong danh sách';
  }
  for (const key of ['allowDownload', 'onsiteOnly', 'allowAi', 'offlineAllowed'] as const) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') errors[key] = 'Hãy chọn có hoặc không';
  }
  if (Object.keys(errors).length) return { errors };
  return {
    settings: {
      level, licenceName, basis: input.basis as string, allowDownload: input.allowDownload === true,
      concurrentLimit: limit as number | null, validFrom, validUntil, affiliations, onsiteOnly: input.onsiteOnly === true, embargoUntil,
      allowAi: input.allowAi === true, offlineAllowed: input.offlineAllowed === true,
    },
  };
}

function isDay(value: string): boolean {
  if (!/^(19|20|21)\d\d-\d\d-\d\d$/.test(value)) return false;
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value); // 31/2 không phải là ngày
}
