# Biến môi trường

<!-- Tệp do scripts/sinh-bien-moi-truong.mjs sinh ra. Đừng sửa tay: sửa chú thích `/** */` ở mã hoặc scripts/bien-moi-truong.mo-ta.json rồi chạy lại. -->

Mỗi biến một dòng. "Dịch vụ" là ứng dụng có đọc biến đó (api và worker cùng ảnh). Mặc định chỉ ghi khi mã có giá trị dự phòng rõ ràng ở cùng dòng; biến không có mặc định mà thiếu thì dịch vụ báo lỗi hoặc tắt tính năng liên quan. Mọi biến chứa bí mật có thể đặt qua `<TÊN>_FILE` (xem [cài đặt](cai-dat.md)). Ảnh Docker còn từ chối khởi động khi `S3_ENDPOINT`, `CLAMD_HOST`, `API_URL`, `VALKEY_URL`, `DATABASE_URL`, `OPENSEARCH_URL` trỏ về máy này, trừ khi `ALLOW_HTTP=1`.

| Biến | Dịch vụ | Mặc định | Ý nghĩa |
|---|---|---|---|
| `ALLOW_HTTP` | admin; api, worker; media-gateway; web; cổng ops (mọi dịch vụ) | (không) | Chỉ cho máy phát triển và bài thử. Máy chủ thật luôn dùng https. |
| `API_URL` | admin; media-gateway; web; cổng ops (mọi dịch vụ) | `http://127.0.0.1:3001` | Địa chỉ nội bộ của API (ví dụ http://api:3000). Web, admin, media-gateway gọi API qua đây, kèm header Host của trường. Máy thật bắt buộc khai: ảnh Docker từ chối khởi động nếu trỏ về máy này. |
| `ASSISTANT_PROVIDER` | api, worker | (không) | Nhà cung cấp mô hình cho trợ lý AI (docs/dac-ta/assistant.md). Không đặt: trợ lý chạy chế độ không có mô hình. |
| `AUTH_FAILURE_KEY` | admin; api, worker; web | (không) | Khoá riêng để hai cổng Next báo đăng nhập hỏng (POST /v1/auth/failures). Không đặt: endpoint đóng. |
| `BULK_DIR` | api, worker | (không) | Thư mục gói xuất hàng loạt (đường dẫn tuyệt đối trên máy chạy worker, quyền 0700, ngoài thư mục web). Không đặt: chưa xuất gói được. |
| `CLAMD_HOST` | api, worker; cổng ops (mọi dịch vụ) | `127.0.0.1` | Máy chạy ClamAV (clamd) quét virus tệp nạp vào. Máy thật phải khai (ảnh Docker từ chối nếu trỏ về máy này). |
| `CLAMD_PORT` | api, worker; cổng ops (mọi dịch vụ) | `3310` | Cổng clamd. |
| `CSP_MODE` | admin; web | (không) | Chế độ Content-Security-Policy của web và admin: report (mặc định, chỉ báo cáo), enforce (chặn), off. |
| `DATABASE_CA_FILE` | api, worker | `null` | Tệp chứng chỉ CA của PostgreSQL, dùng khi DATABASE_TLS=verify và máy chủ dùng CA riêng của trường. |
| `DATABASE_POOL_MAX` | api, worker | (không) | Số kết nối tối đa của một tiến trình tới PostgreSQL. Máy yếu: API 10, worker 5. |
| `DATABASE_TLS` | api, worker | (không) | off: không mã hoá. verify: mã hoá và luôn kiểm chứng chỉ lẫn tên máy; không có mức "mã hoá mà không kiểm". |
| `DATABASE_URL` | api, worker; cổng ops (mọi dịch vụ) | (bắt buộc) | Chuỗi kết nối PostgreSQL của tiến trình. API dùng tài khoản thuộc unilib_app; worker và lệnh vận hành dùng tài khoản thuộc unilib_worker. Đặt qua DATABASE_URL_FILE để không lộ mật khẩu. |
| `FILE_PROCESSOR_CPUS` | api, worker | (không) | Số CPU tối đa cho mỗi container xử lý tệp (OCR, làm sạch PDF). |
| `FILE_PROCESSOR_IMAGE` | api, worker | (không) | Ảnh bộ xử lý tệp cách ly (OCR, làm sạch PDF). Không đặt: tệp có mã chạy bị từ chối, tệp quét không có lớp chữ. Bật cần worker gọi được docker (xem cài đặt, mục Bộ xử lý tệp). |
| `FILE_PROCESSOR_OCI_RUNTIME` | api, worker | `null` | Ví dụ runsc (gVisor) để cách ly thêm một lớp nhân; trống là runtime mặc định. |
| `FILE_PROCESSOR_RUNTIME` | api, worker | `docker` | docker hoặc podman, đường dẫn đầy đủ cũng được. |
| `HSTS` | api, worker | (không) | Bật khi Caddy không đặt Strict-Transport-Security (docs/dac-ta/api-cong-khai.md, mục 3.8). |
| `MEDIA_GATEWAY_KEY` | api, worker; media-gateway | (bắt buộc) | Khoá chung với media-gateway. Không đặt: không ai hỏi được quyền phát tệp. |
| `MEDIA_PORT` | api, worker | (không) | Cổng của cổng web, media-gateway và tên miền kho trên máy phát triển. Máy thật để trống, dùng 443. |
| `OCR_MAX_PAGES` | api, worker | (không) | Số trang tối đa OCR cho một tệp. |
| `OCR_TIMEOUT_MINUTES` | api, worker | (không) | Thời gian tối đa OCR một tệp, phút. |
| `OFFLINE_CACHE_MB` | api, worker | (không) | Mức lưu đệm mặc định và trần cho một máy, MB. |
| `OFFLINE_CACHE_MB_MAX` | api, worker | (không) | Trần dung lượng đệm đọc offline cho một máy, MB (docs/dac-ta/doc-offline.md). |
| `OFFLINE_CHANGES_PER_30_DAYS` | api, worker | (không) | Số lần gỡ máy tối đa trong 30 ngày. |
| `OFFLINE_IDLE_DAYS` | api, worker | (không) | Máy không mở chừng này ngày thì gỡ đăng ký. |
| `OFFLINE_MAX_DEVICES` | api, worker | (không) | Số máy còn hiệu lực tối đa của một bạn đọc. |
| `OFFLINE_RESET_WAIT_HOURS` | api, worker | (không) | Mất máy chính: chờ chừng này giờ thì mọi máy cũ bị thu hồi. |
| `OPENSEARCH_URL` | api, worker; cổng ops (mọi dịch vụ) | `null` | Không đặt: tìm kiếm chạy ở chế độ đơn giản trên PostgreSQL. |
| `OPS_ALLOW_LOOPBACK` | cổng ops (mọi dịch vụ) | `` | Danh sách tên biến (cách nhau dấu phẩy) được phép trỏ về máy này, cho tiến trình cùng pod. Dùng với @unilib/ops. |
| `OPS_BIND` | cổng ops (mọi dịch vụ) | `0.0.0.0` | Địa chỉ cổng ops lắng nghe. Mặc định 0.0.0.0 (trong container); đặt 127.0.0.1 khi chạy thẳng trên máy ảo. |
| `OPS_FILE_VARS` | cổng ops (mọi dịch vụ) | `` | Danh sách tên biến bí mật bổ sung có thể đặt qua <TÊN>_FILE (ngoài danh sách mặc định). |
| `OPS_PORT` | cổng ops (mọi dịch vụ) | `9100` | Cổng của cổng ops (/healthz, /readyz, /metrics), chỉ mạng nội bộ. |
| `OPS_SERVICE` | cổng ops (mọi dịch vụ) | (không) | Tên dịch vụ (api, worker, web, admin, media-gateway). Ảnh Docker đặt sẵn; có đặt thì @unilib/ops bật log JSON, cổng ops và kiểm cấu hình. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | mọi dịch vụ (OpenTelemetry) | (không) | Địa chỉ bộ thu OpenTelemetry. Không đặt: tắt đo đạc (docs/dac-ta/van-hanh.md). |
| `OTEL_LOGS_EXPORTER` | mọi dịch vụ (OpenTelemetry) | (không) | Cách xuất log OpenTelemetry (chuẩn OTel). |
| `OTEL_METRIC_EXPORT_INTERVAL` | mọi dịch vụ (OpenTelemetry) | (không) | Chu kỳ xuất số đo OpenTelemetry, mili giây (chuẩn OTel). |
| `OTEL_PROPAGATORS` | mọi dịch vụ (OpenTelemetry) | (không) | Chuẩn truyền ngữ cảnh vết (chuẩn OTel). |
| `OTEL_SEMCONV_STABILITY_OPT_IN` | mọi dịch vụ (OpenTelemetry) | (không) | Phiên bản quy ước đặt tên thuộc tính OTel (chuẩn OTel). |
| `OTEL_SERVICE_NAME` | mọi dịch vụ (OpenTelemetry) | (không) | Tên dịch vụ gắn vào vết và số đo OpenTelemetry (chuẩn OTel). |
| `PLATFORM_DATABASE_URL` | api, worker | (bắt buộc) | Chuỗi kết nối của lệnh unilib-admin: tài khoản thuộc unilib_platform, chỉ danh bạ trường, không đọc được dữ liệu nghiệp vụ. |
| `PORT` | api, worker; media-gateway | `3002` | Cổng nghe của dịch vụ (api, media-gateway, web, admin). |
| `RATE_LIMIT_SALT` | api, worker | `unilib-rate-limit` | Khoá băm IP và mã người trước khi vào Valkey. Đặt giá trị riêng ở máy thật. |
| `READ_BURST_PAGES` | api, worker | (không) | Tài liệu được bảo vệ: một người đọc quá số trang này của MỘT tài liệu trong 20 phút thì bị chặn (docs/dac-ta/bao-ve-noi-dung.md). |
| `READ_PAGES_PER_HOUR` | api, worker | (không) | Quá số trang này trong một giờ thì phát chậm lại, quá gấp đôi thì ngừng phát. |
| `RENDER_MAX_PAGES` | api, worker | (không) | Trần số trang dựng ảnh cho một tài liệu (docs/dac-ta/bao-ve-noi-dung.md, mục 4.3). Khoá bọc đọc từ secretsDir. |
| `REPO_PORT` | api, worker | (không) | Cổng của cổng web, media-gateway và tên miền kho trên máy phát triển. Máy thật để trống, dùng 443. |
| `S3_ADMIN_KEY` | api, worker | (bắt buộc) | Khoá quản trị kho tệp SeaweedFS, chỉ cho unilib-admin tenant create. Không đưa cho ứng dụng nào khác. |
| `S3_ADMIN_SECRET` | api, worker | (bắt buộc) | Bí mật đi kèm S3_ADMIN_KEY. Đặt qua S3_ADMIN_SECRET_FILE. |
| `S3_ENDPOINT` | api, worker; media-gateway; cổng ops (mọi dịch vụ) | `http://127.0.0.1:8333` | API chỉ ghi vào khu cách ly (khoá s3-upload); worker quét rồi cất vào kho (khoá s3-worker, clamd). |
| `SECRETS_DIR` | admin; api, worker; media-gateway; web | `/run/secrets/unilib` | Thư mục bí mật: khoá bọc nội dung, khoá S3, OIDC, webhook-key, mỗi trường một thư mục con. Quyền 0600, chỉ đọc với ứng dụng. |
| `SIP_PASSWORD` | sip-bridge | (không) | Mật khẩu của thiết bị cho công cụ thử SIP2 (simulator); cầu nối thật đọc cấu hình JSON. |
| `SIS_DROP_DIR` | api, worker | `null` | Thư mục nhận tệp CSV của Quản lý đào tạo, mỗi trường một thư mục con (docs/dac-ta/sis.md). Không đặt: chỉ nhập bằng tay. |
| `STEP_UP` | api, worker | (không) | on: thao tác nhạy cảm đòi đăng nhập lại trong 15 phút (claim auth_time). Bật sau khi xác minh WSO2 đưa claim này vào access token. |
| `TRUSTED_PROXIES` | api, worker | `` | Địa chỉ proxy và cổng web, cách nhau bằng dấu phẩy. Trống: không tin X-Forwarded-For của ai. |
| `VALKEY_URL` | admin; api, worker; web | `redis://127.0.0.1:6379` | Bộ đếm giới hạn tốc độ dùng chung giữa các instance. Không đặt: mỗi instance đếm riêng (docs/dac-ta/api-cong-khai.md, mục 3.4). |
| `WEB_PORT` | api, worker | (không) | Cổng của cổng web, media-gateway và tên miền kho trên máy phát triển. Máy thật để trống, dùng 443. |
