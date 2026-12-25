-- Đặt hai giới hạn thời gian ngay trên tài khoản đăng nhập, vì PgBouncer không chuyển tham số khởi động của node-pg.
-- Cùng giá trị với apps/api/src/database/pool.ts; đổi ở đó thì đổi ở đây. Chạy bằng superuser, nối thẳng PostgreSQL:
--   psql -v api=<tài khoản API> -v worker=<tài khoản worker> -f ops/pgbouncer/timeouts.sql
-- Phải đặt cho tài khoản đăng nhập: đặt cho vai trò nhóm (unilib_app) không có tác dụng với thành viên.
-- Chỉ áp cho kết nối phía sau mở sau đó: đổi giá trị khi PgBouncer đang chạy thì khởi động lại PgBouncer (hoặc RECONNECT).
\set ON_ERROR_STOP on
ALTER ROLE :"api" SET statement_timeout = '10s';
ALTER ROLE :"api" SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE :"worker" SET statement_timeout = '10s';
ALTER ROLE :"worker" SET idle_in_transaction_session_timeout = '15s';
