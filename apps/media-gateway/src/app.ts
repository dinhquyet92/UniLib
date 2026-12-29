import { createHash, randomBytes } from 'node:crypto';
import { CacheKeyRing, encryptCacheBlock, type KeyRing, ObjectMissingError, ObjectStorage } from '@unilib/storage';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { Api, type CacheGrant, type Grant, type GrantRequest, type PageGrant, type Visitor } from './api.js';
import { registerCopy } from './copy.js';
import { Keys, openPage } from './pages.js';
import { parseRange } from './range.js';

export interface GatewayOptions {
  readonly apiUrl: string;
  readonly apiKey: string;
  readonly s3Endpoint: string;
  readonly secretsDir: string;
  /** KEK mở khoá trang. Không đưa: nạp từ secretsDir (content-kek-<phiên bản>.key) ở lần cần đầu tiên. */
  readonly keyRing?: KeyRing;
  /** Khoá chính đệm đọc offline. Không đưa: nạp từ secretsDir (content-cache-<phiên bản>.key); không có thì tính năng báo 503. */
  readonly cacheRing?: CacheKeyRing;
  /** Chỉ cho máy phát triển và bài thử: chạy qua http, cookie không có Secure. */
  readonly allowHttp: boolean;
}

/** Trình đọc xin từng dải nhỏ. Lấy một lần cả tệp phải đi đường tải về, có kiểm quyền riêng. */
const MAX_CHUNK = 4 * 1024 * 1024;
const DEVICE_SECONDS = 12 * 3600;
/** Khối trang mã hoá khoảng 100 KB; chừng này là trần để kho trả bậy không ăn hết bộ nhớ. */
const MAX_BLOCK = 8 * 1024 * 1024;
const MAX_PAGE = 5_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Ai gọi cũng được: không cần đến từ cổng của trường. */
    readonly open?: boolean;
  }
}

/**
 * Phát nội dung số từ tên miền riêng của từng trường (docs/01 mục 1.8). Trình duyệt chỉ
 * biết địa chỉ này, không bao giờ thấy địa chỉ hay khoá tệp của SeaweedFS.
 */
