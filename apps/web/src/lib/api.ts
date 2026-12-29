import 'server-only';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { incomingForwardedFor, incomingUserAgent } from './client-chain';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    path: string,
  ) {
    super(`API trả về ${status} cho ${path}`);
  }
}

const base = new URL(process.env.API_URL ?? 'http://127.0.0.1:3001');

/**
 * Gọi API thay mặt một tên miền. API suy ra trường từ header Host, mà `fetch` không cho
 * đặt header đó, nên dùng thẳng http của Node. Cũng nhờ vậy câu trả lời không bao giờ
 * vào cache của Next.js, nơi hai trường gọi cùng một địa chỉ có thể nhận nhầm của nhau.
 */
export async function callApi<T>(host: string, path: string, options: { token?: string; body?: object; forwardedFor?: string } = {}): Promise<T> {
  const forwardedFor = options.forwardedFor ?? (await incomingForwardedFor());
  const userAgent = await incomingUserAgent();
  const body = options.body && JSON.stringify(options.body);
  const send = base.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise<T>((resolve, reject) => {
    const request = send(
      new URL(path, base),
      {
        method: body ? 'POST' : 'GET',
        timeout: 10_000,
        headers: {
          host,
          accept: 'application/json',
          ...(options.token && { authorization: `Bearer ${options.token}` }),
          ...(forwardedFor && { 'x-forwarded-for': forwardedFor }),
          ...(userAgent && { 'user-agent': userAgent }),
          ...(body && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const status = response.statusCode ?? 0;
          if (status < 200 || status > 299) return reject(new ApiError(status, path));
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on('timeout', () => request.destroy(new Error(`API không trả lời: ${path}`)));
    request.on('error', reject);
    request.end(body);
  });
}
