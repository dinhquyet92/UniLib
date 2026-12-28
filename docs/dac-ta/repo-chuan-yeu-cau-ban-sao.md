# Yêu cầu bản sao

Bạn đọc xin một bản của tài liệu mình chưa đọc được (đang chờ mở, hoặc chỉ dành cho nhóm khác); thủ thư kho số duyệt từng yêu cầu. Đây là PR 5 của [chuẩn kho số](repo-chuan.md), làm theo mục 3.7, 4.5 và 4.6 ở đó. Cờ tính năng `request_copy`, mặc định tắt.

## 1. Quyền đọc

Quyền vẫn chỉ quyết ở `apps/api/src/modules/access/decide.ts`. **Tệp này thêm một trường `exception` vào `Resource` và một nhánh, cần người điều phối duyệt.** `exception` là: chính người này có yêu cầu đã duyệt, còn hạn, còn lượt, cho đúng tệp này.

| | |
|---|---|
| Chỉ mở | `download`, cho người đã có hồ sơ |
| Vẫn đòi | đã công bố, có tệp, giấy phép trong hạn, mức khác `closed`, `allow_download` |
| Bỏ qua | `embargo`, `affiliation`, `course`, `offsite` |

Quyền được hỏi lại lúc duyệt, lúc xin vé và lúc đổi vé. Gỡ tài liệu, đóng quyền, giấy phép hết hạn, khoá hồ sơ hay tắt cờ thì bản sao đã duyệt cũng dừng ngay.

Mức "chỉ đọc trên cổng" và "mượn có kiểm soát" mà giấy phép có `allow_download` thì vẫn duyệt được, đúng theo mục 3.7. Hộp thư báo rõ cho thủ thư ở những tài liệu này.

## 2. Tải về

```mermaid
sequenceDiagram
  participant B as Trình duyệt
  participant W as Cổng bạn đọc
  participant A as API
  participant G as Cổng phát tệp
  B->>G: POST /v1/copy/prepare
  G-->>B: cookie HttpOnly, và băm SHA-256 của nó
  B->>W: xin vé, kèm băm
  W->>A: POST /v1/copy-requests/{id}/start
  A-->>B: vé 120 giây, dùng một lần
  B->>G: POST /v1/copy/download (vé, cookie)
  G->>A: POST /v1/media/copy-grant
  A-->>G: kiểm trình duyệt, hỏi lại quyền, trừ một lượt
  G-->>B: PDF, attachment, noindex
```

Bước `prepare` không có trong mục 3.7. Cổng phát tệp không biết ai đang đăng nhập, nên nếu vé chỉ ghi `person_id` thì chép vé sang máy khác vẫn tải được. Vì vậy vé gắn thêm với cookie của trình duyệt đã xin (`copy_download.device_hash`). Dùng ở trình duyệt khác thì bị từ chối 403 và vé chưa mất. Nút Tải vì thế cần JavaScript; gửi yêu cầu thì không cần.

Lượt tải trừ lúc đổi vé, không phải lúc xin vé. Kho tệp hỏng ngay sau đó thì bạn đọc mất một lượt.

## 3. Quy tắc

- Người xin phải có hồ sơ bạn đọc. Mỗi người một yêu cầu đang chờ cho mỗi tệp, tối đa 5 yêu cầu trong 24 giờ.
- Duyệt mặc định 14 ngày và 3 lần tải, thủ thư đổi được tới 90 ngày và 10 lần. Hạn tính tới hết ngày cuối theo giờ Việt Nam.
- Từ chối phải có lý do, bạn đọc thấy lý do và được gửi lại. Người xử lý sau nhận 409.
- Lý do xin và lý do từ chối xoá 12 tháng sau quyết định. Chỉ chủ yêu cầu và `repository_manager` đọc được, chặn cả ở RLS. Nhật ký kiểm toán không chép lý do.
- Thư (`copy_request.received`, `.approved`, `.declined`) không nêu nhan đề và lý do. Thư cho thủ thư không kèm liên kết vì ứng dụng thủ thư ở tên miền khác.

## 4. Địa chỉ

| | Ai gọi | Việc |
|---|---|---|
| `GET /v1/copy-requests/options/{instanceId}` | ai cũng được | tệp nào xin được, yêu cầu gần nhất |
| `GET`, `POST /v1/copy-requests` | bạn đọc | yêu cầu của tôi, gửi mới |
| `POST /v1/copy-requests/{id}/start` | chủ yêu cầu | lấy vé |
| `GET /v1/admin/copy-requests` | `repository_manager` | hộp thư, 50 dòng mỗi trang, cũ trước |
| `POST /v1/admin/copy-requests/{id}/approve`, `/decline`, `/revoke` | `repository_manager` | quyết định |
| `POST /v1/media/copy-grant` | cổng phát tệp | đổi vé |

`GET /v1/instances/{id}/rights` nay nhận người đăng nhập tuỳ chọn: `requestable` tính theo người gọi, `requestableAfterSignIn` cho khách biết có nên đăng nhập.

Dữ liệu ở `docs/database/schema/38-copy-request.sql`, migration `0008-yeu-cau-ban-sao.sql`.

## Đã làm

- Bảng, RLS, migration, bài kiểm lược đồ.
- API, việc nền dọn dẹp, thông báo, nhật ký kiểm toán, vé và cổng phát tệp.
- Khối ở trang tài liệu, mục "Yêu cầu bản sao của tôi", hộp thư của thủ thư.
- Bài thử: `apps/api/test/copy-request.test.ts`, `decide.test.ts`, `apps/media-gateway/test/copy.test.ts`, và luồng trình duyệt `apps/admin/test/tinh-nang/yeu-cau-ban-sao.mjs`.

## Chưa làm

- Tác giả cùng duyệt (`request_copy_author`).
- Số yêu cầu chờ ở menu: menu chưa có chỗ cho số đếm, nên số nằm ở các thẻ lọc trong trang.
- Khách đăng nhập mà chưa có hồ sơ bạn đọc thì chưa gửi được yêu cầu (mục 3.7 có cho): vé và giới hạn đều gắn với hồ sơ.
- Thu hồi chưa gửi thông báo cho bạn đọc.
- Bản sao tải về không có dấu mờ theo người nhận.
- Chưa chặn thủ thư tự duyệt yêu cầu của chính mình; nhật ký kiểm toán có ghi.
