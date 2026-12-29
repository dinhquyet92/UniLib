export type State = 'draft' | 'previewed' | 'applying' | 'applied' | 'undoing' | 'undone';
export type OpType =
  | 'add_subject' | 'remove_subject' | 'add_collection' | 'remove_collection' | 'set_collection'
  | 'set_language' | 'set_publisher' | 'set_year' | 'replace_text' | 'set_kind';

export interface Operation {
  readonly type: OpType;
  readonly label?: string;
  readonly collectionId?: string;
  readonly value?: string | number | null;
  readonly field?: string;
  readonly find?: string;
  readonly replace?: string;
  readonly from?: string;
  readonly to?: string;
}
export interface Collection { readonly id: string; readonly code: string; readonly name: Record<string, string> }
export interface Options {
  readonly enabled: boolean;
  readonly operations?: readonly { readonly type: OpType; readonly label: string }[];
  readonly kindMoves?: Record<string, readonly string[]>;
  readonly collections?: readonly Collection[];
  readonly limits?: { readonly records: number; readonly oaiWarning: number; readonly previewRows: number; readonly undoDays: number };
}
export interface Counts { readonly total: number; readonly changed: number; readonly unchanged: number; readonly errors: number }
export interface Run {
  readonly id: string;
  readonly state: State;
  readonly createdAt: string;
  readonly createdBy: string | null;
  readonly selection: { readonly by: 'filter' | 'list'; readonly q?: string; readonly status?: string | null; readonly tokens?: number; readonly unmatched?: number };
  readonly operations: readonly Operation[];
  readonly total: number;
  readonly preview: Counts | null;
  readonly counts: Record<'pending' | 'applied' | 'unchanged' | 'conflict' | 'error' | 'undone' | 'undo_conflict', number>;
  readonly problems: readonly { readonly id: string; readonly title: string; readonly state: string; readonly message: string | null }[];
  readonly undoUntil: string | null;
  readonly canUndo: boolean;
}
export interface PreviewRow {
  readonly id: string;
  readonly title: string;
  readonly status: 'changed' | 'error';
  readonly message?: string;
  readonly changes: Record<string, { readonly from: unknown; readonly to: unknown }>;
}
export interface Preview {
  readonly id: string;
  readonly counts: Counts;
  readonly rows: readonly PreviewRow[];
  readonly page: number;
  readonly pages: number;
  readonly shownMax: number;
  readonly oaiWarning: boolean;
  readonly oaiWarningAt: number;
}
export interface HistoryRow {
  readonly id: string;
  readonly state: State;
  readonly operations: readonly Operation[];
  readonly preview: Counts | null;
  readonly createdAt: string;
  readonly createdBy: string | null;
  readonly applied: number;
  readonly undone: number;
}

export const STATES: Record<State, readonly [string, 'neutral' | 'ok' | 'warn' | 'bad' | 'info']> = {
  draft: ['Nháp', 'neutral'], previewed: ['Đã xem trước', 'info'], applying: ['Đang áp dụng', 'warn'],
  applied: ['Đã áp dụng', 'ok'], undoing: ['Đang hoàn tác', 'warn'], undone: ['Đã hoàn tác', 'neutral'],
};
export const FIELD_LABELS: Record<string, string> = {
  subjects: 'Đề mục', collections: 'Bộ sưu tập', language: 'Ngôn ngữ', publisher: 'Nhà xuất bản',
  publishedYear: 'Năm xuất bản', abstract: 'Tóm tắt', kind: 'Loại tài liệu',
};
export const TEXT_FIELDS: Record<string, string> = { publisher: 'Nhà xuất bản', abstractVi: 'Tóm tắt tiếng Việt', abstractEn: 'Tóm tắt tiếng Anh' };
export const STATUS_FILTERS: Record<string, string> = { '': 'Mọi trạng thái', public: 'Đang công bố', staff: 'Bản nháp', withdrawn: 'Đã gỡ' };
export const PROBLEM_LABELS: Record<string, string> = { conflict: 'Xung đột', error: 'Lỗi', undo_conflict: 'Không hoàn tác được' };
