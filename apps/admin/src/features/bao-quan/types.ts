export const ROLE = 'preservation';

export interface Settings {
  readonly windowStartHour: number;
  readonly windowEndHour: number;
  readonly maxMbps: number;
  readonly intervalDays: number;
}

export interface Summary {
  readonly enabled: true;
  readonly total: number;
  readonly checkedInCycle: number;
  readonly percentChecked: number;
  readonly unchecked: number;
  readonly mismatch: number;
  readonly missing: number;
  readonly lost: number;
  readonly readErrors: number;
  readonly recheckPending: number;
  readonly oldestCheckAt: string | null;
  readonly etaDays: number;
  readonly lastRunAt: string | null;
  readonly lastRunFiles: number | null;
  readonly storageUnreachableSince: string | null;
  readonly settings: Settings;
}

export type FailureState = 'mismatch' | 'missing' | 'lost' | 'error';
export type Action = 'restored' | 'reprocessed' | 'accepted_loss';

export interface Failure {
  readonly id: string;
  readonly objectId: string;
  readonly instanceId: string;
  readonly title: string;
  readonly role: 'original' | 'reading';
  readonly state: FailureState;
  readonly detectedAt: string | null;
  readonly rechecked: boolean;
  readonly recheckPending: boolean;
  readonly resolution: { readonly action: Action; readonly reason: string; readonly by: string | null; readonly at: string } | null;
}

export interface Failures {
  readonly enabled: true;
  readonly failures: Failure[];
  readonly next: string | null;
}

export type Off = { readonly enabled: false };

/** Các tab lọc theo loại lỗi; '' là mọi tệp hỏng, mất hay đã chấp nhận mất. */
export const STATES: Record<'' | FailureState, string> = {
  '': 'Tất cả',
  mismatch: 'Lệch mã băm',
  missing: 'Mất khỏi kho',
  lost: 'Đã chấp nhận mất',
  error: 'Lỗi đọc kho',
};

export const STATE_TAG: Record<FailureState, { label: string; tone: 'bad' | 'warn' | 'neutral' }> = {
  mismatch: { label: 'Lệch mã băm', tone: 'bad' },
  missing: { label: 'Mất khỏi kho', tone: 'bad' },
  lost: { label: 'Đã chấp nhận mất', tone: 'neutral' },
  error: { label: 'Lỗi đọc kho', tone: 'warn' },
};

export const ACTION_LABEL: Record<Action, string> = {
  restored: 'Đã khôi phục từ bản sao lưu',
  reprocessed: 'Đã dựng lại bản đọc từ bản gốc',
  accepted_loss: 'Chấp nhận mất',
};

export const ROLE_LABEL = { original: 'Bản gốc', reading: 'Bản đọc' } as const;
