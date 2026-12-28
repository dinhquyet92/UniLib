import type { paths } from './schema.js';

/** Lỗi theo RFC 9457 mà API trả. `traceId` nên được gửi kèm khi báo lỗi. */
export class ApiProblem extends Error {
  constructor(
    readonly status: number,
    readonly body: { type?: string; title?: string; detail?: string; traceId?: string; code?: string; [key: string]: unknown },
    readonly retryAfter: number | null,
  ) {
    super(body.detail ?? body.title ?? `HTTP ${status}`);
  }
  get traceId(): string | undefined {
    return this.body.traceId;
  }
  get code(): string | undefined {
    return this.body.code;
  }
}

export interface ClientOptions {
  /** Ví dụ https://thuvien.example.edu.vn (không có / cuối). */
  readonly baseUrl: string;
  /** Token Bearer, hoặc hàm lấy token mới mỗi lần gọi. */
  readonly token?: string | (() => string | Promise<string>);
  readonly fetch?: typeof fetch;
}

type GetPaths = { [P in keyof paths]: paths[P] extends { get: unknown } ? P : never }[keyof paths];
type Ok<P extends GetPaths> = paths[P] extends { get: { responses: { 200: { content: { 'application/json': infer T } } } } } ? T : unknown;
type Query<P extends GetPaths> = paths[P] extends { get: { parameters: { query?: infer Q } } } ? Q : never;
type Params<P extends GetPaths> = paths[P] extends { get: { parameters: { path: infer R } } } ? R : never;

export interface GetOptions<P extends GetPaths> {
  readonly path?: Params<P>;
  readonly query?: Query<P>;
  readonly signal?: AbortSignal;
}

export function createClient({ baseUrl, token, fetch: fetcher = fetch }: ClientOptions) {
  const root = baseUrl.replace(/\/+$/, '');
  return {
    /** GET có kiểu theo đường dẫn trong spec, ví dụ `get('/v1/instances/{id}', { path: { id } })`. */
    async get<P extends GetPaths>(path: P, options: GetOptions<P> = {}): Promise<Ok<P>> {
      const filled = Object.entries((options.path ?? {}) as Record<string, string>).reduce((url, [name, value]) => url.replace(`{${name}}`, encodeURIComponent(value)), path as string);
      const search = new URLSearchParams();
      for (const [name, value] of Object.entries((options.query ?? {}) as Record<string, unknown>)) {
        for (const one of [value ?? []].flat()) search.append(name, String(one));
      }
      const bearer = typeof token === 'function' ? await token() : token;
      const response = await fetcher(`${root}${filled}${search.size ? `?${search}` : ''}`, {
        headers: { accept: 'application/json', ...(bearer && { authorization: `Bearer ${bearer}` }) },
        ...(options.signal && { signal: options.signal }),
      });
      if (!response.ok) {
        const retry = Number(response.headers.get('retry-after'));
        const body = (await response.json().catch(() => ({}))) as ApiProblem['body'];
        throw new ApiProblem(response.status, body, Number.isFinite(retry) && retry > 0 ? retry : null);
      }
      return (await response.json()) as Ok<P>;
    },
  };
}
