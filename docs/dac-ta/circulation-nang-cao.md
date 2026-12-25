# Mượn trả nâng cao

Phần nối tiếp của [tài liệu 14](../14-muon-tra.md), cho giai đoạn 2B. Viết ngày 24/12/2026.

**Giả định.** Trường chưa gửi quy chế mượn. Mọi con số và quyền duyệt dưới đây là đề xuất, sẽ sửa theo quy chế.

## 1. Cổng cho module khác

Ở `apps/api/src/modules/circulation/public/`. Module dùng khai `imports: [CirculationDeskModule]` (từ `../circulation/public.js`) rồi tiêm cổng.

| Cổng | Tệp | Hàm | Bên dùng |
|---|---|---|---|
| `LoanPort` | `loans.ts` | `check`, `checkout`, `checkin`, `renew` theo mã vạch | SIP2, mất mạng ở quầy |
| `ClearancePort` | `clearance.ts` | `balance(personCode)`: còn nợ hay không, số cuốn chưa trả, số dư | Không nợ cho Quản lý đào tạo |
| `LedgerPort` | `ledger.ts` | `post({ personId, kind: 'payment', amount, externalRef })` | Thanh toán phí |

Quy ước:

- **Chủ thể** (`CirculationActor`) là thủ thư (`staff`) hoặc máy (`machine`: mã máy và cơ sở đặt máy). Máy chỉ cho mượn, gia hạn sách của cơ sở đó, nhận trả mọi cuốn. Nhật ký ghi `actor_kind = 'client'`.
- **Bên gọi tự xác thực chủ thể.** `ClearancePort` và `LedgerPort` không xét quyền.
- **Không trả tên bạn đọc, không trả lịch sử mượn.**
- Từ chối bằng mã ổn định ở [mục 14.3](../14-muon-tra.md#143-quy-trình), đọc bằng `refusalOf(error)`.
- `LedgerPort`: cùng `externalRef`, cùng người, cùng số tiền thì trả bút toán cũ (`already: true`). Khác người hoặc số tiền thì `receipt_used`. Thu quá số nợ thì `over_balance`, bên đối soát tự xử lý phần thừa.

## 2. Khoá idempotency

Mọi hàm ghi của `LoanPort` bắt buộc có `key`. API quầy nhận `requestKey` (không bắt buộc) trong thân `POST circulation/checkouts`, `checkins`, `loans/:id/renew`.

- Cùng chủ thể, cùng khoá, cùng nội dung: trả lại kết quả cũ, không làm lần hai.
- Cùng khoá, khác nội dung: 409 `idempotency_mismatch`.
- Lần bị từ chối không được nhớ: gửi lại thì xét lại.
- Lưu ở `platform.idempotency_key`, `client_id` bắt đầu bằng `circulation:`, giữ 7 ngày rồi việc nền xoá.

## 3. Sự kiện

Ghi vào `platform.outbox` cùng giao dịch bằng `emitter` của [nền sự kiện](events.md), tên `vn.edu.unilib.<tên>.v1`. Kiểu ở `packages/contracts/src/events/circulation.ts`. `loan.overdue` được khai cho webhook ("Sách quá hạn"); `personId` bị bỏ khi gửi ra ngoài. Mọi sự kiện có `personId`, `personCode` (null nếu chưa có mã); không có tên người, tên sách.

| Sự kiện | Khi nào | Trường thêm |
|---|---|---|
| `loan.created`, `loan.renewed` | Mượn, gia hạn | `dueAt` |
| `loan.returned` | Trả | |
| `loan.due_soon` | Còn `remindDays` ngày tới hạn | `loanId`, `dueAt`, `daysLeft` |
| `loan.overdue` | Vừa quá hạn | `loanId`, `dueAt`, `daysOverdue` |
| `hold.ready`, `hold.expired` | Giữ sách, hết hạn giữ | `pickupUntil` (chỉ `ready`) |
| `fee.assessed`, `fee.settled` | Ghi phí, thu hoặc miễn | `kind`, `amount` |

`loan.due_soon` và `loan.overdue` phát **một lần cho mỗi hạn trả** (cột `loan.due_soon_for`, `overdue_for`); gia hạn thì hạn mới được nhắc lại. Việc nền chạy 10 phút một lần. `remindDays` là cột "Nhắc trước (ngày)" trong luật mượn, mặc định 2, 0 là không nhắc, chụp vào lượt mượn như các luật khác.

## 4. Lịch nghỉ

`circulation.calendar`: ngày đóng cửa của từng cơ sở. Quản lý mượn trả nhập ở màn hình "Lịch nghỉ": một ngày hoặc một khoảng, có thể chỉ Chủ nhật hay cuối tuần, cho một hoặc mọi cơ sở.

- Hạn trả, hạn lấy sách rơi vào ngày nghỉ thì lùi sang ngày mở cửa kế tiếp.
- Thêm ngày nghỉ thì lượt đang mượn và sách đang giữ có hạn rơi vào đó cũng được lùi. Bỏ ngày nghỉ thì không kéo hạn lại.
- Ngày nghỉ không tính tiền phạt (giả định).

## 5. Ghi đè chặn tại quầy

Ghi đè được `has_debt`, `has_overdue`, `limit_reached`. Không ghi đè được thẻ khoá, hết hạn thẻ, sách không cho mượn hay đang giữ cho người khác.

1. Quét bị chặn, thủ thư bấm "Xin duyệt" và ghi lý do.
2. **Người khác** có vai trò `circulation_manager` duyệt ở "Duyệt ghi đè". API và CSDL đều chặn tự duyệt.
3. Trong 2 giờ, thủ thư quét lại thì mượn được. Giấy phép dùng một lần, đúng người, đúng cuốn, đúng những chặn đã duyệt; phát sinh chặn mới thì phải xin lại.

Phát `override.approved` (`overrideId`). Yêu cầu hiện 24 giờ; dòng trong `circulation.override` bị xoá sau 30 ngày vì gắn người với sách, việc ai xin ai duyệt đã có trong nhật ký. Trạm tự mượn không dùng được giấy phép. Hệ quả của giả định: trường phải có ít nhất hai người duyệt hoặc một người duyệt và một thủ thư.

## 6. Giữ lịch sử mượn

Bạn đọc bật ở trang tài khoản (`iam.person.keep_history`, mặc định tắt). Bật thì lượt đã trả không bị ẩn danh sau 90 ngày và chỉ chính bạn đọc xem được (100 lượt gần nhất). Tắt thì việc nền ẩn danh như cũ.

## 7. Đặt trước hộ

Màn hình quầy có ô tìm theo nhan đề (không dấu cũng được) hoặc mã vạch, hiện số bản còn ở từng cơ sở. Chỉ đặt được khi cơ sở nhận không còn bản trên kệ.

## 8. Mượn liên cơ sở

Đặt ở cơ sở này, nhận cuốn của cơ sở khác. Bật bằng cờ tính năng `interbranch_loans`, mặc định tắt.

**Đặt.** Bật cờ thì bạn đọc đặt được tại mọi cơ sở, kể cả cơ sở không có bản nào, miễn cơ sở nhận không còn bản trên kệ. Cơ sở khác còn bản thì cuốn đó được dành ngay; không còn thì xếp hàng.

**Điều chuyển** (`circulation.transfer`): `requested` (chờ cơ sở gửi) → `in_transit` (đang đi) → `received` (đã tới). Màn hình "Điều chuyển" ở quầy:

| Bước | Ai bấm | Kết quả |
|---|---|---|
| "Đã gửi" | Quầy cơ sở gửi | `in_transit` |
| "Đã nhận" | Quầy cơ sở nhận | Lượt đặt thành sẵn sàng, hạn lấy tính từ lúc này, phát `hold.ready` |
| "Không tìm thấy" | Quầy cơ sở gửi khi chưa gửi; quản lý mượn trả khi thất lạc dọc đường | Huỷ điều chuyển, tìm cuốn khác; không có thì lượt đặt quay lại hàng |

- Lượt đặt khi đang điều chuyển vẫn là `waiting`. Cuốn đang điều chuyển không cho ai mượn (CSDL chặn), trừ chính người đặt mượn luôn tại cơ sở gửi khi cuốn chưa đi.
- **Cho mượn** ở cơ sở nhận: lượt mượn thuộc cơ sở đó (luật, hạn trả, lịch nghỉ, gia hạn theo cơ sở đó).
- **Trả.** Người đang chờ ở cơ sở mượn được giữ ngay. Không thì người chờ ở cơ sở khác; không có ai thì cuốn được ghi điều chuyển về cơ sở chủ.
- **Thứ tự hàng chờ:** người nhận tại cơ sở đang có cuốn sách trước, rồi người đặt sớm nhất ở nơi khác (giả định, để đỡ vận chuyển).
- **Huỷ, hết hạn lấy:** chưa gửi thì huỷ điều chuyển; đã gửi thì vẫn tới nơi, rồi chuyển cho người kế tiếp hoặc gửi trả.
- **Tắt cờ:** không tạo yêu cầu mới giữa các cơ sở; cuốn đang đi vẫn xử lý được, và sách mượn ở cơ sở khác trả xong vẫn được gửi về. Lượt đang chờ ở cơ sở không có bản nào thì không còn được phục vụ, quầy huỷ giúp.
- `CheckinResult` của `LoanPort` có thêm `transferTo` (mã cơ sở) khi cuốn vừa trả phải gửi đi.

Giả định chờ quy chế: không thu phí vận chuyển, không giới hạn số lượt liên cơ sở ngoài số đặt trước thông thường.

Trang tài khoản: còn nợ và trường bật `online_payment` thì mục "Phí" dẫn tới mã VietQR của [phần thanh toán](payment.md).

## 9. API thêm

| Gọi | Việc |
|---|---|
| `GET/POST circulation/calendar`, `POST circulation/calendar/remove` | Xem, thêm, bỏ ngày nghỉ (thêm và bỏ: quản lý) |
| `GET/POST circulation/overrides` | Xem, xin ghi đè |
| `POST circulation/overrides/:id/approve`, `/reject` | Duyệt, từ chối (quản lý) |
| `GET circulation/instances?q=` | Tìm tài liệu để đặt trước hộ |
| `POST me/circulation/history` `{ keep }` | Bật, tắt giữ lịch sử |
| `GET circulation/transfers?libraryId=` | Cuốn cần gửi và cuốn đang tới của một cơ sở |
| `POST circulation/transfers/:id/ship`, `/receive`, `/cancel` | Đã gửi, đã nhận, không tìm thấy |

## Đã làm

Mục 1 đến 9. Bài thử: `apps/api/test/circulation-ports.test.ts`, `circulation.test.ts`, luồng trình duyệt `apps/admin/test/muon-tra.mjs`.

## Chưa làm

- Liên cơ sở: chưa in phiếu gửi kèm; cuốn thất lạc phải ghi tình trạng ở mục Biên mục.
- Token máy (thread Không nợ cung cấp); hiện chủ thể `machine` chỉ tạo được trong mã.
- Chưa thử với thiết bị SIP2 thật. Chưa đo tốc độ tìm nhan đề với dữ liệu cỡ thật.
