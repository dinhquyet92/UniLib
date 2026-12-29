import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { invalid } from '../catalog/public.js';

/** Ngân sách I/O của việc kiểm toàn vẹn, theo trường (docs/dac-ta/bao-quan-thong-ke.md, mục 3.1). */
export interface Settings {
  /** Giờ (0-23, giờ Việt Nam) bắt đầu và hết cửa sổ chạy. Hai giờ bằng nhau: chạy cả ngày. */
  readonly windowStartHour: number;
  readonly windowEndHour: number;
  /** Trần tốc độ đọc của một worker, MB/s. */
  readonly maxMbps: number;
  /** Mỗi tệp được kiểm lại sau chừng này ngày. */
  readonly intervalDays: number;
}

/** Giả định chờ xác nhận (đặc tả mục 10, điểm 6); chưa đo trên cụm thật. */
export const DEFAULTS: Settings = { windowStartHour: 22, windowEndHour: 5, maxMbps: 8, intervalDays: 90 };

export const LIMITS: Record<keyof Settings, readonly [number, number]> = {
  windowStartHour: [0, 23], windowEndHour: [0, 23], maxMbps: [1, 1000], intervalDays: [7, 365],
};

/** Trạng thái do worker ghi, hiện ở màn hình. */
export interface RunState {
  readonly consecutiveErrors: number;
  readonly storageAlertAt: string | null;
  readonly lastRunAt: string | null;
  readonly lastRunFiles: number | null;
}

export async function loadSettings(tx: Tx): Promise<Settings & RunState> {
  const [row] = await tx.query<Settings & RunState & Record<string, unknown>>(sql`
    SELECT window_start_hour AS "windowStartHour", window_end_hour AS "windowEndHour", max_mbps AS "maxMbps", interval_days AS "intervalDays",
           consecutive_errors AS "consecutiveErrors", storage_alert_at AS "storageAlertAt", last_run_at AS "lastRunAt", last_run_files AS "lastRunFiles"
      FROM preservation.setting`);
  return row ?? { ...DEFAULTS, consecutiveErrors: 0, storageAlertAt: null, lastRunAt: null, lastRunFiles: null };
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
    windowStartHour: read('windowStartHour'), windowEndHour: read('windowEndHour'), maxMbps: read('maxMbps'), intervalDays: read('intervalDays'),
  };
  if (Object.keys(errors).length) throw invalid(errors);
  return out;
}

export const saveSettings = (tx: Tx, s: Settings, by: string) => tx.query(sql`
  INSERT INTO preservation.setting (window_start_hour, window_end_hour, max_mbps, interval_days, updated_by)
  VALUES (${s.windowStartHour}, ${s.windowEndHour}, ${s.maxMbps}, ${s.intervalDays}, ${by})
  ON CONFLICT (tenant_id) DO UPDATE SET window_start_hour = EXCLUDED.window_start_hour, window_end_hour = EXCLUDED.window_end_hour,
    max_mbps = EXCLUDED.max_mbps, interval_days = EXCLUDED.interval_days, updated_by = EXCLUDED.updated_by, updated_at = now()`);

/** Giờ Việt Nam (UTC+7, không có giờ mùa hè) của một thời điểm. */
export const vietnamHour = (at: number): number => (new Date(at).getUTCHours() + 7) % 24;

/** Đang trong cửa sổ chạy? Cửa sổ có thể qua nửa đêm (22 đến 5). */
export function inWindow(hour: number, { windowStartHour: start, windowEndHour: end }: Pick<Settings, 'windowStartHour' | 'windowEndHour'>): boolean {
  if (start === end) return true;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/** Số giây mỗi ngày nằm trong cửa sổ. */
export const windowSeconds = ({ windowStartHour: start, windowEndHour: end }: Pick<Settings, 'windowStartHour' | 'windowEndHour'>): number =>
  (start === end ? 24 : (end - start + 24) % 24) * 3600;
