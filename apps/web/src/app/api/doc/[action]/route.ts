import { ApiError } from '../../../../lib/api';
import { asReader, saveReadingPosition } from '../../../../lib/reading-api';

type Context = { params: Promise<{ action: string }> };
type Body = { objectId?: unknown; ticket?: unknown; page?: unknown; q?: unknown };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Trình đọc trong trình duyệt gọi vào đây; mã truy cập ở lại phía máy chủ. */
export async function POST(request: Request, { params }: Context): Promise<Response> {
  const { action } = await params;
  const origin = request.headers.get('origin');
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get('host')) return answer(403);
  const text = await request.text();
  if (text.length > 1_000) return answer(413);
  try {
    const { objectId, ticket, page, q } = JSON.parse(text) as Body;
    if (action === 'open') return answer(200, await asReader('/v1/read-sessions', { objectId }));
    if (action === 'renew') return answer(200, await asReader('/v1/read-sessions/renew', { ticket }));
    if (action === 'close') return answer(200, await asReader('/v1/read-sessions/close', { ticket }));
    if (action === 'search') return answer(200, await asReader('/v1/read-sessions/search', { ticket, q }));
    if (action === 'text') return answer(200, await asReader('/v1/read-sessions/text', { ticket, page }));
    if (action === 'position' && typeof objectId === 'string' && UUID.test(objectId)) {
      await saveReadingPosition(objectId, page as number);
      return answer(200);
    }
    return answer(404);
  } catch (error) {
    if (error instanceof SyntaxError) return answer(400);
    // Mở mà bản dựng trang chưa xong: trình đọc nói "đang chuẩn bị" thay vì thử lại mãi.
    if (error instanceof ApiError) return answer(error.status, error.status === 503 ? { reason: 'preparing' } : {});
    console.error('Trình đọc không gọi được API:', (error as Error).message);
    return answer(502);
  }
}

const answer = (status: number, body: unknown = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });
