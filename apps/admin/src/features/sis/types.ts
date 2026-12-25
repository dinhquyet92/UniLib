export const SIS_ADMIN = 'sis_admin';

export type LineStatus = 'new' | 'update' | 'same' | 'skip' | 'error';
export interface PeoplePreview {
  readonly digest: string;
  readonly lines: readonly { readonly line: number; readonly status: LineStatus; readonly label: string; readonly errors: readonly string[]; readonly warnings: readonly string[] }[];
  /** Số dòng không gửi về: không đổi, hoặc quá 500 dòng. */
  readonly hidden: number;
  readonly ignoredColumns: readonly string[];
  readonly summary: Readonly<Record<string, number>>;
  /** Vài người đầu tiên sẽ ngừng hoạt động. */
  readonly stopped: readonly string[];
  readonly needsConfirm: boolean;
}
export interface Run {
  readonly id: string;
  readonly kind: 'people' | 'sections' | 'enrolments';
  readonly source: 'upload' | 'folder' | 'api';
  readonly name: string;
  readonly status: 'done' | 'blocked' | 'failed';
  readonly summary: Readonly<Record<string, number>>;
  readonly problems: readonly string[];
  readonly createdAt: string;
  readonly by: string | null;
  readonly approvedBy: string | null;
  readonly approvedAt: string | null;
  /** Bị cầu dao chặn và chưa có bản mới hơn: duyệt được. */
  readonly waiting: boolean;
}
export interface Client {
  readonly id: string;
  readonly clientId: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}
