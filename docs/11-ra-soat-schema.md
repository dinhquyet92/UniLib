# 11. Rà soát lược đồ CSDL và đề xuất chỉnh

Ngày rà: 23/12/2026. Đối tượng: `schema.sql` và `verify.sql` ở nhánh `claude/khung-du-an-nhieu-truong` (bản mới hơn nhánh mặc định), cùng phần lõi của `apps/api`.
Mục 11.2 là đề xuất; cột **Trạng thái** ở 11.5 cho biết điểm nào đã sửa trong `schema.sql` và `verify.sql`.

## 11.1. Đã kiểm tra những gì

| Việc | Kết quả |
|---|---|
| Nạp `schema.sql` lên PostgreSQL 18.7 trống | Đạt, không lỗi |
| Chạy `verify.sql` | 67 kiểm tra `OK`, không `FAIL` |
| `pnpm typecheck` (api, web, packages/auth) | Đạt |
| `pnpm test` | 40 bài đạt; `test/search.test.ts` (40 bài) không chạy được vì thiếu OpenSearch trên máy rà |
| Kiểm chứng riêng điểm 1 bên dưới | Tái hiện được lỗi trên PostgreSQL 18.7 |

Chưa kiểm tra: bài thử tìm kiếm với OpenSearch, `scripts/thu-chay.sh`, kết nối WSO2 thật, hiệu năng dưới PgBouncer.

## 11.2. Đề xuất, theo mức ưu tiên

### 1. `platform.audit_log` chỉ có phân vùng DEFAULT (cao)

Khi đã có dòng trong phân vùng DEFAULT thì không gắn được phân vùng theo tháng chồng lên khoảng thời gian đó:

```text
ERROR:  updated partition constraint for default partition "pl_d" would be violated by some row
```

Hệ quả: mục 3.4 nói hết hạn thì "gỡ phân vùng" nhưng thực tế không có phân vùng nào để gỡ. Đề xuất tạo trước phân vùng theo tháng, và cảnh báo khi DEFAULT có dòng:

```sql
CREATE FUNCTION platform.ensure_audit_partitions(p_months int DEFAULT 3) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE m date;
BEGIN
  FOR i IN 0..p_months LOOP
    m := date_trunc('month', now() + make_interval(months => i))::date;
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS platform.audit_log_%s PARTITION OF platform.audit_log
         FOR VALUES FROM (%L) TO (%L)',
      to_char(m, 'YYYYMM'), m, (m + interval '1 month')::date);
  END LOOP;
END $$;
SELECT platform.ensure_audit_partitions(3);   -- worker gọi hằng ngày
```

Phân vùng tạo sau `protect_all()` phải được bảo vệ RLS: gọi lại `tenancy.protect_all()` sau khi tạo (hàm đã xử lý phân vùng).

### 2. `tenancy.purge_tenant` xoá cả sổ phí phạt (cao)

Mục 3.4 nói sổ phí phạt lưu theo quy định kế toán, nhưng `purge_tenant` xoá mọi dòng có `tenant_id`, kể cả `circulation.ledger` và `platform.audit_log`. Đề xuất chặn purge nếu chưa có xác nhận đã xuất:

```sql
ALTER TABLE tenancy.tenant ADD COLUMN exported_at timestamptz;
-- trong purge_tenant, thêm điều kiện: AND exported_at IS NOT NULL AND exported_at >= closing_at
```

Quy trình xuất (sổ cái, audit, tệp gốc) ghi vào mục 9.6.

### 3. `catalog.next_handle_suffix()` khoá một dòng cho cả trường (trung bình)

`INSERT ... ON CONFLICT DO UPDATE` giữ khoá dòng đến hết giao dịch. Nhập hàng loạt trong một giao dịch dài sẽ chặn mọi người khác cùng trường cấp handle. Vì handle "không dùng lại" nhưng được phép khuyết số, dùng sequence theo trường (tạo khi thêm trường) hoặc cấp handle trong giao dịch riêng ngắn.

### 4. Quyền `active_tenants()` (trung bình)

