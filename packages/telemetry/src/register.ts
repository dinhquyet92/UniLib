// Nạp trước mã của ứng dụng: `node --import @unilib/telemetry/register ...` (API, worker, media-gateway, Next.js).
// Không đặt OTEL_EXPORTER_OTLP_ENDPOINT thì không làm gì cả.
if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) await (await import('./start.js')).start();
export {};
