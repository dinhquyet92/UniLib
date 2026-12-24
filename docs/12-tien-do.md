# 12. Tiến độ và việc tiếp theo

Cập nhật: 24/12/2026, sau khi làm xong giao diện cho LMS và chốt quyền của quản trị. Ai làm xong một phần thì sửa tài liệu này trong cùng commit.

**Đang ở đâu:** giữa giai đoạn 1 của [lộ trình](06-van-hanh-lo-trinh.md#65-lộ-trình). Thủ thư nhập sách, tải PDF, đặt quyền đọc; bạn đọc tìm thấy và đọc online; LMS tìm và mở được tài liệu qua giao diện kiểu DSpace. Chưa cài ở trường nào, mới thử bằng dữ liệu giả.

**Bắt đầu từ đâu:** tách nhánh từ `develop` mới nhất ([quy trình](../AGENTS.md#git)). Mọi phần ở mục 12.1 đã có trong `develop`; không còn việc nào dở dang ở nhánh khác.

Lần kiểm tra đầy đủ gần nhất, chạy trên máy phát triển, nhánh OCR và toàn văn sau khi gộp nhánh việc nhỏ còn nợ (24/12/2026): KẾT_QUẢ. Bài thử nay cần ảnh bộ xử lý tệp ([AGENTS.md](../AGENTS.md#kiểm-tra-trước-khi-đẩy)).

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
| Tự gỡ phân vùng nhật ký quá 24 tháng; hạn mức dung lượng theo trường | `worker.ts`, `modules/repository/uploads.ts` | [Mục 18.1, 18.2](18-viec-nho-con-no.md) |
| Tài khoản chưa khớp mã sinh viên (vai trò `patron_records`) | `modules/accounts`, `apps/admin/.../tai-khoan-chua-khop` | [Mục 18.3](18-viec-nho-con-no.md#183-tài-khoản-chưa-khớp-mã-sinh-viên) |
| Phân quyền và cấu hình đăng nhập cho quản trị trường | `modules/tenant-admin`, `apps/admin/.../cau-hinh` | [Mục 18.4](18-viec-nho-con-no.md#184-phân-quyền-và-cấu-hình-đăng-nhập-cho-quản-trị-trường). Chưa có báo qua email |
| OCR tiếng Việt, làm sạch PDF trong container không mạng, tìm trong toàn văn (kết quả tìm và trình đọc) | `apps/file-processor`, `modules/repository`, `modules/fulltext`, `apps/web` | [Tài liệu 16](16-ocr-toan-van.md). Tài liệu vào kho trước đó chưa được xử lý lại |

## 12.2. Chưa làm, theo thứ tự đề xuất

Thứ tự là đề xuất dựa trên lộ trình, người dùng chưa chốt.

Còn lại của **giai đoạn 1**:

1. **Nộp và duyệt luận văn.** `verify.sql` đã kiểm phần lược đồ, chưa có API và màn hình.
2. **Học liệu theo học phần.** Cần dữ liệu từ Quản lý đào tạo; chưa có API thì bắt đầu bằng CSV.
3. ~~OCR tiếng Việt, làm sạch PDF, tìm trong toàn văn~~: đã làm (mục 12.1). Còn lệnh xử lý lại tài liệu đã vào kho trước đó.
4. Gợi ý khi gõ, lọc theo khoa, trích dẫn (APA, BibTeX, RIS), nhập hàng loạt Excel/CSV kèm ZIP, màn hình chỉnh nhận diện trường.

**Giai đoạn 2:** mượn trả bản in, đặt trước, phí, xác nhận không nợ. Bảng và ràng buộc đã có trong `schema.sql`; mã mới chỉ đọc được bản nào đang được mượn.

Việc nhỏ còn nợ:

- Trên điện thoại, bảng bản in ở trang thủ thư bị khuất bớt cột bên phải.
- Chưa có màn hình tạo bộ sưu tập và xếp tài liệu vào đó; LMS và OAI-PMH đã lọc được theo bộ sưu tập.
- Chưa có hạn mức gọi riêng cho IP của LMS, đặt ở hạ tầng khi có IP.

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
| API của Quản lý đào tạo, quy ước ORM đang dùng | Đồng bộ người học, học phần |
| IP máy chủ LMS, gửi riêng cho hạ tầng, **không ghi vào kho mã** | Chỉ việc chạy thật |
| Tiền tố handle thật và ai đứng tên đăng ký | OAI-PMH và liên kết cố định; phần còn lại của LMS không cần |
| Người quản trị WSO2 khoá việc tự sửa mã sinh viên | Chỉ việc chạy thật |
| Thời hạn giữ nhật ký kiểm toán (đề xuất 24 tháng), có tách vai trò quản lý tài khoản bạn đọc không ([mục 18](18-viec-nho-con-no.md)) | Chỉ việc chạy thật |
| Danh mục sách hiện có, số trường dự kiến, các câu còn lại ở [mục 6.7](06-van-hanh-lo-trinh.md#67-cần-nhà-trường-trả-lời) và [10.12](10-lien-thong-he-sinh-thai.md#1012-câu-hỏi-cần-nhà-trường-trả-lời) | Nhập dữ liệu, quy mô máy chủ |
| Thanh toán hoặc hạn mức GitHub Actions | CI không khởi động được, phải tự chạy kiểm tra |

## 12.5. Ở ngoài kho mã

- Ảnh chụp màn hình OCR và tìm trong toàn văn: [Giao diện OCR và tìm trong toàn văn](https://claude.ai/artifact/FdHjTV1r4THBMyEi2groFM). Chỉ chủ tài khoản mở được.
- Bản vẽ 8 màn hình: [Giao diện UniLib](https://claude.ai/artifact/Ea5DSCrvfojH6scymugaUK). Chỉ chủ tài khoản mở được; mã trong `apps/web` và `apps/admin` đã theo phong cách này.
- [PR 6](https://github.com/dinhquyet92/UniLib/pull/6) đã đóng, không merge, vì trùng với [PR 7](https://github.com/dinhquyet92/UniLib/pull/7).
