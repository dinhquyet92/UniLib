import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { guardedLookup, isPublicAddress } from './safe-get.js';

export interface SafePostOptions {
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** Máy chủ nội bộ mà người vận hành đã khai rõ là được phép. */
  readonly allowPrivate: boolean;
  /** Chỉ cho máy phát triển và bài thử. */
  readonly allowHttp: boolean;
  readonly timeoutMs: number;
}

/**
 * POST tới một địa chỉ do trường khai, cùng cách bảo vệ với safeGet: chỉ HTTPS, không theo chuyển hướng, chặn IP nội bộ.
 * Chỉ trả về mã trạng thái, không đọc nội dung trả lời: để lộ nội dung đó là cho người khai địa chỉ đọc được mạng bên trong.
 */
export function safePost(url: URL, { headers, body, allowPrivate, allowHttp, timeoutMs }: SafePostOptions): Promise<number> {
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) return Promise.reject(new Error('Địa chỉ phải dùng https'));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !allowPrivate && !isPublicAddress(host)) return Promise.reject(new Error('Địa chỉ nội bộ bị chặn'));
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'POST',
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
        headers: { ...headers, 'user-agent': 'UniLib', 'content-length': Buffer.byteLength(body) },
        lookup: guardedLookup(allowPrivate),
      },
      (response) => {
        response.on('error', () => {}); // đã có mã trạng thái, phần còn lại không cần
        response.destroy();
        resolve(response.statusCode ?? 0);
      },
    );
    request.on('error', (error) =>
      reject(error.name === 'AbortError' || error.name === 'TimeoutError' ? new Error('Máy chủ không trả lời kịp') : error),
    );
    request.end(body);
  });
}
