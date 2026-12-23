# 12. Tiến độ và việc tiếp theo

Cập nhật: 23/12/2026, sau khi merge [PR 7](https://github.com/dinhquyet92/UniLib/pull/7). Ai làm xong một phần thì sửa tài liệu này trong cùng commit.

**Đang ở đâu:** giữa giai đoạn 1 của [lộ trình](06-van-hanh-lo-trinh.md#65-lộ-trình). Thủ thư nhập sách, tải PDF, đặt quyền đọc; bạn đọc tìm thấy và đọc online. Chưa cài ở trường nào, mới thử bằng dữ liệu giả.

Lần kiểm tra đầy đủ gần nhất, chạy trên máy phát triển: 217 bài thử, 93 kiểm tra CSDL và `scripts/thu-chay.sh` đều đạt.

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
| `/.well-known/unilib` | `modules/integration` | [Tài liệu 10](10-lien-thong-he-sinh-thai.md) |

## 12.2. Chưa làm, theo thứ tự đề xuất

Thứ tự là đề xuất dựa trên lộ trình, người dùng chưa chốt.

Còn lại của **giai đoạn 1**:

1. **Giao diện tương thích DSpace và OAI-PMH cho LMS.** Hợp đồng đã chốt với nhóm LMS ở [tài liệu 8](08-tuong-thich-dspace.md), chưa có mã. Cần cấp handle khi công bố.
2. **Nộp và duyệt luận văn.** `verify.sql` đã kiểm phần lược đồ, chưa có API và màn hình.
3. **Học liệu theo học phần.** Cần dữ liệu từ Quản lý đào tạo; chưa có API thì bắt đầu bằng CSV.
4. **OCR tiếng Việt, làm sạch PDF**, tìm trong toàn văn.
5. Gợi ý khi gõ, lọc theo khoa, trích dẫn (APA, BibTeX, RIS), nhập hàng loạt Excel/CSV kèm ZIP, màn hình chỉnh nhận diện trường.

**Giai đoạn 2:** mượn trả bản in, đặt trước, phí, xác nhận không nợ. Bảng và ràng buộc đã có trong `schema.sql`; mã mới chỉ đọc được bản nào đang được mượn.

Việc nhỏ còn nợ:

- Trên điện thoại, bảng bản in ở trang thủ thư bị khuất bớt cột bên phải.
- Chưa tự gỡ phân vùng nhật ký quá 24 tháng; hạn mức dung lượng theo trường chưa áp dụng.
- Chưa có màn hình xử lý tài khoản không khớp mã sinh viên.

## 12.3. Chưa thử với hệ thống thật

- WSO2 của trường, nhất là giá trị `amr` của bước xác thực thứ hai.
- Máy chủ SRU thật; trình đọc trên Safari và điện thoại thật.
- Cụm SeaweedFS nhiều máy ([danh sách](07-luu-tru-seaweedfs.md)), PgBouncer, tải của tuần đầu học kỳ.

## 12.4. Chờ người dùng hoặc nhà trường

| Việc | Chặn gì |
|---|---|
| Người vận hành có được vào dữ liệu của trường khi hỗ trợ kỹ thuật không ([mục 11.6](11-ra-soat-schema.md#116-cần-người-dùng-quyết)) | Chỉ phần hỗ trợ kỹ thuật |
| API của Quản lý đào tạo, quy ước ORM đang dùng | Đồng bộ người học, học phần |
| IP máy chủ LMS, gửi riêng cho hạ tầng, **không ghi vào kho mã** | Chỉ việc chạy thật |
| Người quản trị WSO2 khoá việc tự sửa mã sinh viên | Chỉ việc chạy thật |
| Danh mục sách hiện có, số trường dự kiến, các câu còn lại ở [mục 6.7](06-van-hanh-lo-trinh.md#67-cần-nhà-trường-trả-lời) và [10.12](10-lien-thong-he-sinh-thai.md#1012-câu-hỏi-cần-nhà-trường-trả-lời) | Nhập dữ liệu, quy mô máy chủ |
| Thanh toán hoặc hạn mức GitHub Actions | CI không khởi động được, phải tự chạy kiểm tra |

## 12.5. Ở ngoài kho mã

- Bản vẽ 8 màn hình: [Giao diện UniLib](https://claude.ai/artifact/Ea5DSCrvfojH6scymugaUK). Chỉ chủ tài khoản mở được; mã trong `apps/web` và `apps/admin` đã theo phong cách này.
- [PR 6](https://github.com/dinhquyet92/UniLib/pull/6) còn mở nhưng trùng với PR 7: đề xuất đóng, đừng merge.
