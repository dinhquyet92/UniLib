# Tự phục vụ (SIP2, RFID) và kiểm kê kho

Đặc tả của phần T9 ([chia thread](../ke-hoach/chia-thread.md#t9-tự-phục-vụ-sip2-rfid-kiểm-kê)). Viết ngày 25/12/2026.

**Chưa có thiết bị thật.** Mọi thứ về SIP2 được viết và kiểm bằng trạm giả lập. Những điều phải đoán ở [mục 8](#8-giả-định-chờ-nhà-trường-xác-nhận).

```mermaid
flowchart LR
  kiosk[Trạm tự mượn, tủ trả sách] -- SIP2, TCP, mạng thiết bị --> bridge[apps/sip-bridge]
  bridge -- client credentials --> wso2[WSO2 của trường]
  bridge -- HTTPS, token máy sip:session --> ss[API /v1/self-service] --> port[LoanPort] --> db[(PostgreSQL)]
  clerk[Thủ thư kiểm kê: điện thoại, đầu đọc] --> inv[API /v1/inventory] --> db
```

## 1. Ranh giới

- **Cầu nối SIP2** chạy trong trường, cạnh thiết bị. Nó không chạm CSDL, không giữ luật mượn; mọi quyết định ở API.
- Mỗi trạm là **một máy** khai ở `iam.machine_client` với scope `sip:session` và **một cơ sở** ([token máy](sis.md#1-token-máy)). Trạm chỉ cho mượn, gia hạn sách của cơ sở đó; nhận trả được sách mọi cơ sở (tủ trả sách).
- Mượn, trả, gia hạn đi qua `LoanPort` ([mượn trả nâng cao](circulation-nang-cao.md)) nên cho cùng kết quả với quầy. Riêng ghi đè chặn chỉ có ở quầy.
- Kiểm kê là việc của người, không qua SIP2.

## 2. API cho trạm

Token máy có scope `sip:session`, máy đã gắn cơ sở, trường đã bật cờ `self_service`. Mọi trả lời có `cache-control: no-store`.

| Gọi | Thân | Trả về |
|---|---|---|
| `GET /v1/self-service/session` | | `{ station, library: { id, code, name }, school }` |
| `POST /v1/self-service/patrons/lookup` | `{ code }` | `{ code, name, blocks: [{ code, message }], openLoans, overdueLoans, holdsReady, holdsWaiting, balance }` |
| `POST /v1/self-service/items/lookup` | `{ barcode }` | `{ barcode, title, state, dueAt, library: { id, code, name }, here }` |
| `POST /v1/self-service/checkout` | `{ patron, barcode, key }` | `CheckoutResult` của `LoanPort` |
| `POST /v1/self-service/checkin` | `{ barcode, key }` | `CheckinResult` của `LoanPort`, thêm `hold.here` |
| `POST /v1/self-service/renew` | `{ patron, barcode, key }` | `RenewResult` của `LoanPort` |

- `state`: `available`, `on_loan`, `reserved`, `not_loanable`, `lost`. `barcode` nhận cả mã thẻ RFID (`catalog.item.rfid_uid`).
- Từ chối: 409 hoặc 403 `{ code, message }` như mượn trả. Không có mã bạn đọc: 404 `unknown_patron`; không có mã vạch: 404 `unknown_barcode`. Cờ tắt: 403 `feature_off`. Máy chưa gắn cơ sở: 403 `no_library`.
- Mã bạn đọc và mã vạch đi trong thân `POST`, không nằm trên địa chỉ, để không lọt vào log của proxy.
- Không trả tên sách bạn đọc đang mượn, không trả lịch sử, email.

### Khai trạm

Vai trò `circulation_manager`: `GET`, `POST /v1/self-service/stations`, `PUT`, `DELETE /v1/self-service/stations/:id`. Màn hình ở `/tu-phuc-vu`. Chỉ chạm máy có scope `sip:session`; máy `clearance:read` ở màn hình Đồng bộ đào tạo. Đổi cơ sở của trạm thì xoá rồi khai lại.

## 3. Cầu nối SIP2 (`apps/sip-bridge`)

SIP2 không mã hoá, nên:

- Chỉ nghe trên địa chỉ loopback hoặc mạng nội bộ viết rõ bằng số; `0.0.0.0`, `::` và địa chỉ công cộng bị từ chối lúc khởi động.
- Bắt buộc khai `allow` (dải địa chỉ thiết bị); máy ngoài dải bị ngắt ngay.
- Trạm phải đăng nhập (lệnh 93) trước mọi lệnh khác (trừ 99). Sai mật khẩu nhiều lần thì chặn địa chỉ đó một lúc. Tệp cấu hình chỉ giữ mã băm scrypt của mật khẩu.
- Giới hạn độ dài tin, số kết nối, thời gian nhàn rỗi.
- Log không có mã bạn đọc, tên, tên sách hay mật khẩu.

Lệnh hỗ trợ: 93 đăng nhập, 99 trạng thái, 23 trạng thái bạn đọc, 63 thông tin bạn đọc, 11 mượn, 09 trả, 29 gia hạn, 17 thông tin sách, 35 kết thúc phiên, 97 gửi lại. Có `AY`/`AZ` thì kiểm và trả kèm; sai checksum thì trả 96.

**Mã hoá chữ:** mặc định UTF-8; thiết bị chỉ đọc ASCII thì đặt `encoding: "ascii"` (bỏ dấu tiếng Việt).

**Không trùng khi mất kết nối:** khoá idempotency tạo từ nội dung tin SIP2 (trừ số thứ tự và checksum). Thiết bị gửi lại đúng tin, hoặc cầu nối tự gọi lại API, thì dùng lại khoá cũ. Khoá chỉ được dùng lại khi đó là thao tác gần nhất của cuốn sách tại cầu nối này, trong 10 phút, nên đồng hồ thiết bị đứng yên cũng không nhận lại kết quả cũ của một lượt đã đóng.

Mất nối tới API: trả `ok = 0` kèm lời nhắc ra quầy, trạng thái 98 báo offline. **Không** hỗ trợ mượn ngoại tuyến.

### Chạy

```bash
pnpm -C apps/sip-bridge build
```

```bash
node apps/sip-bridge/dist/main.js hash-password
```

```bash
node apps/sip-bridge/dist/main.js /etc/unilib/sip-bridge.json
```

Mẫu cấu hình: [`apps/sip-bridge/cau-hinh.mau.json`](../../apps/sip-bridge/cau-hinh.mau.json). Proxy phía trước API phải cho qua `/v1/self-service/` ở tên miền cầu nối dùng.

**Người quản trị WSO2 cần làm:** tạo scope `sip:session`; mỗi trạm một ứng dụng loại M2M, access token kiểu JWT, cấp scope đó; xác thực bằng `private_key_jwt` (nên dùng) hoặc `client_secret_basic`.

## 4. RFID

Trạm và đầu đọc RFID đưa về một mã: mã vạch ghi trong thẻ (ISO 28560), hoặc UID của thẻ đã lưu ở `catalog.item.rfid_uid`. Cả SIP2, quầy và kiểm kê đều nhận hai loại. Ghi thẻ, đọc thẻ và bật tắt cổng an ninh do phần mềm của thiết bị làm; UniLib chỉ báo `desensitize`/`resensitize` trong câu trả lời SIP2.

## 5. Kiểm kê

Vai trò mới `inventory_clerk` (gán theo cơ sở). Màn hình `/kiem-ke`.

1. Mở **đợt kiểm kê** cho một cơ sở, có thể giới hạn theo tiền tố mã kệ (ví dụ `C1-`).
2. Quét: nhập mã kệ đang đứng, rồi quét từng cuốn bằng đầu đọc (gõ mã và Enter), camera điện thoại (trình duyệt có `BarcodeDetector`), hoặc dán cả danh sách từ đầu đọc RFID cầm tay (tối đa 500 mã mỗi lần). Mỗi lần quét báo ngay cuốn đó có gì lạ. Quét lại cùng mã chỉ cập nhật kệ.
3. **Chốt đợt:** tính chênh lệch một lần và giữ nguyên, sau đó không quét thêm được. Tải được tệp CSV.

| Loại chênh lệch | Ý nghĩa |
|---|---|
| `missing` | Đáng lẽ có trên kệ mà không quét thấy |
| `misplaced` | Sai kệ so với `catalog.item.shelf`, hoặc thuộc kệ ngoài phạm vi đợt |
| `wrong_library` | Sách của cơ sở khác |
| `on_loan` | Sổ ghi đang cho mượn mà sách ở trên kệ: cần nhận trả |
| `reserved` | Đang giữ cho người đặt trước mà nằm trên kệ |
| `lost_found` | Đã ghi mất hoặc thanh lý mà còn trên kệ |
| `unknown` | Mã không có trong hệ thống |

Một cuốn chỉ báo một loại, theo thứ tự `wrong_library`, `lost_found`, `on_loan`, `reserved`, `misplaced`.

**Đáng lẽ có trên kệ** = bản của cơ sở (đúng tiền tố kệ), tình trạng `normal`, không đang mượn, không đang giữ cho người đặt trước, và không vừa được trả sau khi mở đợt (còn trên xe đẩy). Kiểm kê chỉ **báo**, không tự đổi tình trạng bản sách.

| Gọi | Việc |
|---|---|
| `GET /v1/inventory/sessions` | Các đợt và cơ sở mình phụ trách |
| `POST /v1/inventory/sessions` `{ libraryId, name, shelfPrefix? }` | Mở đợt |
| `GET /v1/inventory/sessions/:id` | Tiến độ, quét gần đây, chênh lệch (sau khi chốt) |
| `POST /v1/inventory/sessions/:id/scans` `{ shelf?, codes }` | Ghi lượt quét, trả nhận xét từng mã |
| `POST /v1/inventory/sessions/:id/close` | Chốt đợt |
| `DELETE /v1/inventory/sessions/:id` | Huỷ đợt mở nhầm, khi chưa chốt |
| `GET /v1/inventory/sessions/:id/export` | CSV chênh lệch |

Chốt đợt có chênh lệch thì phát `vn.edu.unilib.inventory.discrepancy.v1`, `subject: inventory/<mã đợt>`, `data: { libraryId, counts }`, khai cho webhook. Không có tên người hay tên sách.

## 6. Dữ liệu

`42-inventory.sql`: `inventory.session`, `inventory.scan` (khoá theo mã trong một đợt), `inventory.finding` (kết quả lúc chốt). SIP2 không thêm bảng.

## 7. Nghiệm thu

- Mượn qua SIP2 và qua quầy cho cùng hạn trả và cùng lý do từ chối: `apps/api/test/self-service.test.ts`.
- SIP2 không nghe được trên địa chỉ công cộng, không trả lời trước khi đăng nhập; gửi lại tin không mượn trùng: `apps/sip-bridge/test/`.
- Trọn luồng cầu nối thật, API thật, trạm giả lập: `apps/admin/test/tinh-nang/tu-phuc-vu.mjs`.
- Kiểm kê: `apps/api/test/inventory.test.ts`, `apps/admin/test/tinh-nang/kiem-ke.mjs`.

## 8. Giả định, chờ nhà trường xác nhận

1. **Không có mã PIN ở trạm:** quét thẻ là đủ để mượn. UniLib không giữ mật khẩu bạn đọc (đăng nhập qua WSO2), nên ai cầm thẻ người khác mượn được. Muốn PIN thì phải làm thêm.
2. Trạm hiện tên bạn đọc và số cuốn, số tiền; không hiện tên sách đang mượn.
3. WSO2 cấp được token client credentials cho từng trạm.
4. Thiết bị dùng SIP2 2.00, đọc được UTF-8 (hoặc chấp nhận bỏ dấu).

## 9. Đã làm

- API trạm tự mượn và màn hình khai trạm (`apps/api/src/modules/self-service`, `/tu-phuc-vu`), sau cờ `self_service`.
- Cầu nối SIP2 và trạm giả lập (`apps/sip-bridge`), xác thực máy bằng `private_key_jwt` hoặc `client_secret_basic`.
- Kiểm kê (`apps/api/src/modules/inventory`, `/kiem-ke`): mở, quét, chốt, huỷ, CSV, sự kiện chênh lệch.

## 10. Chưa làm

- PIN của bạn đọc ở trạm (mục 8).
- Lệnh SIP2: chặn thẻ, nộp phí, đặt trước, gia hạn tất cả. Mượn ngoại tuyến.
- Màn hình gắn UID thẻ RFID vào bản in (`catalog.item.rfid_uid`); thiết bị ghi mã vạch vào thẻ thì không cần.
- Đánh dấu mất hàng loạt từ kết quả kiểm kê.
- Quét bằng camera chỉ có ở trình duyệt hỗ trợ `BarcodeDetector` (Chrome trên Android); iPhone dùng đầu đọc rời.
- Đóng gói cầu nối thành dịch vụ hoặc image để cài ở trường.
- Khoá idempotency của cầu nối giữ trong bộ nhớ: khởi động lại cầu nối đúng lúc thiết bị gửi lại một lệnh gia hạn thì có thể gia hạn hai lần.

## 11. Chưa kiểm tra được

- Thiết bị SIP2, RFID và camera điện thoại thật.
- WSO2 thật cấp token cho trạm; đường HTTPS từ cầu nối tới API.
