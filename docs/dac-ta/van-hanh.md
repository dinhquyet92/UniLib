# Vận hành và chất lượng

Phần việc để đo và giữ các điều kiện qua cổng giai đoạn 1 ([mục 6.2 đến 6.4](../06-van-hanh-lo-trinh.md#62-mục-tiêu-dịch-vụ)). Không thêm bảng nghiệp vụ, vai trò hay tuyến API.

## 1. Đo đạc (OpenTelemetry)

- Package `packages/telemetry`. Bật bằng cách nạp trước khi chạy: `node --import @unilib/telemetry/register ...`, dùng chung cho API, worker, media-gateway và hai ứng dụng Next.js. Không sửa mã nghiệp vụ.
- **Mặc định tắt.** Chỉ bật khi có `OTEL_EXPORTER_OTLP_ENDPOINT` (biến chuẩn của OpenTelemetry).
- Một `traceId` đi từ cổng Next.js qua API tới câu lệnh SQL (header W3C `traceparent`). Trình duyệt chưa tự tạo trace: trace bắt đầu ở máy chủ đầu tiên nhận yêu cầu.
- **Chỉ xuất thuộc tính trong danh sách cho phép** (phương thức, mẫu đường dẫn, mã trạng thái, câu SQL có `$n`, tên CSDL, máy và cổng đích). Địa chỉ đầy đủ, chuỗi truy vấn, IP, user agent, giá trị tham số, nội dung lỗi đều bị bỏ. Đoạn đường dẫn là mã (UUID, số, mã sinh viên, mã vạch) bị thay bằng `{id}`. Danh sách cho phép chứ không phải danh sách cấm, để thư viện thêm thuộc tính mới thì mặc định không lọt ra.
- Metric: thời gian yêu cầu HTTP, cùng bộ thuộc tính trên.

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

- Cho tới lần cài đầu, lược đồ vẫn là `docs/database/schema/`. **Đóng băng** là một lệnh chạy ngay trước lần cài đầu, sau khi các thread khác đã gộp; người điều phối quyết thời điểm.
- Sau đóng băng: mỗi thay đổi là một tệp `NNNN-<tên>.sql`, chạy một lần, theo kiểu mở rộng rồi thu gọn. Tệp mở rộng không được xoá hay đổi tên gì; tệp thu gọn chạy riêng sau khi mọi máy đã lên bản mới.
- Mỗi tệp chạy trong một giao dịch có `lock_timeout`, sau đó tự gọi `tenancy.protect_all()` và từ chối nếu còn bảng chưa bảo vệ.

## 7. PgBouncer (`ops/pgbouncer/`)

- Chế độ `transaction`. `Database.transaction()` đặt trường bằng `set_config(..., true)` nên giá trị mất khi hết giao dịch. Phải kiểm bằng bài thử gọi chéo trường chạy **qua PgBouncer**, với số kết nối phía sau ít hơn số yêu cầu đồng thời.
- Ghi cấu hình đã kiểm, kể cả cách giữ `statement_timeout`.

## Đã làm

(cập nhật khi xong)

## Chưa làm

(cập nhật khi xong)
