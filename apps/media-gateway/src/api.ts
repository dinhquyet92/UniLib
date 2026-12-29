import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export type Grant =
  | {
      readonly ok: true;
      readonly slug: string;
      readonly key: string;
      readonly size: number;
      readonly mediaType: string;
      readonly pages: number | null;
      readonly fileName: string;
      readonly delayMs: number;
    }
  | { readonly ok: false; readonly status: number; readonly reason: string; readonly retryAfter?: number };

/** Một trang của tài liệu được bảo vệ: khoá đã bọc (gateway có KEK để mở) và chữ cần đóng vào ảnh. */
export interface PageGrant {
  readonly ok: true;
  readonly protected: true;
  readonly slug: string;
  readonly tenantId: string;
  /** null: khách đọc tài liệu mở; tài liệu được bảo vệ luôn có người đọc, nhưng kiểu này chung cho mọi trang. */
  readonly personId: string | null;
  readonly fileId: string;
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly kekVersion: number;
  readonly nonce: string;
  readonly wrapped: string;
  readonly watermark: string;
  readonly delayMs: number;
}

/** Mở khoá đệm: API đã kiểm quyền đọc, thiết bị đã đăng ký và chữ ký trên thử thách. */
export type CacheGrant =
  | {
      readonly ok: true;
      readonly cache: true;
      readonly tenantId: string;
      readonly personId: string;
      readonly fileId: string;
      readonly deviceId: string;
      readonly nextSeq: number;
      readonly maxMb: number;
    }
  | { readonly ok: false; readonly status: number; readonly reason: string; readonly retryAfter?: number };

export interface GrantRequest {
  readonly ticket: string;
  readonly device: string;
  readonly purpose: 'open' | 'content' | 'download' | 'page' | 'cache_unlock';
  readonly bytes: number;
  /** Số trang (từ 1), chỉ khi purpose là 'page'. */
  readonly page?: number;
  /** Chỉ khi purpose là 'cache_unlock'. */
  readonly unlock?: { readonly deviceId: string; readonly nonce: string; readonly seq: number; readonly sig: string };
}

/** Bạn đọc đứng sau yêu cầu này. API chỉ dùng để đếm lượt dùng và ghi nhật ký, không để xét quyền; chỉ tin khi gateway nằm trong TRUSTED_PROXIES. */
export interface Visitor {
  readonly forwardedFor: string;
  readonly userAgent: string | undefined;
}

const ORIGINS_MS = 60_000;

/** Hỏi lõi nghiệp vụ. Gateway không tự quyết định quyền và không chạm CSDL. */
export class Api {
  private readonly origins = new Map<string, { expiresAt: number; hosts: Promise<string[] | null> }>();
  private readonly base: URL;

  constructor(url: string, private readonly key: string) {
    this.base = new URL(url);
  }

  async grant(host: string, request: GrantRequest, visitor?: Visitor): Promise<Grant | PageGrant | CacheGrant> {
    const reply = await this.call(host, '/v1/media/grant', request, visitor);
    if (reply.status !== 200) throw new Error(`API trả về ${reply.status} khi hỏi quyền`);
    return reply.body as Grant | PageGrant | CacheGrant;
  }

  /** Tệp mở, không cần vé. partial: chỉ hỏi thăm hoặc xin tiếp một dải, không tính là một lượt tải. */
  async publicFile(host: string, objectId: string, partial = false, visitor?: Visitor): Promise<Grant> {
    const reply = await this.call(host, '/v1/media/public', { objectId, partial }, visitor);
    if (reply.status !== 200) throw new Error(`API trả về ${reply.status} khi hỏi tệp mở`);
    return reply.body as Grant;
  }

  /** Bản sao đã được thủ thư duyệt (copy.ts): vé dùng một lần, kèm mã trong cookie của trình duyệt. */
  async copyGrant(host: string, request: { readonly ticket: string; readonly device: string }): Promise<Grant> {
    const reply = await this.call(host, '/v1/media/copy-grant', request);
    if (reply.status !== 200) throw new Error(`API trả về ${reply.status} khi hỏi bản sao`);
    return reply.body as Grant;
  }

  /** Tên miền của các cổng được gọi sang đây. null: tên miền này không thuộc trường nào. */
  webHosts(host: string): Promise<string[] | null> {
    const cached = this.origins.get(host);
    if (cached && cached.expiresAt > Date.now()) return cached.hosts;
    const hosts = this.call(host, '/v1/media/origins').then(({ status, body }) => {
      if (status === 404) return null;
      if (status !== 200) throw new Error(`API trả về ${status} khi hỏi tên miền`);
      return (body as { origins: string[] }).origins;
    });
    if (this.origins.size > 1_000) this.origins.clear(); // Host do bên ngoài gửi, phải có trần
    this.origins.set(host, { expiresAt: Date.now() + ORIGINS_MS, hosts });
    hosts.catch(() => this.origins.delete(host));
    return hosts;
  }

  private call(host: string, path: string, body?: object, visitor?: Visitor): Promise<{ status: number; body: unknown }> {
    const payload = body && JSON.stringify(body);
    const send = this.base.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const request = send(new URL(path, this.base), {
        method: payload ? 'POST' : 'GET',
        timeout: 10_000,
        headers: {
          host, authorization: `Bearer ${this.key}`,
          ...(visitor && { 'x-forwarded-for': visitor.forwardedFor }),
          ...(visitor?.userAgent && { 'user-agent': visitor.userAgent }),
          ...(payload && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
        },
      }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          try {
            resolve({ status: response.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
          } catch (error) {
            reject(error);
          }
        });
      });
      request.on('timeout', () => request.destroy(new Error(`API không trả lời: ${path}`)));
      request.on('error', reject);
      request.end(payload);
    });
  }
}
