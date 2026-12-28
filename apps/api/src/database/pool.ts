import { readFileSync } from 'node:fs';
import { Pool, type PoolConfig } from 'pg';

export interface PoolOptions {
  readonly url: string;
  readonly max: number;
  readonly tls?: 'off' | 'verify';
  readonly tlsCaFile?: string | null;
}

/**
 * `verify` luôn kiểm chứng chỉ và tên máy. Tham số sslmode trong địa chỉ bị bỏ để nó không đè lên lựa chọn này
 * (pg cho địa chỉ kết nối thắng cấu hình).
 */
export function connectionSettings({ url, tls = 'off', tlsCaFile = null }: PoolOptions): Pick<PoolConfig, 'connectionString' | 'ssl'> {
  if (tls === 'off') {
    if (process.env.NODE_ENV === 'production') console.warn('DATABASE_TLS=off: kết nối tới CSDL không được mã hoá. Đặt DATABASE_TLS=verify.');
    return { connectionString: url };
  }
  const parsed = new URL(url);
  parsed.searchParams.delete('sslmode');
  return {
    connectionString: parsed.toString(),
    ssl: { rejectUnauthorized: true, ...(tlsCaFile && { ca: readFileSync(tlsCaFile, 'utf8') }) },
  };
}

export function createPool(options: PoolOptions): Pool {
  const { max } = options;
  const pool = new Pool({
    ...connectionSettings(options),
    max,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000,
    idle_in_transaction_session_timeout: 15_000,
    application_name: 'unilib-api',
  });
  // Máy chủ đóng kết nối thì pg phát sự kiện 'error'; không ai nghe là cả tiến trình
  // sập. Pool chỉ nghe hộ lúc kết nối rảnh, nên phải tự nghe cả lúc đang giao dịch.
  const report = (error: Error) => console.error('Kết nối CSDL bị đứt:', error.message);
  pool.on('error', report);
  pool.on('connect', (client) => client.on('error', report));
  return pool;
}

/** RLS vô nghĩa với tài khoản bỏ qua được nó. Thà không khởi động còn hơn chạy sai. */
export async function assertSafeRole(pool: Pool): Promise<void> {
  const { rows } = await pool.query<{ role: string; bypass: boolean; owner: boolean }>(`
    SELECT current_user AS role,
           bool_or(r.rolsuper OR r.rolbypassrls) AS bypass,
           EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE c.relkind IN ('r', 'p') AND n.nspname !~ '^(pg_|information_schema$)'
                      AND pg_has_role(current_user, c.relowner, 'MEMBER')) AS owner
      FROM pg_roles r WHERE pg_has_role(current_user, r.oid, 'MEMBER')`);
  const check = rows[0];
  if (!check || check.bypass || check.owner) {
    throw new Error(
      `Tài khoản CSDL "${check?.role}" bỏ qua được RLS hoặc sở hữu bảng. Dùng tài khoản thuộc unilib_app.`,
    );
  }
}
