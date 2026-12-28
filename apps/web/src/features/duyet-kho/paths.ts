// Thuần chữ, không kéo theo React hay CSS: sitemap và trang dùng chung một hàm.
/** Địa chỉ chính tắc của một bộ sưu tập: mã và tên không dấu, như trang tài liệu. */
export function collectionPath(id: string, name: string): string {
  const slug = name
    .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ', 'd')
    .replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-+|-+$/g, '');
  return `/vi/bo-suu-tap/${id}${slug && `/${slug}`}`;
}
