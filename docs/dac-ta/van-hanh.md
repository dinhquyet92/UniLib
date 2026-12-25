# Vận hành và chất lượng

Phần việc để đo và giữ các điều kiện qua cổng giai đoạn 1 ([mục 6.2 đến 6.4](../06-van-hanh-lo-trinh.md#62-mục-tiêu-dịch-vụ)). Không thêm bảng nghiệp vụ, vai trò hay tuyến API.

## 1. Đo đạc (OpenTelemetry)

- Package `packages/telemetry`. Bật bằng cách nạp trước khi chạy: `node --import @unilib/telemetry/register ...`, dùng chung cho API, worker, media-gateway và hai ứng dụng Next.js. Không sửa mã nghiệp vụ.
- **Mặc định tắt.** Chỉ bật khi có `OTEL_EXPORTER_OTLP_ENDPOINT` (biến chuẩn của OpenTelemetry).
- Một `traceId` đi từ cổng Next.js qua API tới câu lệnh SQL (header W3C `traceparent`). Trình duyệt chưa tự tạo trace: trace bắt đầu ở máy chủ đầu tiên nhận yêu cầu.
- **Chỉ xuất thuộc tính trong danh sách cho phép** (phương thức, mẫu đường dẫn, mã trạng thái, câu SQL có `$n`, tên CSDL, máy và cổng đích). Địa chỉ đầy đủ, chuỗi truy vấn, IP, user agent, giá trị tham số, nội dung lỗi đều bị bỏ. Đoạn đường dẫn là mã (UUID, số, mã sinh viên, mã vạch) bị thay bằng `{id}`. Danh sách cho phép chứ không phải danh sách cấm, để thư viện thêm thuộc tính mới thì mặc định không lọt ra.
- Metric: thời gian yêu cầu HTTP, cùng bộ thuộc tính trên.

Cách bật (mỗi tiến trình, chạy trong thư mục của app):

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://<bộ thu>:4318 node --import @unilib/telemetry/register dist/main.js
OTEL_EXPORTER_OTLP_ENDPOINT=http://<bộ thu>:4318 node --import @unilib/telemetry/register node_modules/next/dist/bin/next start
```

Tên dịch vụ tự đặt là `unilib-api`, `unilib-worker`, `unilib-web`, `unilib-admin`, `unilib-media-gateway`; đổi bằng `OTEL_SERVICE_NAME`. Lấy mẫu chỉnh bằng `OTEL_TRACES_SAMPLER`. Kiểm trên bản build: `node ops/otel/kiem-trace.mjs`.

## 2. Kiểm thử tải (`tests/load/`)

- k6. Ba kịch bản: tìm kiếm, mượn trả ở quầy, mở trang đầu tài liệu số; thêm một kịch bản trộn cho tuần đầu học kỳ.
- Nhịp đích là 3 lần đỉnh giả định ([mục 1.2](../01-kien-truc.md#12-giả-định-quy-mô)): khoảng 900 yêu cầu/giây, 21 lượt mượn trả/giây.
- Ngưỡng là p95 ở mục 6.2. Kết quả trên máy phát triển chỉ để tham khảo, ghi rõ cấu hình máy, **không kết luận đạt SLO**.

## 3. Trợ năng (`tests/a11y/`)

- axe-core chạy trong trình duyệt thật trên các trang chính của cổng bạn đọc và ứng dụng thủ thư, mức WCAG 2.1 AA.
- Lỗi đã có sẵn được ghi trong một danh sách nền kèm lý do; bài thử hỏng khi có lỗi **mới**. Sửa giao diện thuộc thread sở hữu màn hình đó.

## 4. Sao lưu và khôi phục (`ops/backup/`)

- Công cụ lấy lại **một trường** từ một bản khôi phục sang CSDL đang chạy ([mục 9.6](../09-nhieu-truong.md#96-thêm-khôi-phục-và-gỡ-một-trường)). Chỉ chạy khi trường đó đang `suspended`, chạy trong một giao dịch, đối chiếu số dòng.
- Kịch bản diễn tập: sao lưu nền và WAL, gây sự cố, khôi phục tới thời điểm trước sự cố ở cụm tạm, lấy lại trường, đối chiếu, in thời gian từng bước (RTO).
- Tệp số (SeaweedFS), OpenSearch, Vault theo mục 6.3; kịch bản chỉ ghi các bước, chưa thử.

## 5. Kiểm thử xâm nhập: gọi chéo trường

- Danh sách ở `ops/security/goi-cheo-truong.md`, chỉ cho môi trường trên máy của kho.
- Bài thử tự liệt kê mọi endpoint đang có: trừ endpoint công khai, gọi không token hoặc bằng token của trường khác đều phải bị từ chối. Endpoint mới tự được kiểm, không phải khai thêm.

## 6. Migration (`ops/migrate/`, `docs/database/migrations/`)

- **Đóng băng** (2026-12-25, sau khi mọi phần đã gộp) chụp `docs/database/schema/` thành `docs/database/migrations/baseline.sql`. `schema/` vẫn là lược đồ muốn có và phải luôn khớp `baseline.sql` cộng các migration.
- Sau đóng băng: mỗi thay đổi là một tệp `NNNN-<tên>.sql`, chạy một lần, theo kiểu mở rộng rồi thu gọn. Tệp mở rộng không được xoá hay đổi tên gì; tệp thu gọn chạy riêng sau khi mọi máy đã lên bản mới.
- Mỗi tệp chạy trong một giao dịch có `lock_timeout`, sau đó tự gọi `tenancy.protect_all()` và từ chối nếu còn bảng chưa bảo vệ.

## 7. PgBouncer (`ops/pgbouncer/`)

- Chế độ `transaction`. `Database.transaction()` đặt trường bằng `set_config(..., true)` nên giá trị mất khi hết giao dịch. Phải kiểm bằng bài thử gọi chéo trường chạy **qua PgBouncer**, với số kết nối phía sau ít hơn số yêu cầu đồng thời.
- Ghi cấu hình đã kiểm, kể cả cách giữ `statement_timeout`.

## Đã làm

Ngày 24/12/2026, chạy trên máy phát triển (4 CPU Intel Xeon 2.10 GHz, 16 GB RAM, mọi dịch vụ chung một máy).

| Phần | Cách kiểm | Kết quả |
|---|---|---|
| Đo đạc | `node ops/otel/kiem-trace.mjs`; bài thử của `packages/telemetry` | Một `traceId` từ cổng web qua API tới SQL; dữ liệu xuất ra không có chuỗi tìm kiếm, mã sinh viên, họ tên, token. Tắt bộ lọc thì bài kiểm hỏng |
| Tải | [`tests/load/`](../../tests/load/README.md) | Xem bảng dưới |
| Trợ năng | Trong `scripts/thu-chay.sh` | 48 trang, không có lỗi axe mức vi phạm; danh sách nền rỗng |
| Gọi chéo trường | `apps/api/test/goi-cheo-moi-endpoint.test.ts` | Không thấy lỗ hổng ([danh sách](../../ops/security/goi-cheo-truong.md)) |
| Sao lưu | `node ops/backup/dien-tap.mjs`; `node --test ops/backup/lay-lai-truong.test.mjs` | Diễn tập đạt; 11 bài đạt ([số đo RTO](../../ops/backup/README.md)) |
| Migration | `node --test ops/migrate/migrate.test.mjs` | 15 bài đạt; **đã đóng băng 2026-12-25**, `check` nằm trong `pnpm kiem-tra` |
| PgBouncer | `node ops/pgbouncer/kiem.mjs` | 31 bài đạt qua PgBouncer ([cấu hình](../../ops/pgbouncer/README.md)) |

### Số đo tải (chỉ để tham khảo)

Máy trên, k6 chạy chung với PostgreSQL, OpenSearch, SeaweedFS và API; một trường, 50.000 biểu ghi, 60.000 bản in, 5.000 bạn đọc; gọi thẳng API và media-gateway. **Không dùng các số này để kết luận đạt hay không đạt SLO.**

| Kịch bản | Nhịp đặt | Kết quả | p95 |
|---|---|---|---|
| Mượn, trả | 21 giao dịch/giây trong 5 phút | Đủ nhịp, không lỗi | 20 ms |
| Mở trang đầu | 30 lượt/giây trong 5 phút | Đủ nhịp, không lỗi | 56 ms |
| Tìm kiếm | 900 câu/giây (đích) | **Không đạt nhịp**: 77% yêu cầu lỗi, k6 bỏ 102.315 lượt | 12 s |
| Tìm kiếm | 180 câu/giây, 1 phút | Không lỗi nhưng chỉ phục vụ được khoảng 136 câu/giây | 2,3 s |
| Trộn tuần đầu | khoảng 900 yêu cầu/giây (đích) | **Không đạt nhịp**: chỉ khoảng 343 yêu cầu/giây; 29% lượt gợi ý trống | tìm 15,6 s; mượn trả 7,5 s; trang đầu 18,9 s |
| Trộn tuần đầu | 20% đích (khoảng 180 yêu cầu/giây), 1 phút | Đạt mọi ngưỡng | tìm 103 ms; mượn trả 67 ms; trang đầu 156 ms |

Máy này bão hoà ở tìm kiếm trước tiên. `api.log` không có lỗi nào; theo mã, khi hàng chờ tìm kiếm đầy (16 câu đang chạy, 500 câu chờ) API trả 503, nên nhiều khả năng phần lỗi ở 900 câu/giây là 503 chủ động (k6 chưa ghi lại mã trạng thái để xác nhận). Muốn biết nhịp đích có đạt không phải đo trên hạ tầng thật, với máy sinh tải riêng.

Các bài của `ops/` chạy riêng bằng lệnh ở bảng, chưa nằm trong `pnpm kiem-tra`.

## Chưa làm

- Đo tải trên hạ tầng của trường; đi qua Next.js và proxy. Chưa kết luận được mục nào ở mục 6.2.
- `apps/sip-bridge` (cầu nối SIP2) chưa gắn đo đạc.
- Trace bắt đầu từ trình duyệt; xuất log qua OpenTelemetry; bộ thu, bảng điều khiển và cảnh báo.
- Kiểm trợ năng bằng người dùng trình đọc màn hình thật, màn hình điện thoại, chế độ tối, hộp thoại.
- pgBackRest, khôi phục SeaweedFS, OpenSearch, Vault.
- Kiểm thử xâm nhập do đơn vị ngoài.

Việc thấy được khi làm, thuộc phần khác:

- `tenancy.tenant.requests_per_s` chưa được mã nào dùng, nên chưa có giới hạn nhịp theo trường.
- `apps/web/src/features/muon-tra/account-section.tsx`: `aria-labelledby` của `<section>` trỏ vào chính nó, nên là `dang-muon`.
- `POST /v1/course-reserves/courses/:id/rematch` trả 200 rỗng cho học phần không tồn tại thay vì 404.
- CSDL chưa chặn hai trường cấu hình trùng cả `issuer` lẫn `client_id` (suy ra từ mã, chưa thử).
