import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyInstance } from 'fastify';
import type { ClientIp } from './client-ip.js';

interface RequestInfo {
  /** IP thật của người gọi (sau khi bỏ proxy tin cậy); null nếu không xác định. */
  readonly ip: string | null;
  readonly agent: string | null;
}

const storage = new AsyncLocalStorage<RequestInfo>();

/**
 * IP của yêu cầu đang xử lý, để nơi ghi nhật ký (audit) không phải truyền từ controller xuống.
 * Việc nền, lệnh vận hành: không có yêu cầu nên trả null và cột `audit_log.ip` để trống.
 */
export const requestIp = (): string | null => storage.getStore()?.ip ?? null;

/** User-agent của bạn đọc (hai cổng Next và media-gateway chuyển nguyên văn), để nhận ra robot khi đếm lượt dùng. Không lưu vào CSDL. */
export const requestAgent = (): string | null => storage.getStore()?.agent ?? null;

/** Vào ngữ cảnh ở preHandler như tenant-hooks: AsyncLocalStorage đặt từ onRequest có thể mất khi Fastify đọc thân yêu cầu. */
export function registerRequestContext(fastify: FastifyInstance, clientIp: ClientIp): void {
  fastify.addHook('preHandler', (request, _reply, done) => {
    storage.run({
      ip: clientIp.of(request.raw.socket.remoteAddress, request.headers['x-forwarded-for']), agent: request.headers['user-agent'] ?? null,
    }, done);
  });
}
