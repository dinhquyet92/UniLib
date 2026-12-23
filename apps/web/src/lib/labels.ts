import type { Online } from './catalog';

const KIND: Record<string, string> = {
  book: 'Sách', textbook: 'Giáo trình', thesis: 'Khoá luận, luận văn', article: 'Bài báo', journal: 'Tạp chí',
  dataset: 'Dữ liệu', audio: 'Âm thanh', video: 'Video', map: 'Bản đồ',
  learning_object: 'Học liệu điện tử', learning_resource: 'Khoá học trực tuyến', other: 'Tài liệu khác',
};
export const kindLabel = (kind: string) => KIND[kind] ?? 'Tài liệu';

export const KIND_GROUPS: Record<string, string> = {
  thesis: 'Khoá luận, luận văn', book: 'Sách, giáo trình', article: 'Bài báo, tạp chí',
  media: 'Bài giảng, video', learning: 'Học liệu điện tử, khoá học', other: 'Loại khác',
};

export const ONLINE: Record<Online, string> = {
  open: 'Mở cho mọi người',
  signed_in: 'Đọc online, cần đăng nhập',
  restricted: 'Đọc online có điều kiện',
};

const languages = new Intl.DisplayNames('vi', { type: 'language' });
export function languageLabel(code: string): string {
  try {
    const name = languages.of(code) ?? code;
    return name.charAt(0).toUpperCase() + name.slice(1);
  } catch {
    return code;
  }
}

export function documentPath(id: string, title: string): string {
  const slug = title
    .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ', 'd')
    .replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-+|-+$/g, '');
  return `/vi/tai-lieu/${id}${slug && `/${slug}`}`;
}
