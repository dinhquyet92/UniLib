// Dựng XML cho sitemap, robots.txt, RSS 2.0 và Atom (docs/dac-ta/repo-chuan.md, mục 3.4). Thuần chữ, không import gì:
// bài thử ở apps/api/test/seo.test.ts nạp thẳng tệp này rồi kiểm bằng xmllint.

/** Bỏ ký tự XML 1.0 không cho phép rồi thoát ký tự đặc biệt: tên bộ sưu tập, tác giả đều đi qua đây. */
export const esc = (text: string): string =>
  text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const PROLOG = '<?xml version="1.0" encoding="UTF-8"?>\n';
const SITEMAP_NS = 'http://www.sitemaps.org/schemas/sitemap/0.9';

export interface PageEntry { readonly path: string; readonly lastmod?: string | null }

/** Chỉ mục sitemap: mọi tệp cùng host với `origin` (sitemaps.org). */
export function sitemapIndex(origin: string, files: number, lastmod: string | null): string {
  const rows = Array.from({ length: files }, (_, n) =>
    `<sitemap><loc>${esc(`${origin}/sitemaps/${n}.xml`)}</loc>${lastmod ? `<lastmod>${esc(lastmod)}</lastmod>` : ''}</sitemap>`);
  return `${PROLOG}<sitemapindex xmlns="${SITEMAP_NS}">${rows.join('')}</sitemapindex>\n`;
}

export function urlset(origin: string, entries: readonly PageEntry[]): string {
  const rows = entries.map(({ path, lastmod }) => `<url><loc>${esc(`${origin}${path}`)}</loc>${lastmod ? `<lastmod>${esc(lastmod)}</lastmod>` : ''}</url>`);
  return `${PROLOG}<urlset xmlns="${SITEMAP_NS}">${rows.join('')}</urlset>\n`;
}

/** Không chặn Googlebot khỏi trang duyệt hay trang tài liệu; chặn trình đọc, tìm kiếm, tài khoản, API và tệp. */
export const DISALLOWED = ['/api/', '/tai-khoan/', '/vi/doc/', '/vi/tim-kiem', '/bitstreams/'] as const;
export const robots = (origin: string): string =>
  `User-agent: *\nAllow: /\n${DISALLOWED.map((path) => `Disallow: ${path}\n`).join('')}\nSitemap: ${origin}/sitemap.xml\n`;

export interface FeedItem {
  readonly id: string;
  readonly title: string;
  readonly authors: readonly string[];
  readonly summary: string;
  readonly publishedAt: string;
  readonly updatedAt: string;
  /** Địa chỉ trang tài liệu (đường dẫn chính tắc, có slug). */
  readonly path: string;
}
export interface FeedMeta {
  readonly title: string;
  readonly description: string;
  /** Tên người đứng tên cho Atom (bắt buộc ở feed hoặc từng mục). */
  readonly owner: string;
  /** Đường dẫn của chính feed và của trang HTML tương ứng. */
  readonly selfPath: string;
  readonly htmlPath: string;
}

const newest = (items: readonly FeedItem[]) => items.reduce((best, { updatedAt }) => (updatedAt > best ? updatedAt : best), '1970-01-01T00:00:00Z');

/** RSS 2.0: channel có đủ title, link, description. Không có liên kết tệp, chỉ trang tài liệu. */
export function rss(origin: string, meta: FeedMeta, items: readonly FeedItem[]): string {
  const rows = items.map((item) => {
    const link = esc(`${origin}${item.path}`);
    return `<item><title>${esc(item.title)}</title><link>${link}</link><guid isPermaLink="true">${link}</guid>`
      + `<pubDate>${new Date(item.publishedAt).toUTCString()}</pubDate>`
      + `${item.summary ? `<description>${esc(item.summary)}</description>` : '<description/>'}`
      + `${item.authors.map((name) => `<dc:creator>${esc(name)}</dc:creator>`).join('')}</item>`;
  });
  return `${PROLOG}<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>`
    + `<title>${esc(meta.title)}</title><link>${esc(origin + meta.htmlPath)}</link><description>${esc(meta.description)}</description>`
    + `<language>vi</language><lastBuildDate>${new Date(newest(items)).toUTCString()}</lastBuildDate>`
    + `<atom:link href="${esc(origin + meta.selfPath)}" rel="self" type="application/rss+xml"/>${rows.join('')}</channel></rss>\n`;
}

/** Atom (RFC 4287): id, title, updated bắt buộc ở feed và từng mục; mỗi mục có tác giả hoặc kế thừa của feed. */
export function atom(origin: string, meta: FeedMeta, items: readonly FeedItem[]): string {
  const rows = items.map((item) => {
    const link = esc(`${origin}${item.path}`);
    return `<entry><id>${link}</id><title>${esc(item.title)}</title><link rel="alternate" type="text/html" href="${link}"/>`
      + `<published>${esc(item.publishedAt)}</published><updated>${esc(item.updatedAt)}</updated>`
      + `${item.authors.map((name) => `<author><name>${esc(name)}</name></author>`).join('')}`
      + `${item.summary ? `<summary type="text">${esc(item.summary)}</summary>` : ''}</entry>`;
  });
  return `${PROLOG}<feed xmlns="http://www.w3.org/2005/Atom"><id>${esc(origin + meta.selfPath)}</id><title>${esc(meta.title)}</title>`
    + `<subtitle>${esc(meta.description)}</subtitle><updated>${esc(newest(items))}</updated>`
    + `<link rel="self" type="application/atom+xml" href="${esc(origin + meta.selfPath)}"/><link rel="alternate" type="text/html" href="${esc(origin + meta.htmlPath)}"/>`
    + `<author><name>${esc(meta.owner)}</name></author>${rows.join('')}</feed>\n`;
}
