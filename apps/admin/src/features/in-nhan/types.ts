/** Dòng dữ liệu nhãn do API trả (GET /v1/labels/items và /cards). */
export interface ItemLabel {
  readonly id: string;
  readonly instanceId: string;
  readonly barcode: string;
  readonly callNumber: string | null;
  readonly title: string;
  readonly library: string;
  readonly shelf: string | null;
}
export interface CardLabel {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: string | null;
  /** yyyy-mm-dd, ngày cuối còn hiệu lực. null: không giới hạn. */
  readonly validTo: string | null;
}
export type Label = ItemLabel | CardLabel;
export const isCard = (label: Label): label is CardLabel => 'code' in label;

export const AFFILIATION: Record<string, string> = {
  undergraduate: 'Sinh viên', postgraduate: 'Học viên sau đại học', lecturer: 'Giảng viên', staff: 'Cán bộ', alumni: 'Cựu sinh viên', guest: 'Khách',
};
export const dmy = (iso: string): string => iso.split('-').reverse().join('/');
