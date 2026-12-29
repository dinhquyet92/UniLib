import 'server-only';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { incomingForwardedFor } from './client-chain';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    path: string,
  ) {
    super(`API trả về ${status} cho ${path}`);
  }
}

export interface ApiReply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: Buffer;
}
interface Options {
  readonly method?: string;
  readonly token?: string;
  readonly body?: Buffer;
  readonly contentType?: string;
  /** Phiên bản mong đợi của tài nguyên (If-Match) cho màn hình sửa có kiểm tra sửa đồng thời. */
  readonly ifMatch?: string;
  /** Mặc định lấy từ yêu cầu đang xử lý; proxy.ts của Next.js không có phạm vi đó nên phải truyền vào. */
  readonly forwardedFor?: string;
}

const base = new URL(process.env.API_URL ?? 'http://127.0.0.1:3001');

/**
 * Gọi API thay mặt một tên miền. Dùng thẳng http của Node vì `fetch` không cho đặt header Host, thứ mà API
 * dựa vào để biết trường, và vì câu trả lời không bao giờ được vào cache chung của Next.js.
 */
export async function forward(host: string, path: string, options: Options = {}): Promise<ApiReply> {
  const forwardedFor = options.forwardedFor ?? (await incomingForwardedFor());
  const { method = 'GET', token, body, contentType = 'application/json' } = options;
  const send = base.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const request = send(
      new URL(path, base),
      {
        method,
        timeout: 90_000, // nhập một tệp MARC lớn mất hàng chục giây
        headers: {
          host,
          ...(forwardedFor && { 'x-forwarded-for': forwardedFor }),
          ...(token && { authorization: `Bearer ${token}` }),
          ...(options.ifMatch && { 'if-match': options.ifMatch }),
          ...(body && { 'content-type': contentType, 'content-length': body.length }),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    request.on('timeout', () => request.destroy(new Error(`API không trả lời: ${path}`)));
    request.on('error', reject);
    request.end(body);
  });
}

export async function callApi<T>(host: string, path: string, options: { token?: string; body?: object; forwardedFor?: string } = {}): Promise<T> {
  const reply = await forward(host, path, {
    token: options.token,
    forwardedFor: options.forwardedFor,
    ...(options.body && { method: 'POST', body: Buffer.from(JSON.stringify(options.body)) }),
  });
  if (reply.status < 200 || reply.status > 299) throw new ApiError(reply.status, path);
  return JSON.parse(reply.body.toString('utf8')) as T;
}
