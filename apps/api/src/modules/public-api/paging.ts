import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { HttpException } from '@nestjs/common';

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;

const invalid = (message: string) => new HttpException({ code: 'cursor_invalid', message }, 400);

/** ?limit= từ 1 đến 100, mặc định 50. */
export function limitOf(raw: unknown): number {
  if (raw === undefined || raw === '') return DEFAULT_LIMIT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) throw new HttpException({ code: 'invalid', message: `limit phải từ 1 đến ${MAX_LIMIT}` }, 400);
  return n;
}

/** Mã băm của bộ lọc: đổi bộ lọc giữa hai trang thì cursor cũ bị từ chối. */
export const filterHash = (filter: unknown): string => createHash('sha256').update(JSON.stringify(filter)).digest('base64url').slice(0, 12);

/**
 * Cursor là chuỗi mờ chứa khoá sắp xếp của dòng cuối, mã băm bộ lọc và HMAC gắn với trường, để không dùng chéo trường
 * và không sửa tay được (docs/dac-ta/api-cong-khai.md, mục 3.5).
 */
export class Cursors {
  constructor(private readonly secret: string) {}

  private sign(tenantId: string, body: string): string {
    return createHmac('sha256', this.secret).update(`${tenantId}\0${body}`).digest('base64url').slice(0, 22);
  }

  encode<K>(tenantId: string, filter: string, key: K): string {
    const body = Buffer.from(JSON.stringify([filter, key])).toString('base64url');
    return `${body}.${this.sign(tenantId, body)}`;
  }

  /** undefined: không có cursor, bắt đầu từ đầu. */
  decode<K>(tenantId: string, filter: string, raw: unknown): K | undefined {
    if (raw === undefined || raw === '') return undefined;
    const [body, mac, extra] = String(raw).split('.');
    if (!body || !mac || extra !== undefined) throw invalid('cursor không hợp lệ');
    const expected = Buffer.from(this.sign(tenantId, body));
    const given = Buffer.from(mac);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalid('cursor không hợp lệ');
    let parsed: [string, K];
    try {
      parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as [string, K];
    } catch {
      throw invalid('cursor không hợp lệ');
    }
    if (parsed[0] !== filter) throw invalid('cursor không dùng được khi đổi bộ lọc');
    return parsed[1];
  }
}

/** ETag mạnh từ nội dung; `If-None-Match` khớp thì trả 304 (RFC 9110, mục 8.8.3 và 13.1.2). */
export const etagOf = (body: unknown): string => `"${createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 27)}"`;

export function matches(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(',').some((tag) => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === etag);
}
