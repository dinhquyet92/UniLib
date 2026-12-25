// Lọc dữ liệu trước khi rời tiến trình. Danh sách CHO PHÉP chứ không phải danh sách cấm: thư viện đo đạc
// thêm thuộc tính mới thì mặc định bị bỏ. Lý do: docs/06-van-hanh-lo-trinh.md, mục 6.2 — không ghi truy vấn
// tìm kiếm gắn với danh tính.
import type { Attributes } from '@opentelemetry/api';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';

/** http.route và next.route là MẪU đường dẫn (/v1/records/:id), không chứa mã hay chữ người dùng gõ. */
const ALLOWED = new Set([
  'http.request.method', 'http.route', 'http.response.status_code', 'next.route', 'next.span_type',
  'server.address', 'server.port', 'network.protocol.version', 'error.type',
  // Câu SQL luôn có tham số $n (thẻ sql`...`); giá trị tham số không được ghi.
  'db.system', 'db.system.name', 'db.statement', 'db.query.text', 'db.name', 'db.namespace',
]);
export const METRIC_ATTRIBUTES = [
  'http.request.method', 'http.route', 'http.response.status_code', 'error.type', 'db.system.name', 'db.namespace',
];

export function cleanAttributes(attributes: Attributes): Attributes {
  return Object.fromEntries(Object.entries(attributes).filter(([key]) => ALLOWED.has(key)));
}

/** Tên span của HTTP và Next.js có thể chứa địa chỉ thật, nên dựng lại từ thuộc tính đã cho phép. */
export function cleanName(name: string, attributes: Attributes): string {
  const method = attributes['http.request.method'];
  const route = attributes['http.route'] ?? attributes['next.route'];
  if (route) return method ? `${method} ${route}` : String(route);
  if (method) return String(method);
  if (!/[/?=&%@]/.test(name)) return name;
  return String(attributes['next.span_type'] ?? 'span');
}

export function cleanSpan(span: ReadableSpan): ReadableSpan {
  const attributes = cleanAttributes(span.attributes);
  return {
    name: cleanName(span.name, attributes),
    kind: span.kind,
    spanContext: () => span.spanContext(),
    ...(span.parentSpanContext && { parentSpanContext: span.parentSpanContext }),
    startTime: span.startTime,
    endTime: span.endTime,
    duration: span.duration,
    ended: span.ended,
    // Thông báo lỗi của PostgreSQL có thể chép cả giá trị ("Key (barcode)=(...)"), nên chỉ giữ mã trạng thái.
    status: { code: span.status.code },
    attributes,
    events: span.events.map(({ name, time, attributes: detail }) => ({
      name: name === 'exception' ? name : 'event',
      time,
      attributes: detail?.['exception.type'] ? { 'exception.type': detail['exception.type'] } : {},
    })),
    links: span.links.map(({ context }) => ({ context })),
    resource: span.resource,
    instrumentationScope: span.instrumentationScope,
    droppedAttributesCount: span.droppedAttributesCount,
    droppedEventsCount: span.droppedEventsCount,
    droppedLinksCount: span.droppedLinksCount,
  };
}

/** Đứng trước bộ xuất thật: mọi span đi qua đây mới được gửi. */
export class CleanExporter implements SpanExporter {
  constructor(private readonly target: SpanExporter) {}
  export(spans: ReadableSpan[], done: Parameters<SpanExporter['export']>[1]): void {
    this.target.export(spans.map(cleanSpan), done);
  }
  shutdown(): Promise<void> {
    return this.target.shutdown();
  }
  async forceFlush(): Promise<void> {
    await this.target.forceFlush?.();
  }
}
