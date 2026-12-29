import 'server-only';
import { brand } from '../../lib/brand';
import { documentPath } from '../../lib/labels';
import { collectionPath } from '../duyet-kho/paths';
import { fromApi, missing, origin, textResponse, unavailable } from './serve';
import { atom, type FeedItem, rss } from './xml';

interface FeedData {
  readonly collection: { readonly id: string; readonly name: string } | null;
  readonly items: ReadonlyArray<{ id: string; title: string; authors: string[]; summary: string; publishedAt: string; updatedAt: string }>;
}

/** Feed "mới nhất" của cả kho (`collection` rỗng) hoặc của một bộ sưu tập, theo RSS 2.0 hoặc Atom. */
export async function serveFeed(request: Request, collection: string | null, kind: 'rss' | 'atom'): Promise<Response> {
  try {
    const data = await fromApi<FeedData>(`/v1/seo/feed${collection ? `?collection=${collection}` : ''}`);
    if (!data) return missing();
    const library = (await brand()).libraryName.vi ?? 'Thư viện';
    const ext = kind === 'rss' ? 'xml' : 'atom';
    const meta = data.collection
      ? { title: `${data.collection.name} - ${library}`, description: `Tài liệu mới trong bộ sưu tập ${data.collection.name}`, selfPath: `/feeds/bo-suu-tap/${data.collection.id}.${ext}`, htmlPath: collectionPath(data.collection.id, data.collection.name) }
      : { title: `Tài liệu mới - ${library}`, description: `Tài liệu mới công bố ở ${library}`, selfPath: `/feeds/moi-nhat.${ext}`, htmlPath: '/vi/duyet-kho' };
    const items: FeedItem[] = data.items.map((item) => ({ ...item, path: documentPath(item.id, item.title) }));
    const base = await origin();
    const body = (kind === 'rss' ? rss : atom)(base, { ...meta, owner: library }, items);
    return textResponse(request, body, kind === 'rss' ? 'application/rss+xml; charset=utf-8' : 'application/atom+xml; charset=utf-8', 300);
  } catch (error) {
    console.error('Feed lỗi:', (error as Error).message);
    return unavailable();
  }
}
