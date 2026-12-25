import { randomUUID, sign } from 'node:crypto';
import { request as httpRequest, type OutgoingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { Config, Station } from './config.js';

const TIMEOUT_MS = 10_000;
const MAX_BODY = 64 * 1024;

/** API từ chối có mã và lời nhắn cho bạn đọc. */
export class Refused extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
/** Không tới được máy chủ (mất mạng, 5xx, không xin được token). Gọi lại với cùng khoá thì an toàn. */
export class Unreachable extends Error {}
/** Máy chủ trả lời nhưng không dùng được. */
export class Failed extends Error {}

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

function exchange(url: URL, method: string, headers: OutgoingHttpHeaders, body?: string, host?: string): Promise<Answer> {
  return new Promise((done, reject) => {
    const secure = url.protocol === 'https:';
    // Đổi Host thì chứng chỉ cũng phải kiểm theo tên đó.
    const name = host ? new URL(`http://${host}`).hostname : '';
    const lost = (error: NodeJS.ErrnoException) => reject(new Unreachable(error.code ?? error.name));
    const req = (secure ? httpsRequest : httpRequest)(url, {
      method,
      headers: { ...headers, ...(host && { host }), ...(body !== undefined && { 'content-length': Buffer.byteLength(body) }) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(secure && name && !isIP(name) && { servername: name }),
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY) req.destroy(new Error('trả lời quá lớn'));
        else chunks.push(chunk);
      });
      res.on('error', lost);
      res.on('end', () => {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          // Trang lỗi của proxy: chỉ cần mã trạng thái.
        }
        done({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    req.on('error', lost);
    req.end(body);
  });
}

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Một trạm một đối tượng: giữ token của máy đó. */
export class ApiClient {
  private cached: { token: Promise<string>; until: number } | undefined;

  constructor(private readonly config: Config, private readonly station: Station) {}

  /** Mất mạng hoặc 5xx thì gọi lại đúng một lần, cùng thân (cùng khoá idempotency). */
  async call<T>(method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
    try {
      return await this.once<T>(method, path, body);
    } catch (error) {
      if (!(error instanceof Unreachable)) throw error;
      return this.once<T>(method, path, body);
    }
  }

  private async once<T>(method: string, path: string, body?: object): Promise<T> {
    const { url, host } = this.config.api;
    const target = new URL(url.pathname.replace(/\/+$/, '') + path, url);
    const json = body && JSON.stringify(body);
    const send = async () => {
      const token = this.token();
      const headers = { authorization: `Bearer ${await token}`, accept: 'application/json', ...(json && { 'content-type': 'application/json' }) };
      return { token, answer: await exchange(target, method, headers, json, host) };
    };
    let { token, answer } = await send();
    if (answer.status === 401) {
      if (this.cached?.token === token) this.cached = undefined;
      ({ answer } = await send());
    }
    const { status, body: result } = answer;
    if (status >= 500) throw new Unreachable(`HTTP ${status}`);
    const fields = typeof result === 'object' && result !== null ? (result as Record<string, unknown>) : null;
    if (status >= 200 && status < 300 && fields) return fields as T;
    if (status >= 400 && typeof fields?.code === 'string' && typeof fields.message === 'string') throw new Refused(fields.code, fields.message);
    throw new Failed(`HTTP ${status}`);
  }

  private token(): Promise<string> {
    if (this.cached && Date.now() < this.cached.until) return this.cached.token;
    const entry = { token: Promise.resolve(''), until: Infinity };
    entry.token = this.fetchToken().then(
      ({ token, seconds }) => {
        entry.until = Date.now() + Math.max(seconds - 30, seconds / 2) * 1000;
        return token;
      },
      (error: unknown) => {
        if (this.cached === entry) this.cached = undefined;
        throw error;
      });
    this.cached = entry;
    return entry.token;
  }

  private async fetchToken(): Promise<{ token: string; seconds: number }> {
    const { url } = this.config.token;
    const { clientId, auth } = this.station;
    const form = new URLSearchParams({ grant_type: 'client_credentials', scope: 'sip:session' });
    const headers: OutgoingHttpHeaders = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    if (auth.method === 'client_secret_basic') {
      headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(auth.secret)}`).toString('base64')}`;
    } else {
      form.set('client_id', clientId);
      form.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
      form.set('client_assertion', this.assertion(auth));
    }
    const { status, body } = await exchange(url, 'POST', headers, form.toString());
    const result = body as { access_token?: unknown; expires_in?: unknown } | null;
    if (status !== 200 || typeof result?.access_token !== 'string') throw new Unreachable(`xin token: HTTP ${status}`);
    return { token: result.access_token, seconds: Number(result.expires_in) || 60 };
  }

  private assertion(auth: Extract<Station['auth'], { method: 'private_key_jwt' }>): string {
    const now = Math.floor(Date.now() / 1000);
    const { clientId } = this.station;
    const head = base64url({ alg: auth.alg, typ: 'JWT', kid: auth.kid });
    const claims = base64url({ iss: clientId, sub: clientId, aud: this.config.token.url.href, jti: randomUUID(), iat: now, exp: now + 60 });
    const signature = sign('sha256', Buffer.from(`${head}.${claims}`), { key: auth.key, ...(auth.alg === 'ES256' && { dsaEncoding: 'ieee-p1363' as const }) });
    return `${head}.${claims}.${signature.toString('base64url')}`;
  }
}
