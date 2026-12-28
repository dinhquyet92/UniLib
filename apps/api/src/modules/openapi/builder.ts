import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { WebhookEvent } from '../events/public/webhooks.js';
import { DEPRECATED, type DeprecatedSpec, PUBLIC_API, type PublicApiSpec, type Schema } from './decorators.js';

type Json = Record<string, unknown>;

const VERBS: Partial<Record<RequestMethod, string>> = {
  [RequestMethod.GET]: 'get', [RequestMethod.POST]: 'post', [RequestMethod.PUT]: 'put',
  [RequestMethod.DELETE]: 'delete', [RequestMethod.PATCH]: 'patch',
};

export interface Controllers {
  readonly classes: readonly (abstract new (...args: never[]) => object)[];
  readonly webhookEvents: readonly WebhookEvent[];
}

const joinPath = (...parts: readonly (string | string[] | undefined)[]) =>
  `/${parts.flatMap((part) => [part ?? []].flat()).join('/')}`.replace(/\/+/g, '/').replace(/\/$/, '') || '/';

/** `/v1/instances/:id` thành `/v1/instances/{id}`. */
const openApiPath = (path: string) => path.replace(/:([A-Za-z_]\w*)/g, '{$1}');
const pathParams = (path: string) => [...path.matchAll(/:([A-Za-z_]\w*)/g)].map((match) => match[1] as string);

const PROBLEM: Json = {
  type: 'object',
  description: 'Lỗi theo RFC 9457. Bên đọc phải bỏ qua khoá lạ; các khoá cũ (code, message, fields, statusCode) vẫn còn.',
  required: ['type', 'title', 'status'],
  properties: {
    type: { type: 'string', description: 'about:blank, hoặc urn:unilib:error:<code> khi có mã' },
    title: { type: 'string' }, status: { type: 'integer' }, detail: { type: 'string' },
    traceId: { type: 'string', pattern: '^[0-9a-f]{32}$', description: 'Gửi kèm khi báo lỗi; trùng header X-Trace-Id' },
    code: { type: 'string' }, message: { type: 'string' }, fields: { type: 'object', additionalProperties: true },
  },
  additionalProperties: true,
};

const parseDay = (value: string, what: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) throw new Error(`${what}: ngày phải dạng YYYY-MM-DD, nhận "${value}"`);
  return Date.parse(`${value}T00:00:00Z`);
};

