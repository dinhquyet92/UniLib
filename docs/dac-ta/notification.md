# Thông báo cho bạn đọc

Email báo sách sắp đến hạn, quá hạn, sách đặt trước đã về, luận văn đổi trạng thái. Dựa trên [nền sự kiện](events.md). Kênh khác (Zalo OA, web push) thêm sau vào cùng hàng chờ.

Làm theo hai lát cắt: (a) hàng chờ, gửi thư, API; (b) màn hình cho thủ thư và bạn đọc.

## 1. Luồng

```mermaid
flowchart LR
  E[Sự kiện nghiệp vụ] --> C[Consumer] --> Q[(notification.message)] --> S[Việc nền gửi thư] --> M[SMTP của trường]
```

Consumer chỉ ghi một dòng chờ. Việc nền gửi sau, nên máy chủ thư chậm hay hỏng không ảnh hưởng quầy mượn trả hay sự kiện khác.

| Sự kiện | Mẫu thư | Gửi cho |
|---|---|---|
| `loan.due_soon` | `loan_due_soon` | Người mượn |
| `loan.overdue` | `loan_overdue` | Người mượn |
| `hold.ready` | `hold_ready` | Người đặt trước |
| `submission.state_changed` sang `advisor_review` | `submission_review` | Giảng viên hướng dẫn |
| Bản nộp sang `unit_review` (gửi thẳng, không qua sự kiện) | `submission.unit_review` | Người duyệt của khoa; đề tài hạn chế thì người giữ `repository_restricted` |
| `submission.state_changed` sang trạng thái khác, trừ `submitted` | `submission_state` | Người nộp |

Hai sự kiện đầu do thread Mượn trả phát, sự kiện luận văn do thread Tồn đọng giai đoạn 1 phát. Chưa có chúng thì phần này vẫn chạy, chỉ là chưa có thư loại đó.

## 2. Quy tắc

- **Không có nhan đề** sách hay luận văn trong thư. Thư chỉ có số lượng, ngày và liên kết; chi tiết xem sau khi đăng nhập. Hộp thư có thể bị người khác thấy, và lịch sử đọc là dữ liệu nhạy cảm ([mục 3.4](../03-du-lieu.md#34-vòng-đời-dữ-liệu-cá-nhân)).
- **Gộp thư.** Chờ 5 phút trước khi gửi. Các thông báo cùng mẫu của cùng một người đang chờ thì thành một thư: "3 cuốn sắp đến hạn", không phải ba thư.
- **Bỏ thư đã thừa.** Sách được trả hay gia hạn, đặt trước hết hiệu lực trước khi thư đi thì thư bị huỷ.
- **Giờ yên lặng.** Mặc định không gửi từ 21 giờ tới 7 giờ (giờ Việt Nam). Bạn đọc đổi được giờ, hoặc tắt.
- **Bạn đọc tắt được email.** Mặc định bật, vì đây là thư về giao dịch của chính họ, không phải quảng bá.
- **Không gửi được thì thử lại** sau 1, 2, 4... phút, tối đa 1 giờ. Quá 48 giờ thì bỏ, vì thư nhắc hạn đến muộn chỉ gây rối. Địa chỉ không tồn tại hay thư bị từ chối thì bỏ ngay.
- **Có thể trùng một thư** nếu worker chết đúng lúc máy chủ thư vừa nhận mà chưa kịp ghi lại. `Message-ID` giữ nguyên khi gửi lại nên nhiều hộp thư tự bỏ bản trùng.
- **Dòng thông báo xoá sau 30 ngày.** Địa chỉ email không chép vào hàng chờ, đọc từ hồ sơ lúc gửi.

Cả phần này nằm sau cờ `notification`, mặc định tắt: chưa bật thì không ghi và không gửi gì.

## 3. Cấu hình máy chủ thư

Người vận hành khai một dòng `smtp` trong `tenancy.integration`:

```sql
INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES
  ('<mã trường>', 'smtp', '{"host":"smtp.truong.example","port":587,"user":"thuvien","from":"thuvien@truong.example"}');
```

Mật khẩu đặt ở tệp `<SECRETS_DIR>/<mã ngắn của trường>/smtp-password`, cùng chỗ với khoá SeaweedFS; CSDL từ chối cấu hình có khoá `password`. Không có `user` thì gửi không đăng nhập. Cổng 465 dùng TLS ngay từ đầu, cổng khác bắt buộc STARTTLS. Tên người gửi là tên thư viện trong nhận diện của trường.

## 4. Mẫu thư

Mẫu mặc định nằm trong mã, có tiếng Việt và tiếng Anh. Thủ thư có vai trò `notification_admin` sửa tiêu đề và nội dung cho trường mình; "dùng lại mẫu gốc" là xoá bản đã sửa. Nội dung là chữ thường với các chỗ điền `{{so_cuon}}`, `{{lien_ket}}`... Chỗ điền lạ bị từ chối lúc lưu. Thư gửi đi có bản chữ và bản HTML đơn giản theo màu của trường; HTML do máy dựng, người sửa mẫu không nhập được HTML.

Module khác thêm thư của mình bằng cách đặt `declareTemplate({...})` trong `providers`, rồi gọi:

```ts
await notifier.send({ personId, template: 'booking_reminder', data: { startsAt }, ref: `bookings/${id}` });   // trong giao dịch đang mở
await notifier.cancel(`bookings/${id}`);                                                                      // không còn đúng nữa
```

## 5. API

| Gọi | Ai | Việc |
|---|---|---|
| `GET`, `PUT /v1/notifications/preference` | `member` | Bật tắt email, ngôn ngữ, giờ yên lặng; `enabled` cho biết trường đã bật chưa |
| `GET /v1/notifications/templates` | `notification_admin` | Mọi mẫu: gốc, bản đã sửa, các chỗ điền, bản xem thử |
| `PUT`, `DELETE /v1/notifications/templates/:key/:lang` | `notification_admin` | Sửa, dùng lại mẫu gốc. Có nhật ký kiểm toán |
| `GET /v1/notifications/status` | `notification_admin` | Đã bật chưa, đã khai máy chủ thư chưa, số thư theo trạng thái trong 7 ngày, các lỗi gần nhất. Không có tên hay địa chỉ người nhận |

## 6. Dữ liệu

`docs/database/schema/55-notification.sql`: `notification.template` (bản đã sửa), `notification.preference`, `notification.message` (hàng chờ và kết quả).

## 7. Trạng thái

**Đã làm:** cả hai lát cắt. Màn hình: `/cau-hinh/tinh-nang` (quản trị trường bật tắt), `/thong-bao` (tình trạng gửi, sửa mẫu thư), phần "Thông báo qua email" ở trang tài khoản của bạn đọc, chỉ hiện khi trường đã bật; bài thử trình duyệt ở `apps/admin/test/tinh-nang/thong-bao.mjs`. Bài thử API ở `apps/api/test/notification.test.ts` với máy chủ SMTP giả, và `docs/database/verify/55-notification.sql`.

**Chưa làm:** nút gửi thư thử; Zalo OA, web push.

**Chưa kiểm tra được:** gửi qua máy chủ thư thật của trường.

**Giả định chờ xác nhận:** email mặc định bật, giờ yên lặng 21 giờ tới 7 giờ, bỏ thư quá 48 giờ.
