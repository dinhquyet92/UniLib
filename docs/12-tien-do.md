# 12. Tiến độ và việc tiếp theo

Cập nhật: 24/12/2026, sau khi làm xong nộp và duyệt luận văn (nhánh `claude/nop-duyet-luan-van`). Ai làm xong một phần thì sửa tài liệu này trong cùng commit.

**Đang ở đâu:** giữa giai đoạn 1 của [lộ trình](06-van-hanh-lo-trinh.md#65-lộ-trình). Thủ thư nhập sách, tải PDF, đặt quyền đọc; bạn đọc tìm thấy và đọc online; LMS tìm và mở được tài liệu qua giao diện kiểu DSpace. Chưa cài ở trường nào, mới thử bằng dữ liệu giả.

**Bắt đầu từ đâu:** tách nhánh từ `develop` mới nhất ([quy trình](../AGENTS.md#git)). Mọi phần ở mục 12.1 đã có trong `develop`; không còn việc nào dở dang ở nhánh khác.

Lần kiểm tra đầy đủ gần nhất, chạy trên máy phát triển, nhánh học liệu theo học phần sau khi gộp develop có mọi nhánh khác (24/12/2026): `pnpm typecheck`, `pnpm build` đạt; 340 bài thử đạt (auth 22, media-gateway 34, api 284); `verify.sql` 149 kiểm tra đạt; `scripts/thu-chay.sh` đạt mọi bước, gồm học liệu, mượn trả, luận văn, OCR và tiện ích tìm kiếm.

**Lược đồ đổi ở nhánh này** (thêm cuối `schema.sql`): bảng `iam.org_unit`, cột `catalog.instance.org_unit`, cột `catalog.marc_import.format`, trigger chặn bộ sưu tập lặp vòng. Chỉ mục OpenSearch lên `INDEX_SCHEMA = 3` (thêm `orgUnit`); worker tự dựng lại.

Trên nhánh nộp luận văn, sau khi gộp `develop` có việc nhỏ còn nợ: 272 bài thử và 121 kiểm tra CSDL đạt. `scripts/thu-chay.sh` chưa chạy lại vì máy làm việc không có Chrome; bài thử trình duyệt `apps/admin/test/luan-van.mjs` chưa từng chạy. Luồng nộp, duyệt, công bố đã chạy thật qua cầu nối của cổng web và quản trị, không có trình duyệt.

## 12.1. Đã làm

| Phần | Mã | Mô tả và giới hạn |
|---|---|---|
| Nhiều trường, nhận diện riêng | `apps/api/src/tenancy`, `modules/brand` | [Tài liệu 9](09-nhieu-truong.md) |
| Đăng nhập OpenID Connect theo trường | `apps/api/src/auth`, `packages/auth` | [Mục 4.2](04-tich-hop.md). Đã thử với WSO2 7.1 trên máy phát triển |
| Tìm kiếm có và không dấu, trang tài liệu | `modules/discovery`, `apps/web` | [Tài liệu 1](01-kien-truc.md) |
| Biên mục, bản in, MARC 21, SRU | `modules/catalog`, `apps/admin` | [Biên mục: phần đã làm](02-chuc-nang.md#biên-mục-phần-đã-làm) |
| Trình đọc PDF, mượn số, watermark | `modules/access`, `apps/media-gateway`, `apps/web` | [Mục 5.3](05-bao-mat.md#53-bảo-vệ-nội-dung-số) |
| Thủ thư tải PDF, đặt quyền đọc | `modules/repository`, `apps/admin` | [Bản đọc online: phần đã làm](02-chuc-nang.md#bản-đọc-online-phần-đã-làm) |
| Nhật ký theo tháng, xuất và xoá một trường | `worker.ts`, `export.ts` | [Tài liệu 11](11-ra-soat-schema.md) |
| Giao diện DSpace và OAI-PMH cho LMS, cấp handle khi công bố, tải tệp mở | `modules/integration`, `modules/catalog/handles.ts`, `apps/media-gateway`, `apps/web` | [Tài liệu 8](08-tuong-thich-dspace.md) |
| `/.well-known/unilib` | `modules/integration` | [Tài liệu 10](10-lien-thong-he-sinh-thai.md) |
| Gợi ý khi gõ, lọc theo khoa, trích dẫn APA, BibTeX, RIS | `modules/discovery`, `modules/catalog/citation.ts`, `apps/web` | [Mục 17.1 đến 17.3](17-tim-kiem-nhap-lieu.md). Chưa có MLA, Chicago, IEEE; luận văn chưa ghi cấp bậc, bài báo chưa có tên tạp chí |
| Nhập bảng tính Excel/CSV kèm ZIP PDF | `modules/catalog/sheet-importer.ts`, `apps/admin` | [Mục 17.4](17-tim-kiem-nhap-lieu.md#174-nhập-hàng-loạt-excelcsv-kèm-zip). ZIP mở trong trình duyệt, gửi từng PDF qua đường tải sẵn có |
| Nhận diện, danh mục khoa cho quản trị trường | `modules/settings`, `apps/admin` | [Mục 17.5](17-tim-kiem-nhap-lieu.md#175-nhận-diện-trường), vai trò `tenant_admin`. Chưa tải logo, ảnh trang chủ |
| Bộ sưu tập; khoa và bộ sưu tập của biểu ghi | `modules/catalog/collections.ts`, `apps/admin` | [Mục 17.6](17-tim-kiem-nhap-lieu.md#176-bộ-sưu-tập) |
| Nộp và duyệt luận văn: sinh viên nộp, GVHD và thủ thư kho số duyệt, công bố | `modules/repository/submissions*.ts`, `apps/web/.../tai-khoan/luan-van`, `apps/admin/.../luan-van` | [Tài liệu 13](13-nop-duyet-luan-van.md); chưa xem trước toàn văn khi duyệt, chưa gửi email |
| Tự gỡ phân vùng nhật ký quá 24 tháng; hạn mức dung lượng theo trường | `worker.ts`, `modules/repository/uploads.ts` | [Mục 18.1, 18.2](18-viec-nho-con-no.md) |
| Tài khoản chưa khớp mã sinh viên (vai trò `patron_records`) | `modules/accounts`, `apps/admin/.../tai-khoan-chua-khop` | [Mục 18.3](18-viec-nho-con-no.md#183-tài-khoản-chưa-khớp-mã-sinh-viên) |
| Phân quyền và cấu hình đăng nhập cho quản trị trường | `modules/tenant-admin`, `apps/admin/.../cau-hinh` | [Mục 18.4](18-viec-nho-con-no.md#184-phân-quyền-và-cấu-hình-đăng-nhập-cho-quản-trị-trường). Chưa có báo qua email |
| Mượn trả bản in, đặt trước, phí, xác nhận không nợ (giai đoạn 2) | `modules/circulation`, `apps/admin/src/app/quay`, `apps/web/src/app/tai-khoan` | [Tài liệu 14](14-muon-tra.md). Luật mượn mặc định là giả định, chưa có quy chế của trường. Chưa có API không nợ cho Quản lý đào tạo, cổng thanh toán, thông báo ([mục 14.9](14-muon-tra.md#149-đã-làm-và-chưa-làm)) |
| OCR tiếng Việt, làm sạch PDF trong container không mạng, tìm trong toàn văn (kết quả tìm và trình đọc) | `apps/file-processor`, `modules/repository`, `modules/fulltext`, `apps/web` | [Tài liệu 16](16-ocr-toan-van.md). Tài liệu vào kho trước đó chưa được xử lý lại |
| Học liệu theo học phần: nhập học phần, lớp, danh sách lớp và đề cương bằng CSV; đối chiếu với kho; cảnh báo thiếu bản; "Học liệu của tôi" | `modules/course`, `apps/admin` (`/hoc-lieu`), `apps/web` (`/hoc-lieu`) | [Tài liệu 15](15-hoc-lieu-hoc-phan.md). Chưa có: giảng viên tự sắp danh mục, mức sử dụng, webhook cho LMS, đồng bộ qua API |

## 12.2. Chưa làm, theo thứ tự đề xuất

Thứ tự là đề xuất dựa trên lộ trình, người dùng chưa chốt.

Còn lại của **giai đoạn 1**:

1. **Học liệu theo học phần, phần còn lại.** Bản đầu đã có ([tài liệu 15](15-hoc-lieu-hoc-phan.md)). Còn: giảng viên tự sắp theo tuần trên cổng bạn đọc, mức sử dụng dạng tổng hợp, webhook `readinglist.updated`, bộ đọc API thay cho CSV khi Quản lý đào tạo có API.
2. ~~OCR tiếng Việt, làm sạch PDF, tìm trong toàn văn~~: đã làm (mục 12.1). Còn lệnh xử lý lại tài liệu đã vào kho trước đó.

**Giai đoạn 2:** mượn trả bản in đã làm phần lõi (mục 12.1). Còn: API không nợ cho Quản lý đào tạo, thanh toán qua cổng hoặc VietQR, thông báo sắp đến hạn và sách đã về, lịch nghỉ lễ, mượn liên cơ sở, RFID và SIP2, kiểm kê, chế độ mất mạng ([mục 14.9](14-muon-tra.md#149-đã-làm-và-chưa-làm)).

Việc nhỏ còn nợ:

- Tải logo, biểu tượng trình duyệt và ảnh trang chủ ở màn hình nhận diện (cần chuyển SVG sang PNG sau khi quét, [mục 9.4](09-nhieu-truong.md#94-nhận-diện-thương-hiệu)).
- Chưa có hạn mức gọi riêng cho IP của LMS, đặt ở hạ tầng khi có IP.
- Luận văn: GVHD và thủ thư chưa mở được toàn văn khi duyệt; chưa có email báo đổi trạng thái; loại nhận nộp (`repository.submission_target`) phải thêm bằng SQL ([mục 13.8](13-nop-duyet-luan-van.md#138-chưa-làm)).

## 12.3. Chưa thử với hệ thống thật

- WSO2 của trường, nhất là giá trị `amr` của bước xác thực thứ hai.
- WSO2 của trường có gửi `name`, `email` trong ID token không (để thủ thư nhận ra người ở màn hình tài khoản chưa khớp); đổi cấu hình đăng nhập trên màn hình với WSO2 thật.
- LMS thật: mới thử bằng một bộ gọi viết theo tài liệu của nhóm LMS. XML của OAI-PMH chưa kiểm theo XSD của chuẩn.
- Máy chủ SRU thật; trình đọc trên Safari và điện thoại thật.
- OCR với bản quét thật của trường (đo tỉ lệ chữ đúng, thời gian mỗi trang), bộ xử lý chạy bằng Podman không root hay gVisor, chỉ mục trang cỡ 30 triệu trang ([mục 16.12](16-ocr-toan-van.md#1612-chưa-làm)).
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
| Thanh toán hoặc hạn mức GitHub Actions | CI không khởi động được, phải tự chạy kiểm tra. Kho private tính phút: `ci.yml` đã bớt chạy thừa (không chạy lại khi push vào `develop`, bỏ qua job nặng khi pull request chỉ đổi tài liệu `.md`, schema chỉ chạy khi đổi `docs/database`), vẫn chạy đủ khi đẩy vào `main` |
| Lời thoả thuận bản quyền chính thức khi nộp luận văn; luận văn có cần GVHD duyệt cho mọi bậc không; cấp duyệt theo khoa | Nộp luận văn chạy thật ([giả định ở mục 13.2, 13.6](13-nop-duyet-luan-van.md)) |

## 12.5. Ở ngoài kho mã

- Màn hình mượn trả, ảnh chụp từ bài thử trình duyệt: [Màn hình mượn trả UniLib](https://claude.ai/artifact/LpDe7eyfMakHHrKidu1XFK). Chỉ chủ tài khoản mở được.
- Ảnh chụp màn hình OCR và tìm trong toàn văn: [Giao diện OCR và tìm trong toàn văn](https://claude.ai/artifact/FdHjTV1r4THBMyEi2groFM). Chỉ chủ tài khoản mở được.
- Bản vẽ 8 màn hình: [Giao diện UniLib](https://claude.ai/artifact/Ea5DSCrvfojH6scymugaUK). Chỉ chủ tài khoản mở được; mã trong `apps/web` và `apps/admin` đã theo phong cách này.
- [PR 6](https://github.com/dinhquyet92/UniLib/pull/6) đã đóng, không merge, vì trùng với [PR 7](https://github.com/dinhquyet92/UniLib/pull/7).
