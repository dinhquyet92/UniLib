import { collectionPath } from '../../../features/duyet-kho/paths';
import { fromApi, missing, origin, textResponse, unavailable } from '../../../features/seo/serve';
import { type PageEntry, urlset } from '../../../features/seo/xml';
import { documentPath } from '../../../lib/labels';

export const dynamic = 'force-dynamic'; // theo tên miền của từng trường

/** Các trang tĩnh nằm ở tệp 0: trang chủ, trang duyệt kho, từng bộ sưu tập. */
const STATIC = ['/', '/vi/duyet-kho', '/vi/duyet-kho/tac-gia', '/vi/duyet-kho/nhan-de', '/vi/duyet-kho/ngay', '/vi/duyet-kho/chu-de', '/vi/bo-suu-tap'];

export async function GET(request: Request, { params }: { params: Promise<{ file: string }> }) {
  const match = /^(\d{1,6})\.xml$/.exec((await params).file);
  if (!match) return missing();
  const n = Number(match[1]);
  try {
    const found = await fromApi<{ items: { id: string; title: string; updatedAt: string }[] }>(`/v1/seo/sitemap/${n}`);
    if (!found) return missing();
    const pages: PageEntry[] = [];
    if (n === 0) {
      const tree = await fromApi<{ items: { id: string; name: { vi: string } }[] }>('/v1/collections');
      pages.push(...STATIC.map((path) => ({ path })), ...(tree?.items ?? []).map(({ id, name }) => ({ path: collectionPath(id, name.vi) })));
    }
    pages.push(...found.items.map(({ id, title, updatedAt }) => ({ path: documentPath(id, title), lastmod: updatedAt })));
    return textResponse(request, urlset(await origin(), pages), 'application/xml; charset=utf-8', 60);
  } catch (error) {
    console.error('Sitemap lỗi:', (error as Error).message);
    return unavailable();
  }
}
