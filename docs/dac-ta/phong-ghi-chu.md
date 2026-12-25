# Đặt phòng, ghi chú, tủ sách

Phần T5 trong [chia thread](../ke-hoach/chia-thread.md). Hai module độc lập: `space` (phòng, chỗ ngồi) và `engagement` (dữ liệu riêng của bạn đọc).

## 1. Đặt phòng và chỗ ngồi

Một chỗ ngồi là một "phòng" sức chứa 1, nên không cần bảng riêng. Cả phần dành cho bạn đọc nằm sau cờ `rooms`, mặc định tắt; thủ thư vẫn khai phòng được trước khi bật.

### Quy tắc (giả định, chờ quy chế của trường)

- Đặt theo bội số 15 phút, trong giờ mở của phòng, tính theo múi giờ của cơ sở.
- Mỗi lượt tối đa số phút của phòng (mặc định 120). Đặt trước tối đa 14 ngày, không đặt giờ đã qua.
- Mỗi người tối đa 3 lượt chưa kết thúc, và không đặt hai phòng trùng giờ.
- Hai người cùng giành một khung giờ thì ràng buộc `no_double_booking` của CSDL chỉ cho một người.
- Bạn đọc huỷ được lượt của mình khi chưa nhận phòng và lượt chưa kết thúc.
- Thủ thư đánh dấu đã nhận phòng (từ 15 phút trước giờ bắt đầu), không đến (sau giờ bắt đầu, phòng trống lại cho người khác), hoặc huỷ. Không có việc nền tự đánh dấu "không đến": trường không làm thủ tục nhận phòng thì không ai bị ghi oan.
- Phòng ngừng dùng thì bạn đọc không thấy nữa; lượt đã đặt vẫn còn, thủ thư tự huỷ nếu cần.

### API

| Gọi | Ai | Việc |
|---|---|---|
| `GET /v1/rooms?date=` | `member` | Phòng và giờ đã có người đặt (không kèm ai đặt), `enabled` cho biết trường đã bật chưa |
| `GET /v1/rooms/mine` | `member` | Lượt chưa kết thúc của mình |
| `POST /v1/rooms/:id/bookings` `{date, from, to}` | `member` | Đặt. Trùng giờ trả 409 |
| `POST /v1/rooms/bookings/:id/cancel` | `member` | Huỷ lượt của mình |
| `GET /v1/rooms/manage?date=` | `space_manager` | Phòng của cơ sở mình quản lý và lượt đặt trong ngày, kèm người đặt |
| `POST /v1/rooms/manage`, `PUT /v1/rooms/manage/:id` | `space_manager` | Thêm, sửa, ngừng dùng phòng. Có nhật ký kiểm toán |
| `POST /v1/rooms/manage/bookings/:id` `{state}` | `space_manager` | `checked_in`, `no_show`, `cancelled`. Có nhật ký kiểm toán |

Vai trò `space_manager` cấp theo cơ sở.

### Sự kiện

`vn.edu.unilib.booking.created.v1` và `booking.cancelled.v1`, `subject` là `bookings/<mã>`, `data` gồm `personId`, `personCode`, `roomId`, `startsAt`, `endsAt`; bản huỷ thêm `by` (`member` hoặc `staff`). Kiểu ở `packages/contracts/src/events/space.ts`.

## 2. Ghi chú

- Ghi chú gắn với một tài liệu số: trang, đoạn trích (tuỳ chọn, tối đa 500 ký tự), nội dung (tối đa 4000).
- Mặc định riêng tư. CSDL (RLS) chỉ trả cho chủ nhân, kể cả khi mã quên điều kiện; thủ thư và quản trị không có đường đọc.
- Chia sẻ cho một lớp học phần đang học hay dạy: người trong lớp đó đọc được trang và nội dung. **Không kèm đoạn trích**, vì người xem có thể không có quyền đọc tài liệu.

| Gọi (đều là `member`) | Việc |
|---|---|
| `GET /v1/notes` | Ghi chú của mình, và các lớp chia sẻ được |
| `GET /v1/notes?objectId=` | Ghi chú của mình và ghi chú được chia sẻ trên một tài liệu |
| `POST /v1/notes` `{objectId, page, quote?, body, sectionId?}` | Thêm |
| `PUT /v1/notes/:id` `{body, sectionId}` | Sửa, đổi chia sẻ (`sectionId: null` là thôi chia sẻ) |
| `DELETE /v1/notes/:id` | Xoá |

## 3. Tủ sách

Danh sách tài liệu đã lưu, chỉ chủ nhân thấy (RLS), không chia sẻ. Mỗi người tối đa 50 tủ, mỗi tủ 500 tài liệu. Chỉ lưu được tài liệu đã công bố; tài liệu bị gỡ sau đó vẫn giữ chỗ nhưng không hiện nhan đề.

| Gọi (đều là `member`) | Việc |
|---|---|
| `GET /v1/shelves` | Các tủ và tài liệu trong đó |
| `POST /v1/shelves` `{name}`, `DELETE /v1/shelves/:id` | Thêm, xoá tủ |
| `POST /v1/shelves/:id/items` `{instanceId}`, `DELETE /v1/shelves/:id/items/:instanceId` | Lưu, bỏ tài liệu |

## 4. Màn hình

- Trình đọc: nút "Ghi chú" mở khung ghi cho trang đang đọc (kèm đoạn đang bôi đen), xem ghi chú của mình và của lớp. Không có khi đọc thử lúc duyệt luận văn.
- Bạn đọc: trang `/phong` để đặt; trang tài khoản có "Phòng đã đặt", "Ghi chú của bạn", "Tủ sách".
- Thủ thư: `/phong` (lượt đặt trong ngày) và `/phong/danh-sach` (khai phòng).

## 5. Trạng thái

**Đã làm:** đặt phòng đủ cả API và màn hình; ghi chú (API; tạo và xem trong trình đọc; xem, sửa, chia sẻ, xoá ở trang tài khoản); tủ sách (API; trang tài khoản và nút "Lưu vào tủ sách" ở trang tài liệu). Bài thử ở `apps/api/test/space.test.ts`, `engagement.test.ts`, `apps/admin/test/tinh-nang/phong.mjs`.

**Chưa làm:** tô sáng đoạn đã ghi chú ngay trên trang PDF; thư nhắc lịch đặt phòng và báo khi thủ thư huỷ; đóng phòng theo lịch nghỉ của cơ sở; việc nền tự đánh dấu "không đến".

**Chờ xác nhận:** giờ mở mặc định 7 giờ tới 21 giờ, tối đa 120 phút mỗi lượt, đặt trước 14 ngày, 3 lượt mỗi người, nhận phòng sớm 15 phút.
