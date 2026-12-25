export const CIRCULATION_MANAGER = 'circulation_manager';

export interface Station {
  readonly id: string;
  readonly clientId: string;
  readonly name: string;
  readonly libraryId: string | null;
  readonly enabled: boolean;
  readonly lastUsedAt: string | null;
}
export interface Stations {
  /** Cờ tính năng self_service của trường. */
  readonly enabled: boolean;
  readonly stations: readonly Station[];
  readonly libraries: readonly { readonly id: string; readonly code: string; readonly name: Record<string, string> }[];
}
