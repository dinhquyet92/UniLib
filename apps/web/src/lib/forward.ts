import 'server-only';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { incomingForwardedFor } from './client-chain';

export interface Reply {
  readonly status: number;
  readonly contentType: string | undefined;
  readonly body: Buffer;
}

const base = new URL(process.env.API_URL ?? 'http://127.0.0.1:3001');

/** Chuyển nguyên một yêu cầu tới API, kể cả thân nhị phân và mã trạng thái lỗi. callApi chỉ dành cho JSON đọc được. */
export async function forward(host: string, path: string, options: { method: string; token?: string; body?: Buffer; contentType?: string; headers?: Readonly<Record<string, string>> }): Promise<Reply> {
  const forwardedFor = await incomingForwardedFor();
  const send = base.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const request = send(
      new URL(path, base),
      {
        method: options.method,
        timeout: 90_000,
        headers: {
          host,
          accept: 'application/json',
          ...(forwardedFor && { 'x-forwarded-for': forwardedFor }),
          ...options.headers,
          ...(options.token && { authorization: `Bearer ${options.token}` }),
          ...(options.body && { 'content-type': options.contentType ?? 'application/json', 'content-length': options.body.length }),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const type = response.headers['content-type'];
          resolve({ status: response.statusCode ?? 0, contentType: typeof type === 'string' ? type : undefined, body: Buffer.concat(chunks) });
        });
      },
    );
    request.on('timeout', () => request.destroy(new Error(`API không trả lời: ${path}`)));
    request.on('error', reject);
    request.end(options.body);
  });
}
