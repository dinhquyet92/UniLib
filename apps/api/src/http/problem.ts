import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { STATUS_CODES } from 'node:http';
import { traceIdOf } from './trace.js';

export const PROBLEM_TYPE = 'application/problem+json';

/** Khoá RFC 9457 do bộ lọc đặt; khoá cũ trùng tên thì giá trị cũ thắng. */
const STANDARD = ['type', 'title', 'status', 'detail', 'instance', 'traceId'] as const;

type Legacy = Record<string, unknown>;

type DeniedHandler = (request: FastifyRequest, reason: string) => void;
let onDenied: DeniedHandler | null = null;
/** Module nhật ký (modules/audit) đăng ký để ghi 403 của người hay máy đã xác thực; bộ lọc này không biết CSDL. */
export const setDeniedHandler = (handler: DeniedHandler | null): void => { onDenied = handler; };

/**
 * Lỗi theo RFC 9457 cộng nguyên các khoá cũ (`code`, `message`, `fields`, `statusCode`, `error`, ...).
 * Chỉ thêm, không bớt: màn hình quản trị, SIP2 và LMS đang đọc các khoá cũ (docs/dac-ta/api-cong-khai.md, mục 3.2).
 */
export function problemBody(status: number, legacy: Legacy, traceId: string): Legacy {
  const code = typeof legacy.code === 'string' && /^[a-z][a-z0-9_]*$/.test(legacy.code) ? legacy.code : null;
  const message = legacy.message;
  const detail = Array.isArray(message) ? message.join('; ') : typeof message === 'string' ? message : undefined;
  return {
    type: code ? `urn:unilib:error:${code}` : 'about:blank',
    title: STATUS_CODES[status] ?? 'Error',
    status,
    ...(detail !== undefined && { detail }),
    ...(traceId && { traceId }),
    ...legacy,
  };
}

/** Khoá cũ đè lên khoá chuẩn; bài thử dùng hàm này để chỉ ra chỗ trùng. */
export const collisions = (legacy: Legacy): string[] => STANDARD.filter((key) => key in legacy);

function legacyOf(exception: unknown): { status: number; legacy: Legacy; unexpected: boolean } {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    const legacy: Legacy = typeof response === 'string' ? { statusCode: status, message: response } : { ...(response as Legacy) };
    return { status, legacy, unexpected: false };
  }
  // Lỗi do Fastify tự ném (thân quá lớn, JSON hỏng, ...): có sẵn statusCode 4xx.
  const status = (exception as { statusCode?: unknown } | null)?.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    const { code, message } = exception as { code?: unknown; message?: unknown };
    return {
      status,
      legacy: { statusCode: status, ...(typeof code === 'string' && { code }), error: STATUS_CODES[status], message: String(message ?? '') },
      unexpected: false,
    };
  }
  return { status: 500, legacy: { statusCode: 500, message: 'Internal Server Error' }, unexpected: true };
}

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('API');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const { status, legacy, unexpected } = legacyOf(exception);
    const traceId = traceIdOf(request);
    if (unexpected) this.logger.error(`${request.method} ${request.url.split('?')[0]} traceId=${traceId}`, exception instanceof Error ? exception.stack : String(exception));
    // Header do nơi ném lỗi đã đặt (Retry-After, ...) vẫn còn nguyên: chỉ đổi mã, kiểu và thân.
    reply.status(status).type(PROBLEM_TYPE);
    if (status === 403) onDenied?.(request, typeof legacy.code === 'string' ? legacy.code : 'forbidden');
    if (status === 429) reply.header('cache-control', 'no-store'); // RFC 6585: không được cache
    void reply.send(problemBody(status, legacy, traceId));
  }
}
