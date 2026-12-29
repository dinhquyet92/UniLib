export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  if (!env.DATABASE_URL) throw new Error('Thiếu biến môi trường DATABASE_URL');
  return {
    port: positive('PORT', env.PORT, 3000),
    database: {
      url: env.DATABASE_URL,
      max: positive('DATABASE_POOL_MAX', env.DATABASE_POOL_MAX, 20),
      /** off: không mã hoá. verify: mã hoá và luôn kiểm chứng chỉ lẫn tên máy; không có mức "mã hoá mà không kiểm". */
      tls: databaseTls(env.DATABASE_TLS),
      tlsCaFile: env.DATABASE_CA_FILE || null,
    },
    /** Bộ đếm giới hạn tốc độ dùng chung giữa các instance. Không đặt: mỗi instance đếm riêng (docs/dac-ta/api-cong-khai.md, mục 3.4). */
    valkeyUrl: env.VALKEY_URL || null,
    /** Khoá băm IP và mã người trước khi vào Valkey. Đặt giá trị riêng ở máy thật. */
    rateLimitSalt: env.RATE_LIMIT_SALT || 'unilib-rate-limit',
    /** on: thao tác nhạy cảm đòi đăng nhập lại trong 15 phút (claim auth_time). Bật sau khi xác minh WSO2 đưa claim này vào access token. */
    stepUp: env.STEP_UP === 'on',
    /** Khoá riêng để hai cổng Next báo đăng nhập hỏng (POST /v1/auth/failures). Không đặt: endpoint đóng. */
    authFailureKey: secret('AUTH_FAILURE_KEY', env.AUTH_FAILURE_KEY),
    /** Bật khi Caddy không đặt Strict-Transport-Security (docs/dac-ta/api-cong-khai.md, mục 3.8). */
    hsts: env.HSTS === 'on',
    /** Không đặt: tìm kiếm chạy ở chế độ đơn giản trên PostgreSQL. */
    openSearchUrl: env.OPENSEARCH_URL || null,
    /** API chỉ ghi vào khu cách ly (khoá s3-upload); worker quét rồi cất vào kho (khoá s3-worker, clamd). */
    s3Endpoint: env.S3_ENDPOINT || 'http://127.0.0.1:8333',
    secretsDir: env.SECRETS_DIR || '/run/secrets/unilib',
    /** Thư mục nhận tệp CSV của Quản lý đào tạo, mỗi trường một thư mục con (docs/dac-ta/sis.md). Không đặt: chỉ nhập bằng tay. */
    sisDropDir: env.SIS_DROP_DIR || null,
    clamd: { host: env.CLAMD_HOST || '127.0.0.1', port: positive('CLAMD_PORT', env.CLAMD_PORT, 3310) },
    /** Khoá chung với media-gateway. Không đặt: không ai hỏi được quyền phát tệp. */
    mediaGatewayKey: secret('MEDIA_GATEWAY_KEY', env.MEDIA_GATEWAY_KEY),
    /** Cổng của cổng web, media-gateway và tên miền kho trên máy phát triển. Máy thật để trống, dùng 443. */
    ports: { web: port('WEB_PORT', env.WEB_PORT), media: port('MEDIA_PORT', env.MEDIA_PORT), repo: port('REPO_PORT', env.REPO_PORT) },
    /** Địa chỉ proxy và cổng web, cách nhau bằng dấu phẩy. Trống: không tin X-Forwarded-For của ai. */
    trustedProxies: (env.TRUSTED_PROXIES ?? '').split(',').map((part) => part.trim()).filter(Boolean),
    /** Quá số trang này trong một giờ thì phát chậm lại, quá gấp đôi thì ngừng phát. */
    pagesPerHour: positive('READ_PAGES_PER_HOUR', env.READ_PAGES_PER_HOUR, 1000),
    /** Tài liệu được bảo vệ: một người đọc quá số trang này của MỘT tài liệu trong 20 phút thì bị chặn (docs/dac-ta/bao-ve-noi-dung.md). */
    readBurstPages: positive('READ_BURST_PAGES', env.READ_BURST_PAGES, 150),
    /** Đọc offline (docs/dac-ta/doc-offline.md): các con số đều là giả định, chờ trường xác nhận. */
    offline: {
      /** Số máy còn hiệu lực tối đa của một bạn đọc. */
      maxDevices: positive('OFFLINE_MAX_DEVICES', env.OFFLINE_MAX_DEVICES, 3),
      /** Số lần gỡ máy tối đa trong 30 ngày. */
      changesPer30Days: positive('OFFLINE_CHANGES_PER_30_DAYS', env.OFFLINE_CHANGES_PER_30_DAYS, 3),
      /** Mất máy chính: chờ chừng này giờ thì mọi máy cũ bị thu hồi. */
      resetWaitHours: positive('OFFLINE_RESET_WAIT_HOURS', env.OFFLINE_RESET_WAIT_HOURS, 24),
      /** Máy không mở chừng này ngày thì gỡ đăng ký. */
      idleDays: positive('OFFLINE_IDLE_DAYS', env.OFFLINE_IDLE_DAYS, 90),
      /** Mức lưu đệm mặc định và trần cho một máy, MB. */
      cacheMb: positive('OFFLINE_CACHE_MB', env.OFFLINE_CACHE_MB, 300),
      cacheMbMax: positive('OFFLINE_CACHE_MB_MAX', env.OFFLINE_CACHE_MB_MAX, 2048),
    },
    /** Chỉ cho máy phát triển và bài thử. Máy chủ thật luôn dùng https. */
    allowHttp: env.ALLOW_HTTP === '1',
    /**
     * Bộ xử lý tệp cách ly: làm sạch PDF và OCR (docs/16). Không đặt ảnh: tệp có mã chạy bị từ chối,
     * tệp quét vào kho không có lớp chữ, như trước khi có bộ xử lý.
     */
    fileProcessor: env.FILE_PROCESSOR_IMAGE
      ? {
          image: env.FILE_PROCESSOR_IMAGE,
          /** docker hoặc podman, đường dẫn đầy đủ cũng được. */
          runtime: env.FILE_PROCESSOR_RUNTIME || 'docker',
          /** Ví dụ runsc (gVisor) để cách ly thêm một lớp nhân; trống là runtime mặc định. */
          ociRuntime: env.FILE_PROCESSOR_OCI_RUNTIME || null,
          cpus: positive('FILE_PROCESSOR_CPUS', env.FILE_PROCESSOR_CPUS, 2),
          ocrMaxPages: positive('OCR_MAX_PAGES', env.OCR_MAX_PAGES, 2000),
          ocrMinutes: positive('OCR_TIMEOUT_MINUTES', env.OCR_TIMEOUT_MINUTES, 120),
          /** Trần số trang dựng ảnh cho một tài liệu (docs/dac-ta/bao-ve-noi-dung.md, mục 4.3). Khoá bọc đọc từ secretsDir. */
          renderMaxPages: positive('RENDER_MAX_PAGES', env.RENDER_MAX_PAGES, 2000),
        }
      : null,
  };
}

function databaseTls(raw: string | undefined): 'off' | 'verify' {
  if (raw === undefined || raw === '' || raw === 'off') return 'off';
  if (raw === 'verify') return 'verify';
  throw new Error('DATABASE_TLS phải là off hoặc verify');
}

const port = (name: string, raw: string | undefined) => (raw ? positive(name, raw, 0) : null);

function secret(name: string, raw: string | undefined): string | null {
  if (!raw) return null;
  if (raw.length < 32) throw new Error(`${name} phải dài ít nhất 32 ký tự`);
  return raw;
}

function positive(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} phải là số nguyên dương`);
  return value;
}