export function createGateway(options: GatewayOptions): FastifyInstance {
  const app = Fastify({ logger: false, trustProxy: false, bodyLimit: 4_096 });
  const api = new Api(options.apiUrl, options.apiKey);
  const storage = new ObjectStorage(options.s3Endpoint, options.secretsDir, 'media');
  const keys = new Keys(options.secretsDir, options.keyRing);
  let cacheRing: Promise<CacheKeyRing> | null = options.cacheRing ? Promise.resolve(options.cacheRing) : null;
  const caches = () => (cacheRing ??= CacheKeyRing.load(options.secretsDir).catch((error: unknown) => {
    cacheRing = null;
    throw error;
  }));
  const cookieName = `${options.allowHttp ? '' : '__Host-'}unilib_media`;

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );
  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    const status = error.statusCode && error.statusCode < 500 ? error.statusCode : 502;
    if (status === 502) console.error('Phát tệp lỗi:', error.message);
    void reply.code(status).send({ reason: status === 502 ? 'unavailable' : 'bad_request' });
  });

  app.addHook('onRequest', async (request, reply) => {
    if (request.url === '/healthz') return;
    // Tệp độc nếu lọt qua cũng không chạy được gì trong ngữ cảnh này.
    void reply.headers({
      'cache-control': 'private, no-store',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'cross-origin-resource-policy': 'same-site',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex',
      vary: 'Origin',
    });
    const hosts = await api.webHosts(request.headers.host ?? '');
    if (!hosts) return reply.code(404).send({ reason: 'not_found' });
    if (request.routeOptions.config.open) return;
    const { origin } = request.headers;
    if (!origin || !allowed(origin, hosts, options.allowHttp)) return reply.code(403).send({ reason: 'origin' });
    void reply.headers({
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-expose-headers': 'Content-Range, Retry-After, X-Page-Width, X-Page-Height',
    });
  });

  app.get('/healthz', async () => ({ status: 'ok' }));

  app.options('/v1/*', async (_request, reply) =>
    reply.code(204).headers({
      'access-control-allow-methods': 'GET, POST',
      'access-control-allow-headers': 'authorization, range, content-type',
      'access-control-max-age': '600',
    }).send(),
  );

  /** Lần dùng đầu tiên gắn vé với trình duyệt này; từ đó vé chép sang máy khác là vô dụng. */
  app.post('/v1/open', async (request, reply) => {
    const device = deviceOf(request, cookieName) ?? randomBytes(32).toString('base64url');
    const grant = plain(await ask(request, { ticket: bearer(request), device, purpose: 'open', bytes: 0 }));
    if (!grant.ok) return refuse(reply, grant);
    void reply.header('set-cookie', [
      `${cookieName}=${device}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${DEVICE_SECONDS}`,
      ...(options.allowHttp ? [] : ['Secure']),
    ].join('; '));
    return { size: grant.size, pages: grant.pages };
  });

  app.get('/v1/content', async (request, reply) => {
    // Chưa biết cỡ tệp nên tính số byte xin theo header; dải mở "bytes=0-" coi như xin tối đa.
    const asked = parseRange(request.headers.range, Number.MAX_SAFE_INTEGER);
    if (!asked || asked === 'invalid') return reply.code(416).send({ reason: 'range_required' });
    const bytes = asked[1] - asked[0] + 1;
    const suffixOrOpen = asked[1] === Number.MAX_SAFE_INTEGER - 1;
    if (!suffixOrOpen && bytes > MAX_CHUNK) return reply.code(416).send({ reason: 'range_too_large' });

    const grant = plain(await ask(request, {
      ticket: bearer(request), device: deviceOf(request, cookieName) ?? '-'.repeat(43), purpose: 'content', bytes: Math.min(bytes, MAX_CHUNK),
    }));
    if (!grant.ok) return refuse(reply, grant);
    const range = parseRange(request.headers.range, grant.size);
    if (!range || range === 'invalid') {
      return reply.code(416).header('content-range', `bytes */${grant.size}`).send({ reason: 'range' });
    }
    const end = Math.min(range[1], range[0] + MAX_CHUNK - 1); // được phép trả ngắn hơn dải đã xin
    if (grant.delayMs) await new Promise((resolve) => setTimeout(resolve, grant.delayMs));
    void reply.code(206).header('content-range', `bytes ${range[0]}-${end}/${grant.size}`);
    return send(reply, grant, [range[0], end], 'inline');
  });

  /**
   * Một trang của tài liệu được bảo vệ: giải mã ở đây, đóng dấu theo bạn đọc rồi mới phát. Không có PDF nào đi qua
   * đường này; ảnh không được ghi ra đĩa và không được cache.
   */
  app.get<{ Params: { n: string } }>('/v1/page/:n', async (request, reply) => {
    const page = /^\d{1,4}$/.test(request.params.n) ? Number(request.params.n) : 0;
    if (page < 1 || page > MAX_PAGE) return reply.code(400).send({ reason: 'bad_page' });
    // Đọc offline: ảnh đã đóng dấu được mã hoá lại bằng khoá đệm của thiết bị này; khoá chỉ cấp khi mở khoá (/v1/cache/unlock).
    // Kiểm dạng trước khi hỏi API, để yêu cầu hỏng không bị tính vào nhịp đọc.
    const { cache, device } = request.query as { cache?: string; device?: string };
    const forCache = cache === '1';
    if (forCache && (!device || !UUID.test(device))) return reply.code(400).send({ reason: 'bad_device' });
    const grant = await ask(request, {
      ticket: bearer(request), device: deviceOf(request, cookieName) ?? '-'.repeat(43), purpose: 'page', bytes: 0, page,
    });
    if (!grant.ok) return refuse(reply, grant);
    if (!('protected' in grant)) throw new Error('API trả về tệp thường cho một trang');
    if (forCache && !grant.personId) return reply.code(400).send({ reason: 'bad_device' });
    if (grant.delayMs) await new Promise((resolve) => setTimeout(resolve, grant.delayMs));
    try {
      const ring = forCache ? await caches().catch(() => null) : null;
      if (forCache && !ring) return reply.code(503).send({ reason: 'no_cache_key' });
      const block = await readBlock(grant, request);
      const { image, width, height } = await openPage(keys, grant, page, block);
      if (ring && device && grant.personId) {
        const key = ring.derive(grant.tenantId, grant.personId, device.toLowerCase(), grant.fileId);
        const sealed = encryptCacheBlock(key, grant.fileId, page, device.toLowerCase(), image);
        key.fill(0);
        return reply.type('application/octet-stream').headers({ 'x-page-width': width, 'x-page-height': height }).send(sealed);
      }
      return reply.type('image/webp').headers({ 'x-page-width': width, 'x-page-height': height }).send(image);
    } catch (error) {
      if (error instanceof ObjectMissingError) {
        console.error('Kho thiếu khối trang:', grant.slug, page);
      } else {
        // Chỉ ghi loại lỗi và vị trí, không ghi nội dung hay thông điệp của thư viện.
        console.error('Không mở được khối trang:', grant.slug, grant.fileId, page, error instanceof Error ? error.name : 'lỗi lạ');
      }
      return reply.code(502).send({ reason: 'unavailable' });
    }
  });

  /** Thử thách mở khoá đệm, không lưu trạng thái, sống 60 giây. Chưa có khoá chính đệm thì 503. */
  app.post('/v1/cache/challenge', async (request, reply) => {
    if (!/^[\w-]{43}$/.test(bearer(request))) return reply.code(401).send({ reason: 'ticket_unknown' });
    const ring = await caches().catch(() => null);
    if (!ring) return reply.code(503).send({ reason: 'no_cache_key' });
    return { nonce: ring.challenge() };
  });

  /**
   * Mở khoá đệm cho một thiết bị đã đăng ký: API kiểm vé, quyền đọc, thiết bị và chữ ký; ở đây chỉ kiểm thử thách
   * rồi tính khoá. Khoá không được lưu ở đâu cả, trình duyệt giữ trong RAM.
   */
  app.post('/v1/cache/unlock', async (request, reply) => {
    const { deviceId, nonce, seq, sig } = (request.body ?? {}) as Record<string, unknown>;
    if (typeof deviceId !== 'string' || !UUID.test(deviceId) || typeof nonce !== 'string' || typeof sig !== 'string'
      || typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) return reply.code(400).send({ reason: 'bad_request' });
    const ring = await caches().catch(() => null);
    if (!ring) return reply.code(503).send({ reason: 'no_cache_key' });
    if (!ring.checkChallenge(nonce)) return reply.code(400).send({ reason: 'bad_nonce' });
    const grant = await ask(request, {
      ticket: bearer(request), device: deviceOf(request, cookieName) ?? '-'.repeat(43), purpose: 'cache_unlock', bytes: 0,
      unlock: { deviceId: deviceId.toLowerCase(), nonce, seq, sig },
    });
    if (!grant.ok) return refuse(reply, grant);
    if (!('cache' in grant)) throw new Error('API trả về loại lạ khi mở khoá đệm');
    const key = ring.derive(grant.tenantId, grant.personId, grant.deviceId, grant.fileId);
    const encoded = key.toString('base64');
    key.fill(0);
    return { key: encoded, keyVersion: ring.current, fileId: grant.fileId, nextSeq: grant.nextSeq, maxMb: grant.maxMb };
  });

  /** Gửi bằng biểu mẫu để vé nằm trong thân yêu cầu, không vào địa chỉ hay nhật ký. */
  app.post('/v1/download', async (request, reply) => {
    const { ticket } = (request.body ?? {}) as { ticket?: unknown };
    const grant = plain(await ask(request, {
      ticket: typeof ticket === 'string' ? ticket : '', device: deviceOf(request, cookieName) ?? '-'.repeat(43), purpose: 'download',
      bytes: Number.MAX_SAFE_INTEGER,
    }));
    if (!grant.ok) return refuse(reply, grant);
    return send(reply, grant, null, attachment(`${grant.fileName.replace(/\.pdf$/, '').slice(0, 150)}.pdf`));
  });

  /**
   * Tệp mở, theo đúng địa chỉ của DSpace vì LMS tự dựng địa chỉ này. Ở tên miền kho, proxy chỉ chuyển riêng
   * đường dẫn này tới đây; phần còn lại của /server do API trả lời. Quyền hỏi lại mỗi lần nên gỡ là dừng ngay.
   */
  app.route<{ Params: { id: string } }>({
    method: ['GET', 'HEAD'], url: '/server/api/core/bitstreams/:id/content', exposeHeadRoute: false, config: { open: true },
    handler: async (request, reply) => {
      const grant = UUID.test(request.params.id)
        ? await api.publicFile(request.headers.host ?? '', request.params.id, isPartial(request), visitorOf(request))
        : { ok: false as const, status: 404, reason: 'not_found' };
      if (!grant.ok) return refuse(reply, grant);
      const etag = `"${createHash('sha256').update(grant.key).digest('base64url').slice(0, 27)}"`;
      const { range: asked, 'if-range': version } = request.headers;
      // Thư viện vừa thay tệp, hoặc xin nhiều dải một lúc: gửi lại cả tệp, chuẩn HTTP cho phép.
      const range = asked?.includes(',') || (version && version !== etag) ? null : parseRange(asked, grant.size);
      void reply.headers({ 'accept-ranges': 'bytes', etag }).removeHeader('x-robots-tag'); // chỉ tệp mở được lập chỉ mục (Scholar), docs/dac-ta/repo-chuan.md R2
      if (range === 'invalid') return reply.code(416).header('content-range', `bytes */${grant.size}`).send({ reason: 'range' });
      if (range) void reply.code(206).header('content-range', `bytes ${range[0]}-${range[1]}/${grant.size}`);
      if (request.method === 'HEAD') {
        return reply.type(grant.mediaType).headers({
          'content-length': range ? range[1] - range[0] + 1 : grant.size, 'content-disposition': attachment(grant.fileName),
        }).send();
      }
      return send(reply, grant, range, attachment(grant.fileName));
    },
  });

  registerCopy(app, { api, cookieName, secure: !options.allowHttp, seconds: DEVICE_SECONDS, deviceOf, refuse, send, attachment });

  return app;

  /** Phát PDF chỉ khi API trả tệp thường; tài liệu được bảo vệ không bao giờ đi đường này. */
  function plain(grant: Grant | PageGrant | CacheGrant): Grant {
    if ('protected' in grant || 'cache' in grant) throw new Error('API trả về trang cho yêu cầu phát tệp');
    return grant;
  }

  async function readBlock(grant: PageGrant, request: FastifyRequest): Promise<Buffer> {
    const gone = new AbortController();
    request.raw.once('close', () => gone.abort());
    const { body } = await storage.get(grant.slug, 'serving', grant.key, undefined, gone.signal);
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of body) {
      total += (chunk as Buffer).length;
      if (total > MAX_BLOCK) throw new RangeError('Khối trang quá lớn');
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }

  function ask(request: FastifyRequest, wanted: GrantRequest): Promise<Grant | PageGrant | CacheGrant> {
    if (!/^[\w-]{43}$/.test(wanted.ticket)) return Promise.resolve({ ok: false, status: 401, reason: 'ticket_unknown' });
    return api.grant(request.headers.host ?? '', wanted, visitorOf(request));
  }

  async function send(
    reply: FastifyReply, grant: Extract<Grant, { ok: true }>, range: readonly [number, number] | null, disposition: string,
  ) {
    const gone = new AbortController();
    reply.raw.once('close', () => gone.abort()); // bạn đọc lật nhanh qua trang khác thì thôi đọc kho
    try {
      const { body } = await storage.get(grant.slug, 'serving', grant.key, range ?? undefined, gone.signal);
      const length = range ? range[1] - range[0] + 1 : grant.size;
      return reply.type(grant.mediaType).headers({ 'content-length': length, 'content-disposition': disposition }).send(body);
    } catch (error) {
      if (error instanceof ObjectMissingError) console.error('Kho thiếu tệp:', grant.slug, grant.key);
      throw error;
    }
  }
}

