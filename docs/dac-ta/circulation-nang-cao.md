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

Ghi vào `platform.outbox` cùng giao dịch, tên `vn.edu.unilib.<tên>.v1`. Kiểu ở `modules/circulation/outbox.ts`. Mọi sự kiện có `personId`, `personCode` (null nếu chưa có mã); không có tên người, tên sách.

| Sự kiện | Khi nào | Trường thêm |
|---|---|---|
| `loan.created`, `loan.renewed` | Mượn, gia hạn | `dueAt` |
| `loan.returned` | Trả | |
| `loan.due_soon` | Còn `remindDays` ngày tới hạn | `loanId`, `dueAt`, `daysLeft` |
| `loan.overdue` | Vừa quá hạn | `loanId`, `dueAt`, `daysOverdue` |
| `hold.ready`, `hold.expired` | Giữ sách, hết hạn giữ | `pickupUntil` (chỉ `ready`) |
| `fee.assessed`, `fee.settled` | Ghi phí, thu hoặc miễn | `kind`, `amount` |

`loan.due_soon` và `loan.overdue` phát **một lần cho mỗi hạn trả** (cột `loan.due_soon_for`, `overdue_for`); gia hạn thì hạn mới được nhắc lại. Việc nền chạy 10 phút một lần. `remindDays` là cột "Nhắc trước (ngày)" trong luật mượn, mặc định 2, 0 là không nhắc, chụp vào lượt mượn như các luật khác.

## 4. Các phần làm tiếp

- **Lịch nghỉ** (`circulation.calendar`: cơ sở, ngày, ghi chú). Quản lý mượn trả nhập. Hạn trả, hạn lấy sách rơi vào ngày nghỉ thì lùi sang ngày mở cửa kế tiếp; thêm ngày nghỉ thì lượt đang mở cũng được lùi. Ngày nghỉ không tính tiền phạt.
- **Ghi đè chặn tại quầy.** Áp cho `has_debt`, `has_overdue`, `limit_reached`. Thủ thư gửi yêu cầu kèm lý do; **người khác** có vai trò quản lý mượn trả duyệt (CSDL chặn tự duyệt); thủ thư quét lại thì mượn được. Phát `override.approved`.
- **Giữ lịch sử mượn của tôi** (`iam.person.keep_history`, mặc định tắt). Bật thì lượt đã trả không bị ẩn danh, chỉ chính bạn đọc xem được.
- **Đặt trước hộ** trên màn hình quầy (API đã có).
- **Mượn liên cơ sở.** Sau cờ `interbranch_loans` của thread Sự kiện và thông báo.

## Đã làm

Mục 1 đến 3. Bài thử: `apps/api/test/circulation-ports.test.ts`.

## Chưa làm

- Mọi mục ở phần 4.
- Token máy (thread Không nợ cung cấp); hiện chủ thể `machine` chỉ tạo được trong mã.
- Chưa thử với thiết bị SIP2 thật.
