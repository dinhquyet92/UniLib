# Thanh toán phí

Phần T7 của [kế hoạch chia thread](../ke-hoach/chia-thread.md#t7-thanh-toán-phí). Sổ phí và cổng `LedgerPort` thuộc [mượn trả](circulation-nang-cao.md).

**Giả định.** Trường chưa gửi tài khoản ngân hàng, mẫu sao kê hay cổng thanh toán. Tên cột sao kê, tiền tố mã nộp phí và cách xử lý tiền thừa dưới đây là đề xuất, sửa được khi có thật.

## 1. Luồng

```mermaid
flowchart LR
  B[Bạn đọc quét VietQR] --> N[Ngân hàng] --> S[Thu ngân tải sao kê CSV] --> M{Khớp mã nộp phí?}
  M -- có --> L[LedgerPort: ghi sổ] --> E[payment.received]
  M -- không --> P[Chờ xử lý: gán bạn đọc hoặc bỏ qua]
```

Thu tiền mặt tại quầy vẫn như cũ. UniLib không giữ tiền, không nối trực tiếp với ngân hàng.

## 2. Mã nộp phí và VietQR

- Mỗi bạn đọc có **một mã cố định**: tiền tố của trường (2 đến 4 chữ cái) + 7 ký tự ngẫu nhiên + 1 ký tự kiểm tra. Bảng chữ 31 ký tự, không có `0 1 I L O`. Gõ sai một ký tự hay đảo hai ký tự liền nhau thì ký tự kiểm tra không khớp.
- Ngân hàng hay thêm chữ, bỏ dấu cách hoặc viết thường nội dung chuyển khoản, nên khi khớp: viết hoa, bỏ mọi ký tự không phải chữ số hay chữ cái, rồi tìm tiền tố. Một dòng chứa hai mã khác nhau thì không tự ghi.
- Mã QR theo chuẩn VietQR (EMVCo, `A000000727`, `QRIBFTTA`), dựng tại chỗ, **không gọi dịch vụ ngoài**: ngân hàng, số tài khoản, số tiền bằng số nợ, nội dung là mã nộp phí.
- Đổi tiền tố thì mã cũ vẫn khớp.

## 3. Đối soát sao kê

**Định dạng.** CSV (dấu `,` `;` hoặc tab; UTF-8 hoặc UTF-16). Excel thì "Lưu dưới dạng CSV UTF-8". Thu ngân khai tên bốn cột; mặc định: `Số bút toán`, `Ngày giao dịch`, `Ghi có`, `Nội dung`. Dòng tiêu đề được tìm trong 30 dòng đầu.

- Số tiền là số nguyên đồng: `1000000`, `1.000.000`, `1,000,000`, có thể kèm `.00`. Số lẻ thì báo lỗi dòng.
- Ngày `dd/MM/yyyy` hoặc `yyyy-MM-dd`, có thể kèm giờ.
- Dòng ghi nợ (số tiền trống, 0 hoặc âm) bị bỏ qua.
- Tối đa 5.000 dòng.

**Hai bước.** "Xem trước" chỉ đọc; "Ghi vào sổ" gửi lại đúng tệp đó. Sổ phí chỉ thêm, nên sai cột phải lộ ra trước khi ghi.

**Chống ghi hai lần.** Khoá là tài khoản nhận + số bút toán. Tải lại cùng tệp không đổi gì. Cùng số bút toán mà khác số tiền thì báo, không ghi. Mã ghi sổ (`externalRef`) là `bank:<số bút toán>/<4 số cuối tài khoản>`, hiện như số biên lai; dài quá 64 ký tự thì băm.

| Trường hợp | Xử lý |
|---|---|
| Khớp mã, số tiền không quá số nợ | Ghi sổ |
| Chuyển thừa | Ghi đúng số nợ; phần thừa hiện ở "Tiền thừa" tới khi thu ngân ghi đã xử lý (hoàn trả ngoài hệ thống) |
| Khớp mã nhưng không còn nợ | Chờ xử lý (`no_debt`) |
| Không có mã, hoặc hai mã | Chờ xử lý (`no_reference`, `ambiguous`): gán theo mã sinh viên, hoặc bỏ qua kèm lý do |

## 4. Quyền

| Ai | Được làm |
|---|---|
| Vai trò `cashier` (cả trường) | Tải sao kê, gán, bỏ qua, ghi đã xử lý tiền thừa, khai tên cột |
| `tenant_admin` | Khai tài khoản nhận tiền. Không thấy giao dịch |
| Bạn đọc | Mã nộp phí và QR của chính mình |

Người khai tài khoản và người đối soát là hai vai trò, để không ai vừa đổi nơi nhận tiền vừa ghi sổ. Mọi thao tác ghi đều vào `platform.audit_log`.

Cờ `online_payment` (mặc định tắt) chỉ ẩn hiện phần nộp phí của bạn đọc.

## 5. Dữ liệu

`docs/database/schema/48-payment.sql`: `payment.account`, `payment.statement_format`, `payment.reference`, `payment.transaction`. Chỉ lưu dòng **tiền vào**, giả định tài khoản chỉ nhận phí thư viện. Không lưu tệp sao kê. Dòng đã ghi sổ không sửa được số tiền, người nộp hay bút toán.

## 6. Sự kiện và cổng

| Sự kiện (`vn.edu.unilib.….v1`) | Khi nào | `data` |
|---|---|---|
| `payment.received` | Một khoản chuyển vào được ghi sổ | `personId`, `personCode`, `amount`, `excess`, `source` |
| `payment.reconciled` | Xong một lần ghi sao kê | `lines`, `posted`, `pending`, `amount` |

Cả hai chọn được ở webhook (`personId` bị bỏ khi gửi ra ngoài). `LedgerPort` vẫn phát `fee.settled` như thu tại quầy.

`modules/payment/public/gateway.ts` để nối cổng thanh toán của trường sau này: `PaymentGateway` (tạo lệnh cho bạn đọc; hiện là VietQR) và `PaymentIntake` (báo tiền đã về, đi chung đường với sao kê: chống trùng, khớp mã, ghi sổ).

## 7. API

| Gọi | Ai |
|---|---|
| `GET /v1/payments/me` | Bạn đọc |
| `GET /v1/payments/account`, `PUT` | Xem: `cashier`, `tenant_admin`. Sửa: `tenant_admin` |
| `PUT /v1/payments/format` | `cashier` |
| `POST /v1/payments/statements?dry=1` (thân là tệp CSV) | `cashier` |
| `GET /v1/payments/transactions` | `cashier` |
| `POST /v1/payments/transactions/:id/assign`, `/ignore`, `/excess` | `cashier` |

## Đã làm

Mục 1 đến 7. Bài thử: `apps/api/test/payment.test.ts`, `docs/database/verify/48-payment.sql`, luồng trình duyệt `apps/admin/test/tinh-nang/thu-phi.mjs`. Mã QR trên ảnh chụp trang tài khoản đã đọc lại được bằng thư viện jsQR.

## Chưa làm

- **Chưa thử thật:** chưa quét bằng ứng dụng ngân hàng, chưa có sao kê thật của ngân hàng nào, chưa có cổng thanh toán.
- Đọc tệp `.xlsx`; tự lấy sao kê qua API ngân hàng.
- Phần "Phí" ở trang tài khoản (thuộc mượn trả) vẫn chỉ nhắc nộp tại quầy.
- Thời hạn giữ nội dung chuyển khoản (có thể chứa tên người chuyển): chờ quy định của trường.
- Thư báo đã ghi nhận tiền.
