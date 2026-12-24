-- Chạy sau khi cài đặt, NỐI QUA PgBouncer bằng từng tài khoản đăng nhập; lỗi nghĩa là giới hạn chưa có hiệu lực:
--   psql "postgres://<tài khoản>@<PgBouncer>:6440/<CSDL>" -f ops/pgbouncer/kiem-timeout.sql
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_setting('statement_timeout') = '0' OR current_setting('idle_in_transaction_session_timeout') = '0' THEN
    RAISE EXCEPTION 'Tài khoản % chưa có giới hạn thời gian: chạy timeouts.sql rồi khởi động lại PgBouncer', current_user;
  END IF;
END $$;
SELECT current_user, current_setting('statement_timeout') AS statement_timeout,
       current_setting('idle_in_transaction_session_timeout') AS idle_in_transaction_session_timeout;
