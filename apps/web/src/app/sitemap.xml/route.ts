import { fromApi, origin, textResponse, unavailable } from '../../features/seo/serve';
import { sitemapIndex } from '../../features/seo/xml';

export const dynamic = 'force-dynamic'; // theo tên miền của từng trường

/** Chỉ mục sitemap (docs/dac-ta/repo-chuan.md, mục 3.4): mỗi tệp tối đa 10.000 URL. */
export async function GET(request: Request) {
  try {
    const index = await fromApi<{ files: number; updatedAt: string | null }>('/v1/seo/sitemap');
    if (!index) return unavailable();
    return textResponse(request, sitemapIndex(await origin(), index.files, index.updatedAt), 'application/xml; charset=utf-8', 60);
  } catch (error) {
    console.error('Sitemap lỗi:', (error as Error).message);
    return unavailable();
  }
}
