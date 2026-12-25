# PgBouncer

Chế độ `transaction`, đã kiểm với PgBouncer 1.26.2 (image `edoburu/pgbouncer:v1.26.2-p0`) và PostgreSQL 18.

| Tệp | Việc |
|---|---|
| [`pgbouncer.ini`](pgbouncer.ini) | Cấu hình |
| [`timeouts.sql`](timeouts.sql) | Đặt `statement_timeout`, `idle_in_transaction_session_timeout` trên tài khoản đăng nhập |
| [`kiem-timeout.sql`](kiem-timeout.sql) | Chạy qua PgBouncer sau khi cài: lỗi nếu giới hạn chưa có hiệu lực |
| [`kiem.mjs`](kiem.mjs) | Bài kiểm trên máy phát triển |

## Cài

1. Chạy `timeouts.sql` (một lần, bằng superuser, nối thẳng PostgreSQL).
2. Tạo `userlist.txt` với hai tài khoản API và worker, chép đúng mật khẩu đã băm của PostgreSQL (nhờ vậy PgBouncer đăng nhập tiếp được vào máy chủ mà không giữ mật khẩu thường). Tệp này là bí mật, không đưa vào git:

```bash
psql -XAt -d postgres -c "SELECT format('\"%s\" \"%s\"', rolname, rolpassword) FROM pg_authid WHERE rolname IN ('<api>','<worker>')" > userlist.txt
```

3. Sửa địa chỉ trong `pgbouncer.ini`, chạy PgBouncer, trỏ `DATABASE_URL` của API và worker vào cổng 6440.
4. Chạy `kiem-timeout.sql` qua PgBouncer bằng cả hai tài khoản.

Đổi mật khẩu thì tạo lại `userlist.txt`. PgBouncer khác máy với PostgreSQL hoặc ứng dụng thì bật thêm TLS (`client_tls_sslmode`, `server_tls_sslmode`); cấu hình ở đây chỉ nghe `127.0.0.1` và chưa kiểm TLS.

## Vì sao phải có `timeouts.sql`

[`pool.ts`](../../apps/api/src/database/pool.ts) gửi hai giới hạn làm tham số khởi động. PgBouncer từ chối kết nối (`unsupported startup parameter: statement_timeout`), và `ignore_startup_parameters` làm nó **bỏ luôn** giá trị: tài khoản chưa chạy `timeouts.sql` thấy cả hai bằng 0 mà không có lỗi nào. Đặt trên tài khoản đăng nhập thì mọi kết nối phía sau đều có. `SET LOCAL` hay `set_config(..., true)` trong giao dịch (như lệnh xuất dữ liệu nâng lên 10 phút) vẫn ghi đè được.

## Kiểm

```bash
node ops/pgbouncer/kiem.mjs
```

Chạy [bài gọi chéo trường](../../apps/api/test/cross-tenant.test.ts) và [`ro-ri.test.ts`](ro-ri.test.ts) qua PgBouncer, pool phía sau 2 kết nối (`PGB_POOL_SIZE` để đổi): 2.000 yêu cầu HTTP, 1.000 giao dịch trên 30 kết nối client, kết nối phía sau dùng lại không còn `app.tenant_id`, hai giới hạn cắt thật sau 10 và 15 giây. Cần Docker chạy được `--network host` (Linux), đã `pnpm install && pnpm build`.

## Mã có hợp với chế độ transaction không

Đã soát `apps/api/src` và `docs/database/schema/` (bằng tìm kiếm mẫu, ngày 24/12/2026):

| Kiểu trạng thái theo phiên | Hiện trạng |
|---|---|
| Đặt biến | Chỉ `set_config(..., true)`: [`database.ts`](../../apps/api/src/database/database.ts), [`catalog-reader.ts`](../../apps/api/src/modules/catalog/catalog-reader.ts), [`export.ts`](../../apps/api/src/export.ts). `purge_tenant` cũng dùng `true`. Không có `SET` cho cả phiên |
| Khoá advisory | Chỉ loại theo giao dịch (`pg_advisory_xact_lock`, `pg_try_advisory_xact_lock`) |
| Con trỏ | `DECLARE` trong `export.ts` nằm trong một giao dịch, không `WITH HOLD` |
| `LISTEN`/`NOTIFY`, bảng tạm, prepared statement có tên | Không có. node-pg chỉ dùng prepared statement không tên |
| Truy vấn ngoài giao dịch (`pool.query`) | Tra tên miền, phân vùng nhật ký, kiểm tài khoản: mỗi lần một câu, không để lại trạng thái |

**Giữ như vậy:** PgBouncer không dọn kết nối phía sau giữa các giao dịch, nên `SET` hay `set_config(..., false)` sẽ **rò sang yêu cầu khác**, kể cả của trường khác (`ro-ri.test.ts` có bài đối chứng cho thấy điều này). `Database.transaction()` luôn đặt lại cả ba biến `app.*` nên mã đi qua nó không bị ảnh hưởng; đừng thêm truy vấn bảng nghiệp vụ ngoài nó.

`ops/migrate` dùng khoá advisory theo phiên, nên nối thẳng PostgreSQL.
