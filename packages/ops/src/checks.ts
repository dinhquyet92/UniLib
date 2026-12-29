import { connect } from 'node:net';
import pg from 'pg';

export interface Check {
  readonly name: string;
  /** soft: lỗi chỉ cảnh báo, không làm /readyz thành 503 (ví dụ OpenSearch của API: API vẫn tìm bằng PostgreSQL). */
  readonly soft?: boolean;
  run(): Promise<void>;
}

const TIMEOUT_MS = 2_000;

function tcp(host: string, port: number, send: string, expect: RegExp): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, timeout: TIMEOUT_MS });
    let data = '';
    socket.on('connect', () => socket.write(send));
    socket.on('data', (chunk) => {
      data += chunk.toString('latin1');
      if (expect.test(data)) { socket.destroy(); resolve(); }
    });
    socket.on('timeout', () => { socket.destroy(); reject(new Error('quá hạn')); });
    socket.on('error', reject);
    socket.on('close', () => reject(new Error('đóng kết nối trước khi trả lời')));
  });
}

async function http(url: string): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  await response.arrayBuffer();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

/** Phụ thuộc cần kiểm theo từng dịch vụ. Chỉ kiểm những gì tiến trình đó thực sự dùng. */
export function checksFor(service: string, env: NodeJS.ProcessEnv = process.env): Check[] {
  const list: Check[] = [];
  const url = (name: string) => (env[name] ? new URL(env[name]!) : null);
  const postgres = (): Check => ({
    name: 'postgres',
    async run() {
      // Đúng tài khoản của tiến trình: thiếu quyền hay hết mật khẩu cũng lộ ra ở đây.
      const client = new pg.Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: TIMEOUT_MS, statement_timeout: TIMEOUT_MS, application_name: 'unilib-ops' });
      await client.connect();
      try { await client.query('SELECT 1'); } finally { await client.end(); }
    },
  });
  const valkey = (): Check => ({
    name: 'valkey',
    run: async () => { const u = url('VALKEY_URL'); if (u) await tcp(u.hostname, Number(u.port || 6379), 'PING\r\n', /\+PONG/); },
  });
  const opensearch = (soft: boolean): Check => ({
    name: 'opensearch', soft,
    run: async () => { if (env.OPENSEARCH_URL) await http(new URL('/_cluster/health', env.OPENSEARCH_URL).href); },
  });
  const s3: Check = {
    name: 's3',
    // SeaweedFS trả lời /healthz ở cổng S3 (như compose.yaml).
    run: async () => { if (env.S3_ENDPOINT) await http(new URL('/healthz', env.S3_ENDPOINT).href); },
  };
  const api: Check = { name: 'api', run: async () => { if (env.API_URL) await http(new URL('/healthz', env.API_URL).href); } };
  const clamd: Check = { name: 'clamd', run: () => tcp(env.CLAMD_HOST ?? '127.0.0.1', Number(env.CLAMD_PORT ?? 3310), 'zPING\0', /PONG/) };

  if (service === 'api') list.push(postgres(), opensearch(true), s3);
  else if (service === 'worker') list.push(postgres(), opensearch(false), s3, clamd);
  else if (service === 'web' || service === 'admin') list.push(valkey(), api);
  else if (service === 'media-gateway') list.push(api, s3);
  return list;
}
