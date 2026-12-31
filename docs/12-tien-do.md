# 12. Tiến độ và việc tiếp theo

Cập nhật: 31/12/2026, khi đưa `develop` (đến PR #67) vào `main`. Tệp này là bảng tóm tắt, do người điều phối cập nhật khi gộp `develop` vào `main`; nhánh tính năng không sửa ([quy trình](quy-trinh-song-song.md)). Chi tiết "đã làm, chưa làm" nằm ở tài liệu của từng phần.

**Đang ở đâu:** phần mềm của giai đoạn 1 đến 3 đã viết xong và kiểm bằng dữ liệu giả: kho số, tìm kiếm, đọc online, LMS, luận văn, học liệu, mượn trả (kể cả liên cơ sở, mất mạng, trạm tự mượn, kiểm kê), thông báo và webhook, không nợ cho phần mềm đào tạo, thu phí bằng VietQR, mua bổ sung, thống kê kiểm định, trợ lý AI. Lược đồ CSDL **đã đóng băng** (25/12/2026): đổi `docs/database/schema/` phải kèm migration ([cách làm](database/migrations/README.md)). Chưa cài ở trường nào; mọi tích hợp với hệ thống thật của trường (WSO2, phần mềm đào tạo, ngân hàng, thiết bị SIP2/RFID, mail server, mô hình AI) chưa thử. Từ 27/12 đến 29/12 đã gộp thêm bảo vệ nội dung số, đọc offline và các đợt của [plan hoàn thiện](ke-hoach/hoan-thien.md) (A đến F, giao diện G0 đến G2); nhiều tính năng mới nằm sau cờ theo trường, mặc định tắt, nhất là đợt E chờ pháp chế duyệt. Giai đoạn 4 (liên trường, di động) chưa có đặc tả viết ra, chờ có trường dùng thật.

**Bắt đầu từ đâu:** đọc [quy trình làm song song](quy-trinh-song-song.md), [kế hoạch](ke-hoach/giai-doan-2-4.md) và tài liệu của phần định sửa; tách nhánh từ `develop` mới nhất. Tài liệu từng tính năng mới ở `docs/dac-ta/`.

**Kiểm tra:** `pnpm kiem-tra`, kết quả ghi ở từng pull request; trước pull request từ `develop` vào `main` chạy thêm `pnpm kiem-tra --day-du`. Nếu bước trọn luồng báo SeaweedFS hết chỗ tạo vùng chứa, `docker compose rm -sfv seaweedfs` rồi `docker compose up -d --wait`. Bài của công cụ migration và lấy lại một trường chạy trong `--day-du`; các bài khác của `ops/` (sao lưu, PgBouncer, đo vết) vẫn chạy riêng khi đổi mã hay lược đồ ([tài liệu vận hành](dac-ta/van-hanh.md)).

| Giai đoạn | Trạng thái | Còn lại |
|---|---|---|
| 1. Kho số, tìm kiếm, đọc online, LMS, luận văn, học liệu | Phần mềm xong, tồn đọng đã xử lý ([ton-dong-gd1](dac-ta/ton-dong-gd1.md)) | Một khoa dùng thật 4 tuần; mục 12.2 |
| 2A. Mượn trả bản in | Xong, gồm liên cơ sở ([circulation-nang-cao](dac-ta/circulation-nang-cao.md)) | Quy chế thật của trường |
| Nền làm song song | Xong ([quy trình](quy-trinh-song-song.md)) | |
| 2B. Sự kiện, thông báo, không nợ, thanh toán, đặt phòng và ghi chú | Xong ([events](dac-ta/events.md), [notification](dac-ta/notification.md), [sis](dac-ta/sis.md), [payment](dac-ta/payment.md), [phong-ghi-chu](dac-ta/phong-ghi-chu.md)) | Thử với SMTP, ngân hàng, phần mềm đào tạo thật |
| 2C. SIP2, tự mượn, kiểm kê, mất mạng | Xong phần mềm ([inventory](dac-ta/inventory.md), [offline-desk](dac-ta/offline-desk.md)) | Thử với thiết bị thật |
| 3. Mua bổ sung, thống kê kiểm định, trợ lý AI | Xong ([acquisition](dac-ta/acquisition.md), [eresource](dac-ta/eresource.md), [analytics](dac-ta/analytics.md), [assistant](dac-ta/assistant.md)) | Thử với mô hình AI thật |
| Vận hành | Đo đạc, tải, sao lưu, migration, PgBouncer đã có công cụ ([van-hanh](dac-ta/van-hanh.md)) | Cài thật, đo trên máy chủ thật |
| Bảo vệ nội dung số, đọc offline | Xong ([bao-ve-noi-dung](dac-ta/bao-ve-noi-dung.md), [doc-offline](dac-ta/doc-offline.md)); đọc offline sau cờ `offline_reading` | Thử Safari, iOS, Firefox thật; WSO2 thật cho bước xác thực thiết bị |
| Hoàn thiện thành thư viện số tiêu chuẩn: đợt A đến F, giao diện G0 đến G2 | Xong phần mềm ([plan](ke-hoach/hoan-thien.md)); nhiều phần sau cờ mặc định tắt | Pháp chế duyệt đợt E; thử OpenAIRE, Scholar, EZproxy, máy in nhãn, thiết bị SIP2 thật; mục "Chưa làm" của từng đặc tả |
| 4. Liên trường, di động | Chưa làm, đặc tả chưa viết | T14: mở khi có trường thứ hai hoặc nhu cầu thật |

## 12.1. Đã làm

| Phần | Mã | Mô tả và giới hạn |
|---|---|---|
| Nhiều trường, nhận diện riêng | `apps/api/src/tenancy`, `modules/brand` | [Tài liệu 9](09-nhieu-truong.md) |
| Đăng nhập OpenID Connect theo trường | `apps/api/src/auth`, `packages/auth` | [Mục 4.2](04-tich-hop.md). Đã thử với WSO2 7.1 trên máy phát triển |
| Tìm kiếm có và không dấu, trang tài liệu | `modules/discovery`, `apps/web` | [Tài liệu 1](01-kien-truc.md) |
| Biên mục, bản in, MARC 21, SRU | `modules/catalog`, `apps/admin` | [Biên mục: phần đã làm](02-chuc-nang.md#biên-mục-phần-đã-làm) |
| Trình đọc PDF, mượn số, watermark | `modules/access`, `apps/media-gateway`, `apps/web` | [Mục 5.3](05-bao-mat.md#53-bảo-vệ-nội-dung-số) |
| Thủ thư tải PDF, đặt quyền đọc | `modules/repository`, `apps/admin` | [Bản đọc online: phần đã làm](02-chuc-nang.md#bản-đọc-online-phần-đã-làm) |
| Nhật ký theo tháng, xuất và xoá một trường | `tenancy/audit-partitions.ts`, `export.ts` | [Tài liệu 11](11-ra-soat-schema.md) |
| Giao diện DSpace và OAI-PMH cho LMS, cấp handle khi công bố, tải tệp mở | `modules/integration`, `modules/catalog/handles.ts`, `apps/media-gateway`, `apps/web` | [Tài liệu 8](08-tuong-thich-dspace.md) |
| `/.well-known/unilib` | `modules/integration` | [Tài liệu 10](10-lien-thong-he-sinh-thai.md) |
| Gợi ý khi gõ, lọc theo khoa, trích dẫn APA, BibTeX, RIS | `modules/discovery`, `modules/catalog/citation.ts`, `apps/web` | [Mục 17.1 đến 17.3](17-tim-kiem-nhap-lieu.md). Chưa có MLA, Chicago, IEEE; luận văn chưa ghi cấp bậc, bài báo chưa có tên tạp chí |
| Nhập bảng tính Excel/CSV kèm ZIP PDF | `modules/catalog/sheet-importer.ts`, `apps/admin` | [Mục 17.4](17-tim-kiem-nhap-lieu.md#174-nhập-hàng-loạt-excelcsv-kèm-zip). ZIP mở trong trình duyệt, gửi từng PDF qua đường tải sẵn có |
| Nhận diện, danh mục khoa cho quản trị trường | `modules/settings`, `apps/admin` | [Mục 17.5](17-tim-kiem-nhap-lieu.md#175-nhận-diện-trường), vai trò `tenant_admin`. Chưa tải logo, ảnh trang chủ |
| Bộ sưu tập; khoa và bộ sưu tập của biểu ghi | `modules/catalog/collections.ts`, `apps/admin` | [Mục 17.6](17-tim-kiem-nhap-lieu.md#176-bộ-sưu-tập) |
| Nộp và duyệt luận văn: sinh viên nộp, GVHD và thủ thư kho số duyệt, công bố | `modules/repository/submissions*.ts`, `apps/web/.../tai-khoan/luan-van`, `apps/admin/.../luan-van` | [Tài liệu 13](13-nop-duyet-luan-van.md); chưa xem trước toàn văn khi duyệt, chưa gửi email |
| Tự gỡ phân vùng nhật ký quá 24 tháng; hạn mức dung lượng theo trường | `tenancy/audit-partitions.ts`, `modules/repository/uploads.ts` | [Mục 18.1, 18.2](18-viec-nho-con-no.md) |
| Tài khoản chưa khớp mã sinh viên (vai trò `patron_records`) | `modules/accounts`, `apps/admin/.../tai-khoan-chua-khop` | [Mục 18.3](18-viec-nho-con-no.md#183-tài-khoản-chưa-khớp-mã-sinh-viên) |
| Phân quyền và cấu hình đăng nhập cho quản trị trường | `modules/tenant-admin`, `apps/admin/.../cau-hinh` | [Mục 18.4](18-viec-nho-con-no.md#184-phân-quyền-và-cấu-hình-đăng-nhập-cho-quản-trị-trường). Chưa có báo qua email |
| Mượn trả bản in, đặt trước, phí, xác nhận không nợ (giai đoạn 2) | `modules/circulation`, `apps/admin/src/app/quay`, `apps/web/src/app/tai-khoan` | [Tài liệu 14](14-muon-tra.md). Luật mượn mặc định là giả định, chưa có quy chế của trường. Chưa có API không nợ cho Quản lý đào tạo, cổng thanh toán, thông báo ([mục 14.9](14-muon-tra.md#149-đã-làm-và-chưa-làm)) |
| OCR tiếng Việt, làm sạch PDF trong container không mạng, tìm trong toàn văn (kết quả tìm và trình đọc) | `apps/file-processor`, `modules/repository`, `modules/fulltext`, `apps/web` | [Tài liệu 16](16-ocr-toan-van.md). Tài liệu vào kho trước đó chưa được xử lý lại |
| Học liệu theo học phần: nhập học phần, lớp, danh sách lớp và đề cương bằng CSV; đối chiếu với kho; cảnh báo thiếu bản; "Học liệu của tôi" | `modules/course`, `apps/admin` (`/hoc-lieu`), `apps/web` (`/hoc-lieu`) | [Tài liệu 15](15-hoc-lieu-hoc-phan.md). Chưa có: giảng viên tự sắp danh mục, mức sử dụng, webhook cho LMS, đồng bộ qua API |
| Sự kiện, cờ tính năng, thông báo email, webhook | `modules/events`, `modules/notification`, `packages/contracts`, `apps/admin` (`/thong-bao`, `/webhook`) | [events](dac-ta/events.md), [notification](dac-ta/notification.md). Chưa có nút gửi thư thử, Zalo, web push; chưa thử SMTP thật |
| Mượn trả nâng cao: liên cơ sở, cổng `LoanPort`, `ClearancePort`, `LedgerPort` | `modules/circulation` | [circulation-nang-cao](dac-ta/circulation-nang-cao.md). Chưa in phiếu liên cơ sở |
| Token máy, API không nợ, đồng bộ người học và lớp từ phần mềm đào tạo (CSV, cầu dao, duyệt) | `modules/sis`, `auth/`, `apps/admin` (`/dao-tao`) | [sis](dac-ta/sis.md). `ApiFeed` chờ tài liệu API của nhà trường |
| Thu phí bằng VietQR, đối soát sao kê | `modules/payment`, `apps/admin` (`/thu-phi`), `apps/web/.../tai-khoan` | [payment](dac-ta/payment.md). Chưa quét bằng ứng dụng ngân hàng, chưa có cổng thanh toán |
| Đặt phòng, ghi chú trong trình đọc, tủ sách | `modules/space`, `modules/engagement`, `apps/web` (`/phong`), `apps/admin` (`/phong`) | [phong-ghi-chu](dac-ta/phong-ghi-chu.md). Luật phòng là giả định |
| Mua bổ sung, cơ sở dữ liệu mua | `modules/acquisition`, `modules/eresource`, `apps/admin` (`/bo-sung`, `/csdl-mua`) | [acquisition](dac-ta/acquisition.md), [eresource](dac-ta/eresource.md) |
| Thống kê, báo cáo kiểm định, COUNTER | `modules/analytics`, `apps/admin` (`/thong-ke`) | [analytics](dac-ta/analytics.md). Chưa đếm lượt tải, lượt xem cho COUNTER |
| Cầu nối SIP2, trạm tự mượn, kiểm kê | `apps/sip-bridge`, `modules/self-service`, `modules/inventory`, `apps/admin` (`/tu-phuc-vu`, `/kiem-ke`) | [inventory](dac-ta/inventory.md). Chưa thử thiết bị SIP2, RFID thật |
| Quầy mượn trả khi mất mạng | `apps/admin/src/lib/offline`, `modules/circulation/offline.ts` | [offline-desk](dac-ta/offline-desk.md). Chưa gia hạn, thu phí khi mất mạng |
| Trợ lý AI: hỏi đáp trên học liệu, trợ lý biên mục, lọc quyền trước truy xuất | `modules/assistant`, `packages/ai-eval`, `apps/web` (`/tro-ly`), `apps/admin` (`/tro-ly-bien-muc`) | [assistant](dac-ta/assistant.md), [assistant-ung-dung](dac-ta/assistant-ung-dung.md). Mới thử với mô hình giả |
| Đo đạc, tải, sao lưu, migration, PgBouncer; lược đồ đóng băng | `ops/`, `tests/`, `packages/telemetry`, `docs/database/migrations` | [van-hanh](dac-ta/van-hanh.md) |
| Phát ảnh trang mã hoá cho tài liệu được bảo vệ, khoá theo từng tài liệu | `apps/file-processor`, `modules/repository/page-render.ts`, `apps/media-gateway`, `apps/web` | [bao-ve-noi-dung](dac-ta/bao-ve-noi-dung.md) |
| Đọc offline: đệm mã hoá theo thiết bị | `modules/access`, `apps/media-gateway`, `apps/web/src/lib/offline` | [doc-offline](dac-ta/doc-offline.md). Cờ `offline_reading` mặc định tắt |
| Giao diện dùng chung (G0 đến G2): gói `@unilib/ui`, token, menu gom nhóm, mẫu trang; tiếng Anh cho cổng bạn đọc (`/en`) | `packages/ui`, `apps/admin`, `apps/web/src/i18n` | [giao-dien-thong-nhat](dac-ta/giao-dien-thong-nhat.md) |
| Đợt A, kho tài liệu chuẩn: duyệt kho, facets, giấy phép, `oai_openaire`, sitemap, RSS, Highwire, yêu cầu bản sao | `modules/repo-*`, `modules/copy-request`, `modules/integration`, `apps/web` | [repo-chuan](dac-ta/repo-chuan.md) và ba tệp `repo-chuan-*` |
| Đợt B, bảo quản và thống kê: kiểm toàn vẹn tệp, lượt dùng COUNTER, SUSHI, sửa và nhập/xuất hàng loạt | `modules/preservation`, `modules/analytics`, `modules/bulk-edit`, `modules/bulk-transfer`, `apps/admin` | [bao-quan-thong-ke](dac-ta/bao-quan-thong-ke.md). Cờ `preservation`, `sushi` |
| Đợt C, cài đặt: Dockerfile, compose cho máy ảo 8 GB, `unilib-admin`, runbook, bảng biến môi trường, OCR bằng worker ngoài container | `ops/cai-dat`, `packages/ops`, `apps/api/src/van-hanh` | [cai-dat-van-hanh](dac-ta/cai-dat-van-hanh.md), [cài đặt](van-hanh/cai-dat.md). Chưa có alert, dashboard |
| Đợt D, API công khai: lỗi RFC 9457, OpenAPI và SDK, giới hạn tốc độ, token máy, nhật ký thao tác, SIP2 chặn thẻ và thu phí | `modules/openapi`, `modules/rate-limit`, `modules/public-api`, `modules/audit` | [api-cong-khai](dac-ta/api-cong-khai.md). Giới hạn tốc độ mặc định chỉ đo |
| Đợt E, pháp lý Việt Nam: Dữ liệu của tôi, xoá và ẩn danh, hạn chế công bố luận văn, duyệt theo khoa, báo cáo theo thông tư, gói gửi Thư viện Quốc gia | `modules/privacy`, `modules/compliance` | [phap-ly-vn](dac-ta/phap-ly-vn.md). Cờ mặc định tắt, chờ pháp chế duyệt |
| Đợt F1 và F2: tạp chí định kỳ, nhà cung cấp, quỹ, hoá đơn, đề nghị mua; liên thư viện, in nhãn, authority, hợp đồng CSDL | `modules/serial`, `modules/invoice`, `modules/suggestion`, `modules/ill`, `modules/label`, `modules/catalog/authority`, `modules/eresource/erm.module.ts` | [serials-bo-sung](dac-ta/serials-bo-sung.md), [ill-nhan-authority](dac-ta/ill-nhan-authority.md) |

## 12.2. Chưa làm, theo thứ tự đề xuất

Thứ tự và cách chia ở [kế hoạch giai đoạn 2 đến 4](ke-hoach/giai-doan-2-4.md). Còn lại của giai đoạn 1:

- **Học liệu theo học phần** ([tài liệu 15](15-hoc-lieu-hoc-phan.md)): giảng viên tự sắp theo tuần trên cổng bạn đọc, mức sử dụng dạng tổng hợp, webhook `readinglist.updated`, bộ đọc API thay cho CSV khi Quản lý đào tạo có API.
- **OCR** ([tài liệu 16](16-ocr-toan-van.md)): lệnh xử lý lại tài liệu đã vào kho trước khi có OCR.

Từ các phần mới (chi tiết ở mục "Chưa làm" của từng tài liệu trong `docs/dac-ta/`):

- Trợ lý AI: nhà cung cấp mô hình thật, vector cho toàn bộ biểu ghi, bộ đánh giá do thủ thư gán nhãn.
- Thống kê: SUSHI client cho cơ sở dữ liệu mua, đăng ký COUNTER Registry ([bao-quan-thong-ke](dac-ta/bao-quan-thong-ke.md)).
- SIP2 và tự mượn: PIN bạn đọc, lệnh SIP2 15 và 65 (chờ tài liệu của hãng máy), màn hình gắn thẻ RFID, đóng gói cầu nối để cài.
- Đồng bộ đào tạo: `ApiFeed` khi có tài liệu API; giới hạn tốc độ `requests_per_s`; báo cho `sis_admin` khi một lần đồng bộ bị chặn.
- Đặt phòng: thư nhắc lịch, đóng phòng theo lịch nghỉ, tự đánh dấu không đến.
- Thanh toán: đọc sao kê `.xlsx`, tự lấy sao kê qua API ngân hàng, thư báo đã ghi nhận tiền.
- Liên trường và ứng dụng di động (giai đoạn 4): chưa có đặc tả; viết khi có trường thứ hai.
- Điểm schema cũ ở [mục 11.5](11-ra-soat-schema.md#115-trạng-thái-xử-lý): khoá dòng đếm handle (chưa đổi cấu trúc) và `worker_slots` (chưa dùng).

Việc nhỏ còn nợ:

- Tải logo, biểu tượng trình duyệt và ảnh trang chủ ở màn hình nhận diện (cần chuyển SVG sang PNG sau khi quét, [mục 9.4](09-nhieu-truong.md#94-nhận-diện-thương-hiệu)).
- Chưa có hạn mức gọi riêng cho IP của LMS, đặt ở hạ tầng khi có IP.
- Tài liệu cũ cần rà theo [plan hoàn thiện, mục 9](ke-hoach/hoan-thien.md#9-việc-cho-người-điều-phối-khi-gộp): `docs/05-bao-mat.md` và `docs/dac-ta/analytics.md` còn dẫn TT 01/2024; `docs/03-du-lieu.md` mục 3.4 nói lượt mượn số được ẩn danh nhưng mã chưa làm; ghi mục 3 của plan vào [chia thread](ke-hoach/chia-thread.md).
- Luận văn: GVHD và thủ thư chưa mở được toàn văn khi duyệt; chưa có email báo đổi trạng thái; loại nhận nộp (`repository.submission_target`) phải thêm bằng SQL ([mục 13.8](13-nop-duyet-luan-van.md#138-chưa-làm)).

## 12.3. Chưa thử với hệ thống thật

- WSO2 của trường, nhất là giá trị `amr` của bước xác thực thứ hai.
- WSO2 của trường có gửi `name`, `email` trong ID token không (để thủ thư nhận ra người ở màn hình tài khoản chưa khớp); đổi cấu hình đăng nhập trên màn hình với WSO2 thật.
- LMS thật: mới thử bằng một bộ gọi viết theo tài liệu của nhóm LMS. XML của OAI-PMH chưa kiểm theo XSD của chuẩn.
- Máy chủ SRU thật; trình đọc trên Safari và điện thoại thật.
- OCR với bản quét thật của trường (đo tỉ lệ chữ đúng, thời gian mỗi trang), bộ xử lý chạy bằng Podman không root hay gVisor, chỉ mục trang cỡ 30 triệu trang ([mục 16.12](16-ocr-toan-van.md#1612-chưa-làm)).
- Thiết bị SIP2, đầu đọc RFID, camera điện thoại; WSO2 cấp token cho trạm tự mượn và cho phần mềm đào tạo.
- Ngân hàng: quét VietQR bằng ứng dụng thật, sao kê thật; cổng VNPay hay SePay chưa nối.
- Mail server (SMTP) thật; webhook tới LMS thật.
- Mô hình AI thật: chất lượng tiếng Việt, chi phí, độ trễ; mới thử bằng bản giả.
- Mạng thật của trường cho quầy mất mạng; Firefox, Safari.
- Cụm SeaweedFS nhiều máy ([danh sách](07-luu-tru-seaweedfs.md)), PgBouncer, tải của tuần đầu học kỳ.

## 12.4. Chờ người dùng hoặc nhà trường

| Việc | Chặn gì |
|---|---|
| API của Quản lý đào tạo, quy ước ORM đang dùng | Đồng bộ người học, học phần tự động; hiện nhập bằng CSV |
| Mẫu tệp CSV thật của phòng đào tạo, ngưỡng bản trên 1.000 người học, có tách vai trò `course_reserves` không ([mục 15.12](15-hoc-lieu-hoc-phan.md#1512-giả-định-chờ-nhà-trường-xác-nhận)) | Chỉ việc chạy thật |
| IP máy chủ LMS, gửi riêng cho hạ tầng, **không ghi vào kho mã** | Chỉ việc chạy thật |
| Tiền tố handle thật và ai đứng tên đăng ký | OAI-PMH và liên kết cố định; phần còn lại của LMS không cần |
| Người quản trị WSO2 khoá việc tự sửa mã sinh viên | Chỉ việc chạy thật |
| Thời hạn giữ nhật ký kiểm toán (đề xuất 24 tháng), có tách vai trò quản lý tài khoản bạn đọc không ([mục 18](18-viec-nho-con-no.md)) | Chỉ việc chạy thật |
| Danh mục sách hiện có, số trường dự kiến, các câu còn lại ở [mục 6.7](06-van-hanh-lo-trinh.md#67-cần-nhà-trường-trả-lời) và [10.12](10-lien-thong-he-sinh-thai.md#1012-câu-hỏi-cần-nhà-trường-trả-lời) | Nhập dữ liệu, quy mô máy chủ |
| Quy chế mượn: số cuốn, số ngày, mức phạt, số ngày giữ sách, nợ bao nhiêu thì chặn; ai được miễn giảm; số biên lai do đâu cấp | Mượn trả chạy thật; hiện dùng luật mặc định đề xuất ([mục 14.2](14-muon-tra.md#142-luật-mượn)) |
| Tên claim mã sinh viên trong WSO2, cột CSV người học, cách xử lý người bảo lưu và tốt nghiệp, token phần mềm đào tạo xin từ WSO2 ([sis](dac-ta/sis.md)) | Đồng bộ đào tạo và không nợ chạy thật |
| Chính sách mượn và luật phòng (phòng mở 7 đến 21 giờ, tối đa 120 phút, đặt trước 14 ngày, 3 lượt mỗi người), giờ yên lặng thông báo, thời hạn giữ nhật ký tìm kiếm | Đang là giả định chưa ai xác nhận |
| Ngưỡng thống kê kiểm định (50 trên 1.000 giáo trình, 20 trên 1.000 bắt buộc, 12 tháng không dùng) | Báo cáo kiểm định chạy thật ([analytics](dac-ta/analytics.md)) |
| Chọn nhà cung cấp mô hình AI, xin đồng ý của tác giả luận văn cho việc dùng AI | Bật trợ lý AI ([assistant](dac-ta/assistant.md)) |
| Thanh toán hoặc hạn mức GitHub Actions | CI từng không khởi động được (đã chạy lại từ 24/12) nên vẫn quy ước tự chạy `pnpm kiem-tra` ở máy trước khi mở PR. Kho private tính phút: `ci.yml` đã bớt chạy thừa (không chạy lại khi push vào `develop`, bỏ qua job nặng khi pull request chỉ đổi tài liệu `.md`, schema chỉ chạy khi đổi `docs/database`), vẫn chạy đủ khi đẩy vào `main` |
| Lời thoả thuận bản quyền chính thức khi nộp luận văn; luận văn có cần GVHD duyệt cho mọi bậc không; cấp duyệt theo khoa | Nộp luận văn chạy thật ([giả định ở mục 13.2, 13.6](13-nop-duyet-luan-van.md)) |

## 12.5. Ở ngoài kho mã

- Màn hình mượn trả, ảnh chụp từ bài thử trình duyệt: [Màn hình mượn trả UniLib](https://claude.ai/artifact/LpDe7eyfMakHHrKidu1XFK). Chỉ chủ tài khoản mở được.
- Ảnh chụp màn hình OCR và tìm trong toàn văn: [Giao diện OCR và tìm trong toàn văn](https://claude.ai/artifact/FdHjTV1r4THBMyEi2groFM). Chỉ chủ tài khoản mở được.
- Bản vẽ 8 màn hình: [Giao diện UniLib](https://claude.ai/artifact/Ea5DSCrvfojH6scymugaUK). Chỉ chủ tài khoản mở được; mã trong `apps/web` và `apps/admin` đã theo phong cách này.
- [PR 6](https://github.com/dinhquyet92/UniLib/pull/6) đã đóng, không merge, vì trùng với [PR 7](https://github.com/dinhquyet92/UniLib/pull/7).
