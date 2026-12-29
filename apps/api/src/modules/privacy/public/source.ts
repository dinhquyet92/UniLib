import type { FactoryProvider } from '@nestjs/common';
import type { Tx } from '../../../database/database.js';

/** Giá trị một ô khi xuất. Ngày giờ ghi ISO 8601; mảng và đối tượng chỉ có trong du-lieu.json, CSV ghi dạng JSON. */
export type Cell = string | number | boolean | null | readonly Cell[] | { readonly [key: string]: Cell };
export type Row = Readonly<Record<string, Cell>>;
export interface Text {
  readonly vi: string;
  readonly en: string;
}

/** Căn cứ giữ dữ liệu, hiện ra cho bạn đọc. Pháp chế của trường xác nhận từng dòng (docs/dac-ta/phap-ly-vn.md, mục 10). */
export type Basis = 'service' | 'legal' | 'consent' | 'security';

/** Việc đang khiến chưa xoá được dữ liệu của người này (mục 3.3): sách chưa trả, nợ... */
export interface Hold {
  readonly code: string;
  readonly message: Text;
}

export interface PersonalDataSourceDef {
  /** Khoá ổn định, chữ thường và gạch ngang: 'circulation'. Là tên tệp trong gói xuất, nên đừng đổi. */
  readonly key: string;
  readonly label: Text;
  readonly purpose: Text;
  /** Giữ tới khi nào: "90 ngày sau khi trả, nếu hết nợ". */
  readonly keep: Text;
  readonly basis: Basis;
  /**
   * Mọi bảng `schema.table` có khoá ngoại trỏ tới iam.person mà nguồn này chịu trách nhiệm xuất và xoá. Bài thử
   * `personal-data-coverage` đối chiếu với CSDL: bảng mới có cột người mà không ai khai thì bài thử hỏng.
   */
  readonly tables: readonly string[];
  /**
   * Dữ liệu của MỘT người. Mỗi khoá của kết quả là một bảng trong gói (`<key>/<khoá>.csv`), mỗi phần tử là một dòng.
   * Chỉ trả cột có ích cho chủ thể; không trả dữ liệu của người khác (kể cả tên nhân viên đã xử lý) hay khoá bí mật.
   * Tối đa vài nghìn dòng mỗi bảng; nhiều hơn thì cắt và ghi vào `truncated` của gói.
   * Chạy trong giao dịch của người đang gọi (app.person_id đã đặt) hoặc của người phụ trách khi xử lý yêu cầu.
   */
  readonly export: (tx: Tx, personId: string) => Promise<Readonly<Record<string, readonly Row[]>>>;
  /** Việc còn nghĩa vụ. Bỏ qua nếu nguồn không có nghĩa vụ nào. */
  readonly holds?: (tx: Tx, personId: string) => Promise<readonly Hold[]>;
  /**
   * Xoá hay ẩn danh dữ liệu của MỘT người theo mục 3.3. Phải chạy lại nhiều lần vẫn cùng kết quả, trong giao dịch đang có,
   * và không đụng `iam.person` (module privacy lo). Không xoá dòng của người khác.
   * - 'optional': chỉ phần bạn đọc tự chọn dùng và không cần cho nghĩa vụ nào (ghi chú, thông báo, lịch sử đọc...). Chạy cả khi còn nghĩa vụ.
   * - 'full': người đã rời trường và hết nghĩa vụ: thêm mọi phần còn lại mà bảng ở mục 3.3 cho phép xoá hay bỏ liên kết.
   * Dữ liệu phải giữ (sổ phí, chứng từ thanh toán, luận văn đã công bố...) thì giữ nguyên và tính vào `kept`.
   */
  readonly erase?: (tx: Tx, personId: string, scope: EraseScope) => Promise<EraseResult>;
}

export type EraseScope = 'optional' | 'full';
export interface EraseResult {
  /** Dòng xoá hẳn. */
  readonly deleted: number;
  /** Dòng còn nhưng không còn liên kết tới người. */
  readonly anonymised: number;
  /** Dòng của người này còn lại vì phải giữ. */
  readonly kept: number;
}

export class PersonalData {
  constructor(readonly def: PersonalDataSourceDef) {}
}

/**
 * Thêm vào `providers` của module giữ dữ liệu cá nhân; không phải khai thêm ở đâu (docs/dac-ta/phap-ly-vn.md, mục 3.1).
 * Module `privacy` tìm các khai báo này lúc khởi động. Hai nguồn trùng khoá thì API không khởi động.
 */
export const declarePersonalData = (def: PersonalDataSourceDef): FactoryProvider<PersonalData> => ({
  provide: Symbol(`personal-data:${def.key}`), useFactory: () => new PersonalData(def),
});

/** Số dòng tối đa mỗi bảng khi xuất. */
export const EXPORT_LIMIT = 5_000;

/** Ngày giờ ra ISO 8601 cho gói xuất. */
export const iso = (value: Date | string | null | undefined): string | null =>
  value === null || value === undefined ? null : new Date(value).toISOString();
