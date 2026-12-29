// Kiểu dữ liệu của /v1/authority (docs/dac-ta/ill-nhan-authority.md, mục 3.3).
export const AUTHORITY_MANAGER = 'authority_manager';

export type Kind = 'person' | 'organization' | 'subject';
export const KIND_LABELS: Record<Kind, string> = { person: 'Người', organization: 'Đơn vị', subject: 'Đề mục' };
export type RefKind = 'see_also' | 'broader' | 'narrower';
export const REF_LABELS: Record<RefKind, string> = { see_also: 'Xem thêm', broader: 'Rộng hơn', narrower: 'Hẹp hơn' };

export interface Hit {
  readonly id: string;
  readonly kind: Kind;
  readonly label: string;
  readonly variants: string[];
  readonly uri: string | null;
  /** Trùng cả tên chuẩn hoặc một tên khác, không kể dấu. */
  readonly exact: boolean;
}
export interface Row extends Omit<Hit, 'exact'> {
  readonly inSchool: boolean;
  readonly records: number;
}
export interface Authority {
  readonly id: string;
  readonly kind: Kind;
  readonly label: string;
  readonly variants: string[];
  readonly uri: string | null;
  readonly sameAs: string[];
  readonly source: string;
  readonly note: string | null;
  readonly scopeNote: string | null;
  readonly personCode: string | null;
  readonly updatedAt: string | null;
  readonly refs: { readonly id: string; readonly authorityKind: Kind; readonly label: string; readonly kind: RefKind }[];
  readonly records: number;
}
export interface Group {
  readonly key: string;
  readonly authorities: { readonly id: string; readonly label: string; readonly uri: string | null; readonly records: number }[];
}
interface Side { readonly id: string; readonly kind: Kind; readonly label: string; readonly variants: string[]; readonly uri: string | null; readonly inSchool: boolean }
export interface Preview {
  readonly from: Side;
  readonly into: Side;
  readonly counts: { readonly contributions: number; readonly subjects: number; readonly alreadyLinked: number; readonly instances: number; readonly publicInstances: number };
  readonly samples: { readonly id: string; readonly title: string; readonly visibility: 'staff' | 'public' | 'withdrawn' }[];
  readonly gains: { readonly variants: string[]; readonly sameAs: string[] };
  readonly effects: string[];
  readonly undoDays: number;
  readonly previewToken: string;
}
export interface Merge {
  readonly id: string;
  readonly kind: Kind;
  readonly fromLabel: string;
  readonly intoId: string;
  readonly intoLabel: string | null;
  readonly state: 'applied' | 'undone';
  readonly counts: Preview['counts'];
  readonly mergedAt: string;
  readonly mergedBy: string;
  readonly undoneAt: string | null;
  readonly undoneBy: string | null;
  readonly undoable: boolean;
}

/** Cầu nối /api/authority của ứng dụng này. */
export const BRIDGE = 'authority';
export const count = (n: number) => n.toLocaleString('vi-VN');