/** Thiếu hạn ngừng hoặc hạn cách ngày lỗi thời dưới 12 tháng thì API không khởi động (mục 3.3). */
export function checkDeprecation(label: string, { since, sunset, link }: DeprecatedSpec): void {
  const from = parseDay(since, `${label}.since`);
  const to = parseDay(sunset, `${label}.sunset`);
  const limit = new Date(from);
  limit.setUTCFullYear(limit.getUTCFullYear() + 1);
  if (to < limit.getTime()) throw new Error(`${label}: sunset phải cách since ít nhất 12 tháng`);
  if (!/^https?:\/\/|^\//.test(link)) throw new Error(`${label}: link phải là địa chỉ`);
}

export function buildSpec({ classes, webhookEvents }: Controllers, release: string): Json {
  const paths: Record<string, Record<string, Json>> = {};
  const tags = new Set<string>();
  const seen = new Set<string>();

  for (const controller of classes) {
    const proto = controller.prototype as object;
    const prefix = Reflect.getMetadata(PATH_METADATA, controller) as string | string[] | undefined;
    for (const name of Object.getOwnPropertyNames(proto)) {
      const handler = Object.getOwnPropertyDescriptor(proto, name)?.value as unknown; // không gọi getter của lớp
      if (typeof handler !== 'function') continue;
      const spec = Reflect.getMetadata(PUBLIC_API, handler) as PublicApiSpec | undefined;
      if (!spec) continue;
      const verb = VERBS[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
      const sub = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
      const label = `${controller.name}.${name}`;
      if (!verb) throw new Error(`${label}: @PublicApi chỉ dùng cho GET, POST, PUT, PATCH, DELETE`);
      const full = joinPath(prefix, sub);
      const inPath = pathParams(full);
      const declared = Object.keys(spec.params ?? {});
      const stray = declared.filter((param) => !inPath.includes(param));
      if (stray.length) throw new Error(`${label}: params khai ${stray.join(', ')} nhưng đường dẫn ${full} không có`);
      const key = `${verb} ${openApiPath(full)}`;
      if (seen.has(key)) throw new Error(`${label}: trùng tuyến ${key}`);
      seen.add(key);
      tags.add(spec.tag);

      const deprecated = Reflect.getMetadata(DEPRECATED, handler) as DeprecatedSpec | undefined;
      if (deprecated) checkDeprecation(label, deprecated);
      const success = String(spec.success ?? 200);
      const auth = spec.auth ?? 'none';
      const operation: Json = {
        operationId: `${controller.name.replace(/Controller$/, '')}_${name}`,
        tags: [spec.tag],
        summary: spec.summary,
        ...(spec.description && { description: spec.description }),
        ...(deprecated && { deprecated: true, 'x-sunset': deprecated.sunset }),
        parameters: [
          ...inPath.map((param) => ({
            name: param, in: 'path', required: true,
            ...(spec.params?.[param]?.description && { description: spec.params[param]?.description }),
            schema: spec.params?.[param]?.schema ?? { type: 'string' },
          })),
          ...Object.entries(spec.query ?? {}).map(([param, q]) => ({
            name: param, in: 'query', required: q.required ?? false, ...(q.description && { description: q.description }), schema: q.schema ?? { type: 'string' },
          })),
        ],
        ...(spec.body && { requestBody: { required: true, content: { 'application/json': { schema: spec.body } } } }),
        responses: {
          [success]: {
            description: spec.response?.description ?? 'Thành công',
            ...(spec.response?.schema && { content: { [spec.response.contentType ?? 'application/json']: { schema: spec.response.schema } } }),
          },
          ...Object.fromEntries((spec.errors ?? []).map((code) => [String(code), { $ref: '#/components/responses/Problem' }])),
          default: { $ref: '#/components/responses/Problem' },
        },
        ...(auth === 'none' ? { security: [] } : { security: [...(auth === 'optional' ? [{}] : []), { bearer: [...(spec.scopes ?? [])] }] }),
      };
      (paths[openApiPath(full)] ??= {})[verb] = operation;
    }
  }

  const events = [...webhookEvents].sort((a, b) => a.type.localeCompare(b.type));
  return {
    openapi: '3.1.1',
    info: {
      title: 'UniLib API',
      version: release,
      description: 'API công khai của UniLib. Trong /v1 chỉ thêm, không bớt; đổi nghĩa thì ra /v2 và /v1 giữ ít nhất 12 tháng.',
    },
    servers: [{ url: '/' }],
    tags: [...tags].sort().map((name) => ({ name })),
    paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b))),
    ...(events.length && {
      webhooks: Object.fromEntries(events.map((event) => [event.type, {
        post: {
          operationId: `webhook_${event.type.replace(/[^A-Za-z0-9]+/g, '_')}`,
          security: [], // bên nhận xác thực bằng chữ ký HMAC, không bằng token
          summary: event.label,
          description: 'UniLib gửi tới địa chỉ nhận đã đăng ký, theo CloudEvents; header X-UniLib-Signature: t=<giây>,v1=<HMAC-SHA256>.',
          requestBody: { content: { 'application/cloudevents+json': { schema: { type: 'object', required: ['specversion', 'id', 'type', 'source'], properties: { specversion: { const: '1.0' }, id: { type: 'string' }, type: { const: event.type }, source: { type: 'string' }, time: { type: 'string', format: 'date-time' }, data: { type: 'object', additionalProperties: true } } } } } },
          responses: { '2XX': { description: 'Đã nhận' } },
        },
      }])),
    }),
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Token do WSO2 cấp (đăng nhập người dùng, hoặc client credentials cho máy).' } },
      schemas: { Problem: PROBLEM as Schema },
      responses: { Problem: { description: 'Lỗi', content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } } } } },
    },
  };
}
