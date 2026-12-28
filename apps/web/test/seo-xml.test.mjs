import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { atom, DISALLOWED, esc, robots, rss, sitemapIndex, urlset } from '../src/features/seo/xml.ts';

// XML của sitemap, robots, RSS, Atom (docs/dac-ta/repo-chuan.md, mục 3.4). Cần xmllint: thiếu thì bài HỎNG, không bỏ qua.
// XSD sitemap là bản tự viết ở apps/api/test/xsd (chưa kiểm với XSD chính thức); RSS và Atom kiểm cấu trúc bằng XPath.
const xsd = (name) => fileURLToPath(new URL(`../../api/test/xsd/${name}`, import.meta.url));
function lint(text, ...args) {
  const run = spawnSync('xmllint', [...args, '-'], { input: text, encoding: 'utf8' });
  assert.equal(run.error, undefined, `Cần cài xmllint (libxml2-utils): ${run.error?.message}`);
  return run;
}
const valid = (text, schema) => {
  const run = lint(text, '--noout', '--nonet', '--schema', xsd(schema));
  assert.equal(run.status, 0, run.stderr);
};
const xpath = (text, expression) => {
  const run = lint(text, '--xpath', expression);
  assert.equal(run.status, 0, `${expression}: ${run.stderr}`);
  return run.stdout.trim();
};

const ORIGIN = 'https://lib.truong.example';
const ITEMS = [
  { id: '1', title: 'Giải tích & đại số <1>', authors: ['Nguyễn Văn A', 'Trần "B"'], summary: 'Tóm tắt có <thẻ> và & ký tự', publishedAt: '2026-03-02T10:00:00Z', updatedAt: '2026-03-03T10:00:00Z', path: '/vi/tai-lieu/1/giai-tich' },
  { id: '2', title: 'Không tác giả', authors: [], summary: '', publishedAt: '2026-03-01T10:00:00Z', updatedAt: '2026-03-01T10:00:00Z', path: '/vi/tai-lieu/2/khong-tac-gia' },
];
const META = { title: 'Tài liệu mới & hay', description: 'Mô tả', owner: 'Thư viện', selfPath: '/feeds/moi-nhat.xml', htmlPath: '/vi/duyet-kho' };

test('Sitemap: chỉ mục và tệp đúng XSD, mọi địa chỉ cùng host', () => {
  const index = sitemapIndex(ORIGIN, 3, '2026-03-03T10:00:00Z');
  valid(index, 'siteindex.xsd');
  assert.equal(xpath(index, 'count(//*[local-name()="sitemap"])'), '3');
  assert.match(index, /<loc>https:\/\/lib\.truong\.example\/sitemaps\/2\.xml<\/loc>/);
  const set = urlset(ORIGIN, [{ path: '/' }, { path: '/vi/tai-lieu/1/giai-tich', lastmod: '2026-03-03T10:00:00Z' }, { path: '/vi/bo-suu-tap/x/a&b' }]);
  valid(set, 'sitemap.xsd');
  for (const [, loc] of set.matchAll(/<loc>([^<]+)<\/loc>/g)) assert.ok(loc.startsWith(`${ORIGIN}/`), loc);
  assert.match(set, /a&amp;b/);
});

test('Sitemap sai bị XSD bắt (bài thử có hiệu lực)', () => {
  const run = lint('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><lastmod>x</lastmod></url></urlset>', '--noout', '--nonet', '--schema', xsd('sitemap.xsd'));
  assert.notEqual(run.status, 0);
});

test('robots.txt: cho Googlebot vào trang duyệt và tài liệu, chặn trình đọc, tìm kiếm, tài khoản, API, tệp', () => {
  const text = robots(ORIGIN);
  assert.match(text, /^User-agent: \*\nAllow: \/\n/);
  for (const path of ['/api/', '/tai-khoan/', '/vi/doc/', '/vi/tim-kiem', '/bitstreams/']) assert.ok(text.includes(`Disallow: ${path}\n`), path);
  assert.equal(DISALLOWED.length, 5);
  assert.ok(!/Disallow: \/(vi\/(duyet-kho|tai-lieu|bo-suu-tap))?\n/.test(text));
  assert.ok(text.endsWith(`Sitemap: ${ORIGIN}/sitemap.xml\n`));
});

test('RSS 2.0: channel đủ title, link, description; mục có liên kết trang, không có liên kết tệp', () => {
  const body = rss(ORIGIN, META, ITEMS);
  assert.equal(xpath(body, 'string(/rss/@version)'), '2.0');
  assert.equal(xpath(body, 'string(/rss/channel/title)'), 'Tài liệu mới & hay');
  assert.equal(xpath(body, 'string(/rss/channel/link)'), `${ORIGIN}/vi/duyet-kho`);
  assert.equal(xpath(body, 'string(/rss/channel/description)'), 'Mô tả');
  assert.equal(xpath(body, 'count(/rss/channel/item)'), '2');
  assert.equal(xpath(body, 'string(/rss/channel/item[1]/title)'), 'Giải tích & đại số <1>');
  assert.equal(xpath(body, 'string(/rss/channel/item[1]/link)'), `${ORIGIN}/vi/tai-lieu/1/giai-tich`);
  assert.equal(xpath(body, 'count(/rss/channel/item[1]/*[local-name()="creator"])'), '2');
  assert.equal(xpath(body, 'string(/rss/channel/item[1]/description)'), 'Tóm tắt có <thẻ> và & ký tự');
  assert.match(xpath(body, 'string(/rss/channel/item[1]/pubDate)'), /^Mon, 02 Mar 2026 10:00:00 GMT$/);
  assert.ok(!/enclosure|bitstreams|\.pdf/i.test(body));
});

test('Atom (RFC 4287): id, title, updated ở feed và từng mục; tác giả', () => {
  const body = atom(ORIGIN, { ...META, selfPath: '/feeds/moi-nhat.atom' }, ITEMS);
  assert.equal(xpath(body, 'string(/*[local-name()="feed"]/*[local-name()="id"])'), `${ORIGIN}/feeds/moi-nhat.atom`);
  assert.equal(xpath(body, 'string(/*[local-name()="feed"]/*[local-name()="updated"])'), '2026-03-03T10:00:00Z');
  assert.equal(xpath(body, 'count(/*[local-name()="feed"]/*[local-name()="entry"])'), '2');
  for (const name of ['id', 'title', 'updated']) assert.equal(xpath(body, `count(/*[local-name()="feed"]/*[local-name()="entry"]/*[local-name()="${name}"])`), '2', name);
  assert.equal(xpath(body, 'string(/*[local-name()="feed"]/*[local-name()="entry"][1]/*[local-name()="link"]/@href)'), `${ORIGIN}/vi/tai-lieu/1/giai-tich`);
  assert.equal(xpath(body, 'count(/*[local-name()="feed"]/*[local-name()="author"])'), '1');
});

test('Feed rỗng vẫn hợp lệ; ký tự điều khiển bị bỏ', () => {
  assert.equal(xpath(rss(ORIGIN, META, []), 'count(/rss/channel/item)'), '0');
  assert.equal(xpath(atom(ORIGIN, META, []), 'count(/*[local-name()="feed"]/*[local-name()="entry"])'), '0');
  assert.equal(esc('a\u0000b\u000bc&d'), 'abc&amp;d');
});
