import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { invalid } from '../catalog/public.js';

export interface Settings {
  /** Bản cần có trên 1.000 người học. */
  readonly textbookPer1000: number;
  readonly requiredPer1000: number;
  /** Tỷ lệ đầu giáo trình và tài liệu bắt buộc phải đủ bản để học phần đạt. */
  readonly coveragePercent: number;
  /** Không mượn, không đọc trong chừng này tháng thì coi là không ai dùng. */
  readonly unusedMonths: number;
}

/** Giả định, chưa đối chiếu văn bản gốc Thông tư 14/2023 và 01/2024 (docs/dac-ta/analytics.md, mục 5). */
export const DEFAULTS: Settings = { textbookPer1000: 50, requiredPer1000: 20, coveragePercent: 100, unusedMonths: 12 };

const LIMITS: Record<keyof Settings, readonly [number, number]> = {
  textbookPer1000: [1, 1000], requiredPer1000: [1, 1000], coveragePercent: [1, 100], unusedMonths: [1, 60],
};

export async function loadSettings(tx: Tx): Promise<Settings> {
  const [row] = await tx.query<Settings & Record<string, unknown>>(sql`
    SELECT textbook_per_1000 AS "textbookPer1000", required_per_1000 AS "requiredPer1000",
           coverage_percent AS "coveragePercent", unused_months AS "unusedMonths" FROM analytics.setting`);
  return row ?? DEFAULTS;
}

export function parseSettings(body: Record<string, unknown>): Settings {
  const errors: Record<string, string> = {};
  const read = (key: keyof Settings) => {
    const [min, max] = LIMITS[key];
    const value = body[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) return value;
    errors[key] = `Nhập số nguyên từ ${min} đến ${max}`;
    return min;
  };
  const out: Settings = {
    textbookPer1000: read('textbookPer1000'), requiredPer1000: read('requiredPer1000'),
    coveragePercent: read('coveragePercent'), unusedMonths: read('unusedMonths'),
  };
  if (Object.keys(errors).length) throw invalid(errors);
  return out;
}

export const saveSettings = (tx: Tx, s: Settings, by: string) => tx.query(sql`
  INSERT INTO analytics.setting (textbook_per_1000, required_per_1000, coverage_percent, unused_months, updated_by)
  VALUES (${s.textbookPer1000}, ${s.requiredPer1000}, ${s.coveragePercent}, ${s.unusedMonths}, ${by})
  ON CONFLICT (tenant_id) DO UPDATE SET textbook_per_1000 = EXCLUDED.textbook_per_1000,
    required_per_1000 = EXCLUDED.required_per_1000, coverage_percent = EXCLUDED.coverage_percent,
    unused_months = EXCLUDED.unused_months, updated_by = EXCLUDED.updated_by, updated_at = now()`);
