# Tồn đọng giai đoạn 1

Phần việc T3 trong [chia thread](../ke-hoach/chia-thread.md#5-từng-thread).

## Sự kiện

Ghi vào `platform.outbox` cùng giao dịch, chỉ mang mã, không có nhan đề hay ghi chú.

| Loại | `data` | Phát khi |
|---|---|---|
| `vn.edu.unilib.submission.state_changed.v1` | `submissionId`, `personCode`, `advisorCode`, `state` | Mỗi lần bản nộp chuyển trạng thái |
| `vn.edu.unilib.instance.published.v1` | `instanceId` | Biểu ghi công bố, kể cả từ luận văn |
| `vn.edu.unilib.instance.updated.v1` | `instanceId` | Sửa siêu dữ liệu biểu ghi đang công khai |
| `vn.edu.unilib.instance.withdrawn.v1` | `instanceId` | Gỡ biểu ghi |

Kiểu ở `packages/contracts`. Ba sự kiện `instance.*` chọn được cho webhook; `submission.state_changed` chỉ dùng nội bộ.

Đổi bộ sưu tập, khoa hay tệp đọc online chưa phát `instance.updated`.

## Loại nhận nộp

Thủ thư kho số (`repository_manager`) thêm, sửa, đóng loại ở **Loại nhận nộp**; không xoá. API `GET /v1/repository/submission-targets`, `POST …/new`, `PUT …/{id}`.

## Đọc thử khi duyệt

Quyền vẫn quyết ở `access/decide.ts`: thêm đúng một trường hợp, đọc trên trang có dấu mờ, không tải về.

| Ai | Điều kiện |
|---|---|
| Giảng viên hướng dẫn | Bản nộp đang `advisor_review` và ghi người này là GVHD |
| Thủ thư kho số | Bản nộp đang `library_review` hoặc `approved`, còn vai trò, và đã bấm **Đọc thử** ở ứng dụng quản trị trong 2 giờ qua |

Trình đọc nằm ở cổng bạn đọc, nơi không đòi bước xác thực thứ hai. Vì vậy thủ thư phải qua ứng dụng quản trị trước (`POST /v1/repository/submissions/{id}/preview`, ghi nhật ký), giấy phép lưu ở `access.review_grant`. Quyền được hỏi lại ở mọi dải byte, nên đổi trạng thái là mất quyền ngay.

## Xử lý lại tài liệu chưa OCR

```bash
node dist/reprocess.js --truong <mã trường> [--toi-da 100] [--chi-xem]
```

Gửi bản gốc đi lại đường tải lên thành phiên bản mới; worker quét, làm sạch, OCR. Quyền đọc giữ nguyên. Mỗi tài liệu tốn thêm dung lượng bằng bản gốc cộng bản đọc, và tính vào hạn mức của trường. Lượt xử lý hỏng thì tài liệu đó bị bỏ qua cho tới khi lượt hỏng được cất đi.

## Logo, biểu tượng, ảnh trang chủ

Quản trị trường tải ở **Nhận diện**. API chỉ xếp hàng; worker quét virus rồi vẽ lại trong container cách ly: logo, biểu tượng thành PNG (tối đa 600×200, 180×180), ảnh trang chủ thành WebP (tối đa 1920×800). Tệp gốc bị xoá ngay sau đó.

Khác [mục 9.4](../09-nhieu-truong.md#94-nhận-diện-thương-hiệu): ảnh đã vẽ lại nằm trong CSDL (`platform.brand_image`), không ở SeaweedFS, vì nhỏ và API không cần thêm quyền vào kho tệp. `logo_key`, `favicon_key`, `hero_key` giữ mã ảnh.

**Khi cài hoặc nâng cấp phải dựng lại ảnh `file-processor`** (thêm `librsvg2-bin`).

## EPUB

**Quyết định:** chưa làm ở giai đoạn 1. Luận văn và tài liệu số đều nộp PDF, trình đọc và bộ xử lý chỉ hỗ trợ PDF. Làm khi trường có nguồn EPUB thật.

## Đã làm

Cả sáu mục trên. Kiểm bằng `submission`, `upload`, `fulltext`, `cataloging`, `brand-images` và bài thử trình duyệt.

## Chưa làm

- Logo ở email, phiếu in, biểu tượng ứng dụng trên điện thoại, ảnh xem trước khi chia sẻ.
- Thử với logo thật của trường.
