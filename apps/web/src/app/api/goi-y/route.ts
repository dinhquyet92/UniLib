import { callApi } from '../../../lib/api';

/** Gợi ý khi gõ (docs/13, mục 13.1). Không có gì riêng tư nên cache riêng ở trình duyệt một phút. */
export async function GET(request: Request): Promise<Response> {
  const q = new URL(request.url).searchParams.get('q') ?? '';
  if (q.length < 2 || q.length > 100) return answer({ suggestions: [] });
  try {
    return answer(await callApi(request.headers.get('host') ?? '', `/v1/search/suggest?q=${encodeURIComponent(q)}`));
  } catch (error) {
    console.error('Gợi ý không gọi được API:', (error as Error).message);
    return answer({ suggestions: [] }, 0);
  }
}

const answer = (body: unknown, maxAge = 60) =>
  Response.json(body, { headers: { 'cache-control': maxAge ? `private, max-age=${maxAge}` : 'no-store' } });
