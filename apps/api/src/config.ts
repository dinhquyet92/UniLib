export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  if (!env.DATABASE_URL) throw new Error('Thiếu biến môi trường DATABASE_URL');
  return {
    port: positive('PORT', env.PORT, 3000),
    database: { url: env.DATABASE_URL, max: positive('DATABASE_POOL_MAX', env.DATABASE_POOL_MAX, 20) },
    /** Không đặt: tìm kiếm chạy ở chế độ đơn giản trên PostgreSQL. */
    openSearchUrl: env.OPENSEARCH_URL || null,
    /** Chỉ cho máy phát triển và bài thử. Máy chủ thật luôn dùng https. */
    allowHttp: env.ALLOW_HTTP === '1',
  };
}

function positive(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} phải là số nguyên dương`);
  return value;
}
