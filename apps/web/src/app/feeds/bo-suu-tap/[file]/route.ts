import { serveFeed } from '../../../../features/seo/feed';
import { missing } from '../../../../features/seo/serve';

export const dynamic = 'force-dynamic'; // theo tên miền của từng trường

/** /feeds/bo-suu-tap/{mã}.xml (RSS) hoặc .atom (Atom). */
export async function GET(request: Request, { params }: { params: Promise<{ file: string }> }) {
  const match = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(xml|atom)$/.exec((await params).file);
  if (!match) return missing();
  return serveFeed(request, match[1]!, match[2] === 'xml' ? 'rss' : 'atom');
}
