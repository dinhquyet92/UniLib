import { lookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) blocked.addSubnet(network, prefix, 'ipv4');
// Các dải IPv6 chuyển tiếp có thể dẫn vòng về địa chỉ IPv4 nội bộ.
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [network, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  blocked.addSubnet(network, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !blocked.check(address, 'ipv4');
  if (isIP(address) === 6) return publicV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
  return false;
}

/** Phân giải tên miền cho một kết nối, báo lỗi nếu có địa chỉ nội bộ mà không được phép. */
export const guardedLookup = (allowPrivate: boolean): LookupFunction => (name, options, callback) =>
  lookup(name, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    if (!addresses[0] || (!allowPrivate && !addresses.every(({ address }) => isPublicAddress(address)))) {
      return callback(new Error('Tên miền trỏ tới địa chỉ nội bộ, bị chặn'), '', 0);
    }
    if (options.all) (callback as unknown as (e: null, a: typeof addresses) => void)(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });

export interface SafeGetOptions {
  /** Máy chủ nội bộ mà người vận hành đã khai rõ là được phép. */
  readonly allowPrivate: boolean;
  /** Chỉ cho máy phát triển và bài thử. */
  readonly allowHttp: boolean;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

/**
 * GET tới một địa chỉ do trường khai báo (docs/04): chỉ HTTPS, không theo chuyển hướng, chặn IP nội bộ.
 * Địa chỉ IP được kiểm ngay trong bước phân giải của chính kết nối đó, nên tên miền đổi IP giữa lúc kiểm và
 * lúc nối cũng không lọt.
 */
export function safeGet(url: URL, { allowPrivate, allowHttp, timeoutMs, maxBytes }: SafeGetOptions): Promise<Buffer> {
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    return Promise.reject(new Error('Địa chỉ phải dùng https'));
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !allowPrivate && !isPublicAddress(host)) return Promise.reject(new Error('Địa chỉ nội bộ bị chặn'));

  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        agent: false,
        signal: AbortSignal.timeout(timeoutMs), // cả lượt, không chỉ lúc im lặng
        headers: { accept: 'application/xml, text/xml', 'user-agent': 'UniLib' },
        lookup: guardedLookup(allowPrivate),
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy();
          return reject(new Error(`Máy chủ trả về mã ${response.statusCode}`));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) response.destroy(new Error('Câu trả lời quá lớn'));
          else chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => resolve(Buffer.concat(chunks)));
      },
    );
    request.on('error', (error) =>
      reject(error.name === 'AbortError' || error.name === 'TimeoutError' ? new Error('Máy chủ không trả lời kịp') : error),
    );
    request.end();
  });
}
