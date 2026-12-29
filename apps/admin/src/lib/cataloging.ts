// Kiểu dữ liệu và chữ hiển thị, dùng ở cả máy chủ lẫn trình duyệt.
import { ONLINE_FIELDS, showOnline } from './online';

export type Visibility = 'staff' | 'public' | 'withdrawn';
export interface RecordForm {
  kind: string;
  title: string;
  subtitle: string | null;
  language: string;
  publisher: string | null;
  publishedYear: number | null;
  abstract: { vi: string | null; en: string | null };
  /** authorityId: tên chuẩn đã nối (docs/dac-ta/ill-nhan-authority.md, mục 3.3.4). Gửi null là bỏ nối, không gửi là giữ như cũ. */
  contributors: { name: string; role: string; authorityId?: string | null }[];
  subjects: string[];
  isbn: string[];
  issn: string[];
  doi: string[];
}
export interface Item {
  readonly id: string;
  readonly barcode: string;
  readonly libraryId: string;
  readonly library: Record<string, string>;
  readonly shelf: string | null;
  readonly callNumber: string | null;
  readonly loanType: string;
  readonly condition: string;
  readonly version: number;
  readonly away: 'on_loan' | 'reserved' | 'in_transit' | null;
  readonly editable: boolean;
}
export interface CatalogRecord {
  readonly id: string;
  readonly version: number;
  readonly visibility: Visibility;
  readonly firstPublicAt: string | null;
  readonly updatedAt: string;
  readonly updatedBy: string | null;
  readonly hasMarc: boolean;
  readonly form: RecordForm;
  /** Tên chuẩn theo mã, của những người đã nối. */
  readonly authorities?: Readonly<Record<string, string>>;
  readonly items: Item[];
}
export interface Library {
  readonly id: string;
  readonly name: Record<string, string>;
  readonly code: string;
  readonly editable: boolean;
}
export interface Duplicate {
  readonly id: string;
  readonly title: string;
  readonly publishedYear: number | null;
  readonly authors: string[];
  readonly visibility: Visibility;
  readonly reason: 'isbn' | 'doi' | 'title';
}
export interface HistoryEntry {
  readonly at: string;
  readonly by: string | null;
  readonly action: string;
  readonly detail: Record<string, unknown>;
}

export const KINDS: Record<string, string> = {
  book: 'Sách', textbook: 'Giáo trình', thesis: 'Khoá luận, luận văn', article: 'Bài báo', journal: 'Tạp chí',
  dataset: 'Dữ liệu', audio: 'Âm thanh', video: 'Video', map: 'Bản đồ',
  learning_object: 'Học liệu điện tử', learning_resource: 'Khoá học trực tuyến', other: 'Tài liệu khác',
};
export const ROLES: Record<string, string> = {
  author: 'Tác giả', advisor: 'Người hướng dẫn', editor: 'Chủ biên', translator: 'Người dịch', contributor: 'Cộng tác',
};
export const LANGUAGES: Record<string, string> = {
  vi: 'Tiếng Việt', en: 'Tiếng Anh', fr: 'Tiếng Pháp', de: 'Tiếng Đức', zh: 'Tiếng Trung', ja: 'Tiếng Nhật',
  ko: 'Tiếng Hàn', ru: 'Tiếng Nga', lo: 'Tiếng Lào', km: 'Tiếng Khmer', und: 'Chưa xác định',
};
export const VISIBILITY: Record<Visibility, string> = { staff: 'Bản nháp', public: 'Đang công bố', withdrawn: 'Đã gỡ' };
export const LOAN_TYPES: Record<string, string> = { standard: 'Mượn về', short: 'Mượn ngắn hạn', reference: 'Đọc tại chỗ' };
export const CONDITIONS: Record<string, string> = { normal: 'Bình thường', repair: 'Đang sửa', lost: 'Mất', withdrawn: 'Đã thanh lý' };
export const AWAY: Record<string, string> = { on_loan: 'Đang có người mượn', reserved: 'Đang giữ cho người đặt', in_transit: 'Đang chuyển giữa các cơ sở' };

export const FIELDS: Record<string, string> = {
  kind: 'Loại tài liệu', title: 'Nhan đề', subtitle: 'Phụ đề', language: 'Ngôn ngữ', publisher: 'Nhà xuất bản',
  publishedYear: 'Năm xuất bản', abstract: 'Tóm tắt', contributors: 'Tác giả và người tham gia', subjects: 'Chủ đề',
  isbn: 'ISBN', issn: 'ISSN', doi: 'DOI', barcode: 'Mã vạch', libraryId: 'Cơ sở', shelf: 'Kệ',
  callNumber: 'Ký hiệu xếp giá', loanType: 'Cách mượn', condition: 'Tình trạng', ...ONLINE_FIELDS,
};

/** Giá trị của một mục, viết cho người đọc. */
export function show(field: string, value: unknown): string {
  const online = showOnline(field, value);
  if (online) return online;
  if (value === null || value === undefined || value === '') return '(trống)';
  if (field === 'kind') return KINDS[value as string] ?? String(value);
  if (field === 'language') return LANGUAGES[value as string] ?? String(value);
  if (field === 'loanType') return LOAN_TYPES[value as string] ?? String(value);
  if (field === 'condition') return CONDITIONS[value as string] ?? String(value);
  if (field === 'contributors') {
    return (value as RecordForm['contributors']).map(({ name, role, authorityId }) => `${name} (${ROLES[role] ?? role}${authorityId ? ', đã nối tên chuẩn' : ''})`).join('; ') || '(trống)';
  }
  if (field === 'abstract') {
    const { vi, en } = value as RecordForm['abstract'];
    return [vi, en].filter(Boolean).join(' / ') || '(trống)';
  }
  return Array.isArray(value) ? value.join('; ') || '(trống)' : String(value);
}

export const when = (iso: string) =>
  new Intl.DateTimeFormat('vi', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));

export const emptyForm = (): RecordForm => ({
  kind: 'book', title: '', subtitle: null, language: 'vi', publisher: null, publishedYear: null,
  abstract: { vi: null, en: null }, contributors: [{ name: '', role: 'author' }], subjects: [], isbn: [], issn: [], doi: [],
});

export interface Collection {
  readonly id: string;
  readonly parentId: string | null;
  readonly code: string;
  readonly name: { vi: string; en?: string };
  readonly records: number;
  readonly children: number;
}
export interface Placement {
  readonly orgUnit: string | null;
  readonly collections: string[];
}

/** Cây bộ sưu tập thành danh sách phẳng có độ sâu, cha đứng trước con. */
export function flatten(collections: readonly Collection[]): { collection: Collection; depth: number; path: string }[] {
  const children = new Map<string | null, Collection[]>();
  for (const c of collections) children.set(c.parentId, [...(children.get(c.parentId) ?? []), c]);
  const out: { collection: Collection; depth: number; path: string }[] = [];
  const walk = (parent: string | null, depth: number, path: string) => {
    for (const c of children.get(parent) ?? []) {
      const here = path ? `${path} › ${c.name.vi}` : c.name.vi;
      out.push({ collection: c, depth, path: here });
      walk(c.id, depth + 1, here);
    }
  };
  walk(null, 0, '');
  // Cha đã bị xoá ở nơi khác: vẫn hiện, đứng cuối.
  for (const c of collections) if (!out.some((o) => o.collection.id === c.id)) out.push({ collection: c, depth: 0, path: c.name.vi });
  return out;
}
