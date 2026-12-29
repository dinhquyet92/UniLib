import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Api, Grant } from './api.js';

type Refused = Extract<Grant, { ok: false }>;
type Granted = Extract<Grant, { ok: true }>;

/** Phần dùng chung của app.ts mà đường này cần. */
export interface CopyParts {
  readonly api: Api;
  readonly cookieName: string;
  readonly secure: boolean;
  readonly seconds: number;
  readonly deviceOf: (request: FastifyRequest, name: string) => string | null;
  readonly refuse: (reply: FastifyReply, grant: Refused) => FastifyReply;
  readonly send: (reply: FastifyReply, grant: Granted, range: null, disposition: string) => Promise<FastifyReply>;
  readonly attachment: (name: string) => string;
}

const SECRET = /^[\w-]{43}$/;

/**
 * Tải bản sao đã được thủ thư duyệt (docs/dac-ta/repo-chuan-yeu-cau-ban-sao.md). Hai bước để vé chép cho người khác là vô dụng:
 *   1. prepare: đặt cookie của trình duyệt này, trả băm của nó. Cổng bạn đọc gửi băm kèm lúc xin vé, API gắn vé với băm đó.
 *   2. download: biểu mẫu gửi vé; API so cookie với băm đã gắn, kiểm lại quyền, trừ lượt, rồi mới cho phát tệp.
 * Tiêu đề an toàn, kể cả x-robots-tag: noindex, do hook chung của app.ts đặt.
 */
export function registerCopy(app: FastifyInstance, parts: CopyParts): void {
  const { api, cookieName, deviceOf } = parts;

  app.post('/v1/copy/prepare', async (request, reply) => {
    const device = deviceOf(request, cookieName) ?? randomBytes(32).toString('base64url');
    void reply.header('set-cookie', [
      `${cookieName}=${device}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${parts.seconds}`, ...(parts.secure ? ['Secure'] : []),
    ].join('; '));
    return { device: createHash('sha256').update(device).digest('hex') };
  });

  /** Gửi bằng biểu mẫu để vé nằm trong thân yêu cầu, không vào địa chỉ hay nhật ký. */
  app.post('/v1/copy/download', async (request, reply) => {
    const { ticket } = (request.body ?? {}) as { ticket?: unknown };
    if (typeof ticket !== 'string' || !SECRET.test(ticket)) return parts.refuse(reply, { ok: false, status: 401, reason: 'ticket_unknown' });
    const device = deviceOf(request, cookieName);
    if (!device) return parts.refuse(reply, { ok: false, status: 403, reason: 'ticket_other_device' });
    const grant = await api.copyGrant(request.headers.host ?? '', { ticket, device });
    if (!grant.ok) return parts.refuse(reply, grant);
    return parts.send(reply, grant, null, parts.attachment(grant.fileName));
  });
}
