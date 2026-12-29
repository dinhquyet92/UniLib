/** Kiểu dữ liệu của API /v1/bulk-transfer (apps/api/src/modules/bulk-transfer). */
export interface Job {
  readonly id: string;
  readonly kind: 'export' | 'import';
  readonly status: 'queued' | 'running' | 'done' | 'failed' | 'undone';
  readonly name: string;
  readonly by: string;
  readonly options: { readonly collection?: string; readonly children?: boolean; readonly files?: boolean };
  readonly total: number;
  readonly processed: number;
  readonly destPath: string | null;
  readonly manifestSha256: string | null;
  readonly error: string | null;
  readonly createdAt: string;
  readonly finishedAt: string | null;
}
export interface Status { readonly enabled: boolean; readonly exportDirReady: boolean }
export interface CollectionOption { readonly id: string; readonly parentId: string | null; readonly code: string; readonly name: { readonly vi: string }; readonly records: number }

export type FileState = 'waiting' | 'processing' | 'verified' | 'checksum_mismatch' | 'failed';
export interface ItemFile { readonly name: string; readonly label: string; readonly sha256: string; readonly state: FileState; readonly problem: string | null }
export interface Item {
  readonly seq: number;
  readonly name: string;
  readonly status: 'created' | 'duplicate' | 'error' | 'undone';
  readonly instanceId: string | null;
  readonly title: string | null;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly files: readonly ItemFile[];
}

export const EXPORT_STATUS: Record<Job['status'], { label: string; tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' }> = {
  queued: { label: 'Đang chờ', tone: 'neutral' },
  running: { label: 'Đang chạy', tone: 'info' },
  done: { label: 'Xong', tone: 'ok' },
  failed: { label: 'Lỗi', tone: 'bad' },
  undone: { label: 'Đã hoàn tác', tone: 'warn' },
};
export const FILE_STATE: Record<FileState, { label: string; tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' }> = {
  waiting: { label: 'Chưa gửi', tone: 'neutral' },
  processing: { label: 'Đang quét và cất', tone: 'info' },
  verified: { label: 'Đúng SHA-256', tone: 'ok' },
  checksum_mismatch: { label: 'Sai SHA-256', tone: 'bad' },
  failed: { label: 'Bị từ chối', tone: 'bad' },
};
/** Một lần nhập qua trình duyệt tối đa chừng này mục; gói lớn hơn dùng lệnh bulk-import. */
export const MAX_BROWSER_ITEMS = 200;
