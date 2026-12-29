export const CIRCULATION_MANAGER = 'circulation_manager';

export interface Station {
  readonly id: string;
  readonly clientId: string;
  readonly name: string;
  readonly libraryId: string | null;
  readonly enabled: boolean;
  readonly lastUsedAt: string | null;
  /** Lệnh SIP2 tuỳ chọn đang bật cho trạm (mặc định không có). */
  readonly sipCommands: readonly string[];
}
export interface Stations {
  /** Cờ tính năng self_service của trường. */
  readonly enabled: boolean;
  readonly stations: readonly Station[];
  /** Lệnh SIP2 tuỳ chọn mà máy chủ hỗ trợ. */
  readonly commands: readonly { readonly code: string; readonly name: string; readonly about: string }[];
  readonly libraries: readonly { readonly id: string; readonly code: string; readonly name: Record<string, string> }[];
}
