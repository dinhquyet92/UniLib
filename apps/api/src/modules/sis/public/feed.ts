import type { EnrolmentFeed, Feed, SectionFeed } from '../../course/public/sync.js';

export type PersonKind = 'undergraduate' | 'postgraduate' | 'lecturer' | 'staff' | 'alumni';
/** Một tư cách của một người ở trường. Một người có thể có nhiều dòng. */
export interface PersonFeed {
  readonly code: string;
  readonly fullName: string;
  readonly email: string | null;
  readonly kind: PersonKind;
  readonly orgUnit: string | null;
  readonly status: 'active' | 'suspended' | 'departed';
  /** Ngày đầu, ngày cuối (gồm cả hai), YYYY-MM-DD. null: nguồn không ghi. */
  readonly from: string | null;
  readonly to: string | null;
}
export interface PeopleFeed extends Feed<PersonFeed> {
  /** Mọi mã có trong nguồn, kể cả ở dòng lỗi: dòng lỗi không làm ai bị coi là vắng mặt. */
  readonly codes: ReadonlySet<string>;
  /** Mã có ít nhất một dòng lỗi: chưa đủ thông tin về người đó nên không đổi gì. */
  readonly broken: ReadonlySet<string>;
}

interface Batch<Kind, Records> {
  readonly kind: Kind;
  /** Tên hiện cho người quản lý, và phân biệt các luồng cùng loại: tên tệp hoặc tên endpoint. */
  readonly name: string;
  /** Đổi khi dữ liệu đổi. Bản đã xử lý thì không làm lại. */
  readonly version: string;
  /** Ném CsvError nếu cả bản dữ liệu không dùng được. */
  read(): Records | Promise<Records>;
}
export type SisBatch =
  /** `complete`: đây là danh sách đầy đủ, người vắng mặt thì ngừng hoạt động. */
  | (Batch<'people', PeopleFeed> & { readonly complete: boolean })
  | Batch<'sections', Feed<SectionFeed>>
  | Batch<'enrolments', Feed<EnrolmentFeed>>;

/**
 * Cổng tới Quản lý đào tạo của trường đang phục vụ (docs/dac-ta/sis.md, mục 4). Hôm nay là thư mục CSV; có API thì viết thêm một
 * lớp trả về đúng các kiểu này, phần áp dụng, cầu dao và màn hình giữ nguyên.
 */
export abstract class SisFeed {
  abstract readonly source: 'folder' | 'api';
  /** Bản mới nhất của từng luồng, theo thứ tự phải áp: người, rồi lớp, rồi danh sách lớp. */
  abstract batches(): AsyncIterable<SisBatch>;
}
