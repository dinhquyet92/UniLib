import { Pool } from 'pg';

export interface PoolOptions {
  readonly url: string;
  readonly max: number;
}

export function createPool({ url, max }: PoolOptions): Pool {
  const pool = new Pool({
    connectionString: url,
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
