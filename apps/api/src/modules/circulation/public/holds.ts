/**
 * Hợp đồng đặt trước cho module khác (API công khai, SIP2 lệnh 15). Cùng luật với quầy và trang bạn đọc: cùng `Desk.placeHold`.
 * Module dùng: `imports: [CirculationDeskModule]` (từ ../circulation/public.js) rồi tiêm `HoldPort`.
 * Từ chối thì ném HttpException, đọc mã bằng `refusalOf` (public/loans.ts). Nhật ký ghi là máy, kèm mã máy.
 */

export interface HoldView {
  readonly id: string;
  readonly instanceId: string;
  readonly title: string;
  readonly state: string;
  readonly pickupLibrary: string;
  readonly pickupUntil: string | null;
  /** Dùng làm `If-Match` khi huỷ: đổi khi trạng thái đổi. */
  readonly etag: string;
}

export interface PlaceHold {
  /** Mã trên thẻ của bạn đọc. */
  readonly patronCode: string;
  readonly instanceId: string;
  /** Mã cơ sở nhận sách. */
  readonly libraryCode: string;
}

export interface CancelHold {
  readonly holdId: string;
  readonly patronCode: string;
  /** `If-Match` của bên gọi; undefined thì 428, lệch thì 412. */
  readonly ifMatch: string | undefined;
}

export abstract class HoldPort {
  abstract place(input: PlaceHold, clientId: string): Promise<HoldView>;
  abstract cancel(input: CancelHold, clientId: string): Promise<{ cancelled: true }>;
}

/** ETag của một đặt trước: cùng hàm cho trang đọc và lệnh huỷ. */
export { holdTag } from './hold-tag.js';