`unilib_app` được `EXECUTE tenancy.active_tenants()`, nên một ứng dụng bị xâm nhập liệt kê được mọi trường. Chỉ cấp cho vai trò riêng của `worker`; API web chỉ cần `resolve()`.

### 5. Quyền cho bảng tạo sau (trung bình)

`GRANT ... ON ALL TABLES` chỉ chạy một lần. Thêm `ALTER DEFAULT PRIVILEGES` cho các schema nghiệp vụ (hoặc để `protect_all()` cấp quyền), tránh lỗi quyền khi triển khai và tránh việc cấp rộng cho nhanh.

### 6. `tenancy.support_access` mới là sổ ghi (trung bình)

Chưa có cơ chế để người vận hành vào dữ liệu trường (`unilib_platform` chỉ đọc danh bạ). Cần chốt: quy trình ngoài CSDL (break-glass qua Vault) hay hàm `SECURITY DEFINER` chỉ chạy khi có dòng còn hạn. Nếu chưa làm, ghi rõ "chưa có" ở mục 9.3.

### 7. Điểm nhỏ (thấp)

- `tenancy.integration`: CHECK cấm khoá bí mật dùng `config ?| ARRAY[...]`, chỉ kiểm khoá cấp 1. Khoá lồng nhau lọt.
- `circulation.loan`: thêm `CHECK (returned_at IS NULL OR returned_at >= checked_out_at)` và `CHECK (renewals >= 0)`.
- `circulation.hold`: trạng thái `ready` chưa bảo đảm cuốn đó không đang được mượn. Nếu để ở tầng ứng dụng thì thêm bài tranh chấp vào `verify.sql`.
- Worker chạy tuần tự từng trường; cột `worker_slots` chưa được dùng.
- `TokenVerifier`: khi máy chủ định danh hỏng, mỗi yêu cầu lại thử khám phá lại. Thêm backoff 10 đến 30 giây.

## 11.3. Việc chưa có (cần nhìn thấy, không phải lỗi)

Biên mục, mượn trả, trình đọc, `apps/admin`, `media-gateway`, `file-processor` và outbox relay chưa có mã. Thứ tự hợp lý: outbox relay (nền cho tìm kiếm, webhook, LMS), rồi nhập tệp và xử lý tệp, rồi biên mục.

## 11.4. Phối hợp nhánh

Nhánh code chưa vào nhánh mặc định và cùng sửa `README.md`, `.github/workflows/ci.yml` với PR #1. Cần chốt thứ tự merge trước khi sửa tiếp hai tệp này.

## 11.5. Trạng thái xử lý

| Điểm | Trạng thái | Ghi chú |
|---|---|---|
| 1. Phân vùng `audit_log` | Đã sửa | Bỏ phân vùng DEFAULT; `platform.ensure_audit_partitions()` tạo trước tháng này và 3 tháng tới, worker gọi hằng ngày. Có kiểm tra trong `verify.sql` |
| 2. `purge_tenant` và sổ phí phạt | Đã sửa | Cột `tenancy.tenant.exported_at`; chưa xuất thì không xoá. Quy trình xuất vẫn cần viết ở mục 9.6 |
| 3. Khoá dòng đếm handle | Chưa sửa cấu trúc | Đã ghi chú trong `schema.sql`: gọi trong giao dịch ngắn riêng. Đổi sang sequence theo trường nếu nhập hàng loạt gặp nghẽn |
| 4. `active_tenants()` | Chưa sửa | Mã hiện tra danh sách trường bằng cùng tài khoản ứng dụng; cần tách tài khoản worker trước |
| 5. Quyền bảng tạo sau | Đã sửa | `ALTER DEFAULT PRIVILEGES` |
| 6. `support_access` | Chưa sửa | Cần quyết định quy trình, không phải lỗi mã |
| 7. CHECK `integration`, `loan` | Đã sửa | Khoá bí mật ở mọi cấp; `returned_at >= checked_out_at`, `renewals >= 0`. Có kiểm tra |
| 7. `hold`, `worker_slots`, backoff JWKS | Chưa sửa | Backoff JWKS mâu thuẫn bài thử "máy chủ định danh sống lại thì chạy tiếp"; làm khi có cấu hình thời gian |
