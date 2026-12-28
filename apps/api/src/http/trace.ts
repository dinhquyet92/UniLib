import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';

const TRACEPARENT = /^[\da-f]{2}-([\da-f]{32})-[\da-f]{16}-[\da-f]{2}$/;
const ZERO = '0'.repeat(32);

const ids = new WeakMap<FastifyRequest, string>();

/** Chỉ nhận đúng 32 ký tự hex, không phải toàn số 0. Giá trị khác bị bỏ, không bao giờ được chép vào log hay lỗi. */
export function traceIdFrom(traceparent: string | string[] | undefined): string {
  const match = typeof traceparent === 'string' ? TRACEPARENT.exec(traceparent.trim().toLowerCase()) : null;
  return match?.[1] && match[1] !== ZERO ? match[1] : randomBytes(16).toString('hex');
}

/** Mã theo dõi của yêu cầu; chuỗi rỗng nếu hook chưa chạy (ví dụ yêu cầu bị Fastify từ chối từ sớm). */
export const traceIdOf = (request: FastifyRequest): string => ids.get(request) ?? '';

/** Hai đường duy nhất cho phép trang khác đọc bằng trình duyệt, không kèm thông tin đăng nhập. */
const OPEN_CORS = new Set(['/v1/openapi.json', '/.well-known/unilib']);

export interface SurfaceOptions {
  /** HSTS do Caddy đặt (docs/dac-ta/api-cong-khai.md, mục 3.8); chỉ tự đặt khi bật, để không trùng header. */
  readonly hsts: boolean;
}

/** Phải đăng ký trước hook nhận trường, để cả lỗi 404 của tên miền lạ cũng có traceId. */
export function registerSurfaceHooks(fastify: FastifyInstance, { hsts }: SurfaceOptions): void {
  fastify.addHook('onRequest', async (request, reply) => {
    const id = traceIdFrom(request.headers.traceparent);
    ids.set(request, id);
    reply.header('x-trace-id', id);
  });

  fastify.addHook('onSend', async (request, reply, payload) => {
    // API chỉ trả dữ liệu: không có trang nào để nhúng, không có đường dẫn nào đáng gửi làm Referer.
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    if (!reply.hasHeader('content-security-policy')) reply.header('content-security-policy', "frame-ancestors 'none'");
    if (hsts) reply.header('strict-transport-security', 'max-age=31536000');
    if (OPEN_CORS.has(request.url.split('?')[0] ?? '')) reply.header('access-control-allow-origin', '*');
    return payload;
  });
}
