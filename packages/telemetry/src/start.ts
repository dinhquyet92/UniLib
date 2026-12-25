import diagnostics from 'node:diagnostics_channel';
import { register } from 'node:module';
import { trace } from '@opentelemetry/api';

export async function start(): Promise<void> {
  // Tên thuộc tính theo chuẩn ổn định; danh sách cho phép ở scrub.ts viết theo tên này.
  process.env.OTEL_SEMCONV_STABILITY_OPT_IN ||= 'http,database';
  // Không nhận baggage từ ngoài vào, và chưa xuất log: log hiện có chưa được lọc.
  process.env.OTEL_PROPAGATORS ||= 'tracecontext';
  process.env.OTEL_LOGS_EXPORTER ||= 'none';

  // Cho mã ESM (API import pg). Mã CommonJS (Fastify, Next.js) được vá qua require.
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url, { data: { include: ['pg', 'http', 'https', 'node:http', 'node:https'] } });

  const [{ NodeSDK }, { BatchSpanProcessor }, { PeriodicExportingMetricReader, createAllowListAttributesProcessor }] = await Promise.all([
    import('@opentelemetry/sdk-node'), import('@opentelemetry/sdk-trace'), import('@opentelemetry/sdk-metrics'),
  ]);
  const [{ HttpInstrumentation }, { PgInstrumentation }, { UndiciInstrumentation }, { OTLPTraceExporter }, { OTLPMetricExporter }, { CleanExporter, METRIC_ATTRIBUTES }] =
    await Promise.all([
      import('@opentelemetry/instrumentation-http'), import('@opentelemetry/instrumentation-pg'), import('@opentelemetry/instrumentation-undici'),
      import('@opentelemetry/exporter-trace-otlp-http'), import('@opentelemetry/exporter-metrics-otlp-http'), import('./scrub.js'),
    ]);

  const sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME || serviceName(process.argv),
    // Bộ dò tài nguyên mặc định ghi cả dòng lệnh, tên máy, tên người chạy.
    autoDetectResources: false,
    spanProcessors: [new BatchSpanProcessor({ exporter: new CleanExporter(new OTLPTraceExporter()) })],
    metricReaders: [
      new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter(), exportIntervalMillis: Number(process.env.OTEL_METRIC_EXPORT_INTERVAL) || 60_000 }),
    ],
    views: [{ instrumentName: '*', attributesProcessors: [createAllowListAttributesProcessor(METRIC_ATTRIBUTES)] }],
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) => request.url === '/healthz',
        requireParentforOutgoingSpans: true, // không ghi các lượt worker tự gọi khi không có yêu cầu nào
      }),
      new PgInstrumentation({ requireParentSpan: true }),
      new UndiciInstrumentation({ requireParentforSpans: true }),
    ],
  });
  sdk.start();

  // Fastify (API, media-gateway) báo mẫu đường dẫn qua diagnostics_channel, nên không phải sửa mã ứng dụng.
  diagnostics.subscribe('tracing:fastify.request.handler:start', (message) => {
    const { request, route } = message as { request: { method: string }; route: { url?: string } };
    const span = trace.getActiveSpan();
    if (!span || !route.url) return;
    span.setAttribute('http.route', route.url);
    span.updateName(`${request.method} ${route.url}`);
  });

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      // Hỏi ngay lúc nhận tín hiệu: ứng dụng nghe bằng `once` thì lát nữa đếm lại không còn thấy.
      const handled = process.listenerCount(signal) > 0;
      void sdk.shutdown().catch(() => {}).finally(() => {
        // Ứng dụng không tự xử lý tín hiệu thì trả lại hành vi mặc định là thoát.
        if (!handled) process.kill(process.pid, signal);
      });
    });
  }
  process.once('beforeExit', () => void sdk.shutdown().catch(() => {}));
}

/** unilib-api, unilib-worker... suy từ tệp đang chạy; đặt OTEL_SERVICE_NAME để ghi đè. */
function serviceName([, script = '']: string[]): string {
  const app = /apps[/\\]([a-z-]+)[/\\]/.exec(`${process.cwd()}/`)?.[1] ?? 'app';
  return `unilib-${/worker\.js$/.test(script) ? 'worker' : app}`;
}