/** Tên tiếng Việt cho trình duyệt mới, tên không dấu cho phần mềm cũ. */
function attachment(name: string): string {
  const plain = name.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd').replaceAll('Đ', 'D').replace(/[^\w .-]+/g, '_');
  const full = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${full}`;
}

function refuse(reply: FastifyReply, grant: { readonly ok: false; readonly status: number; readonly reason: string; readonly retryAfter?: number }) {
  if (grant.retryAfter) void reply.header('retry-after', grant.retryAfter);
  return reply.code(grant.status).send({ reason: grant.reason });
}

function allowed(origin: string, hosts: readonly string[], allowHttp: boolean): boolean {
  // Máy phát triển chạy http với cổng tuỳ ý, nên chỉ so tên miền.
  if (allowHttp) return URL.canParse(origin) && hosts.includes(new URL(origin).hostname);
  return hosts.some((host) => origin === `https://${host}`);
}

const visitorOf = ({ headers, socket }: FastifyRequest): Visitor => ({
  forwardedFor: [headers['x-forwarded-for'] ?? [], socket.remoteAddress ?? []].flat().join(', '), userAgent: headers['user-agent'],
});

/** Không phải một lượt tải mới: HEAD, dải không bắt đầu từ đầu tệp (trình xem PDF xin tiếp), hoặc `bytes=0-0` mà LMS dùng để thử quyền. */
function isPartial({ method, headers: { range } }: FastifyRequest): boolean {
  if (method === 'HEAD') return true;
  const asked = range?.includes(',') ? null : parseRange(range, Number.MAX_SAFE_INTEGER);
  return asked === 'invalid' || (asked !== null && (asked[0] > 0 || asked[1] === 0));
}

function bearer(request: FastifyRequest): string {
  return /^Bearer ([\w-]+)$/i.exec(request.headers.authorization ?? '')?.[1] ?? '';
}

function deviceOf(request: FastifyRequest, name: string): string | null {
  for (const part of request.headers.cookie?.split(';') ?? []) {
    const at = part.indexOf('=');
    if (part.slice(0, at).trim() !== name) continue;
    const value = part.slice(at + 1).trim();
    return /^[\w-]{43}$/.test(value) ? value : null;
  }
  return null;
}
