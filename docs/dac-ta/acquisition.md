# Mua bổ sung

Đề nghị mua, duyệt theo ngân sách khoa, đơn đặt, nhận sách, tạo biểu ghi nháp. Phần cơ sở dữ liệu mua ở [đặc tả riêng](eresource.md). Vùng của thread T8 ở [chia thread](../ke-hoach/chia-thread.md#t8-mua-bổ-sung-và-cơ-sở-dữ-liệu-mua).

Cả hai phần nằm sau cờ `acquisitions`, mặc định tắt. Vai trò `acquisitions` (toàn trường) làm mọi việc ở đây.

## 1. Luồng

```mermaid
flowchart LR
  A[Đề nghị] -->|duyệt, còn ngân sách| B[Đã duyệt] --> C[Đã đặt] -->|nhận đủ| D[Đã nhận]
  A --> E[Từ chối]
  B --> F[Huỷ]
  C --> F
  C -->|mỗi lần nhận| G[Biểu ghi nháp + sự kiện order.received]
```

- Đề nghị do cán bộ bổ sung nhập (ghi ai đề nghị bằng chữ). Gồm khoa, nhan đề, tác giả, nhà xuất bản, năm, ISBN, số bản, đơn giá dự kiến, lý do.
- Đơn đặt gom một hoặc nhiều đề nghị đã duyệt của cùng một nhà cung cấp.
- Nhận được nhiều đợt, mỗi đợt ghi số bản và giá thật.

## 2. Ngân sách

- Theo khoa (`iam.org_unit`) và năm, số tiền là đồng, số nguyên.
- Năm ngân sách của một đề nghị là năm (giờ Việt Nam) lúc duyệt.
- **Đã cam kết** = số bản chưa nhận của đề nghị đã duyệt hoặc đã đặt, nhân đơn giá dự kiến. **Đã chi** = tổng các đợt nhận, giá thật.
- Duyệt bị chặn nếu cam kết + đã chi + đề nghị này vượt ngân sách, hoặc khoa chưa có ngân sách năm đó. Hai người duyệt cùng lúc được xếp hàng bằng khoá dòng ngân sách.
- Lúc nhận, giá thật cao hơn dự kiến vẫn nhận được (sách đã về), màn hình hiện số âm.
- Huỷ đề nghị giải phóng phần chưa nhận.

## 3. Biểu ghi nháp

Lần nhận đầu tiên, `catalog/public/draft.ts` tạo biểu ghi trạng thái `staff` (chưa công bố). Trùng ISBN với biểu ghi có sẵn thì gắn vào biểu ghi đó, không tạo mới. Thủ thư biên mục xem lại, thêm bản in (mã vạch) và công bố ở màn hình biên mục như thường; phần bổ sung không công bố và không tạo bản in.

## 4. Gợi ý mua

Từ nhật ký tìm kiếm ẩn danh ([sự kiện, mục 3](events.md#3-nhật-ký-tìm-kiếm-ẩn-danh-lát-cắt-2)): câu tìm có từ 5 lượt trở lên trong 90 ngày mà không ra kết quả, đọc qua `discovery/public/unmet.ts`. Chỉ có câu và số lượt.

## 5. Sự kiện

`vn.edu.unilib.order.received.v1`, subject `orders/<mã đơn>`, `data`: `orderId`, `requestId`, `unitCode`, `quantity`, `amount`, `instanceId`. Gửi được qua webhook. Không có nhan đề.

Chi theo khoa cho báo cáo: `Acquisitions.spendByUnit(năm)` ở `modules/acquisition/public/spend.ts`.

## 6. API

Mọi endpoint cần vai trò `acquisitions`. Cờ tắt thì trả 409 `feature_off` (trừ `GET`, trả `enabled: false`).

| Gọi | Việc |
|---|---|
| `GET /v1/acquisitions?year=` | Ngân sách, đề nghị, đơn đặt, khoa, gợi ý mua |
| `PUT /v1/acquisitions/budgets/:unit/:year` | `{ amount }` |
| `POST /v1/acquisitions/requests` | Tạo đề nghị |
| `POST /v1/acquisitions/requests/:id/approve`, `reject`, `cancel` | `{ note }` |
| `POST /v1/acquisitions/orders` | `{ vendor, note, requestIds }` |
| `POST /v1/acquisitions/requests/:id/receipts` | `{ quantity, unitPrice, requestKey }`; gửi lại cùng `requestKey` không nhận hai lần |

Mọi thao tác ghi có nhật ký kiểm toán.

## 7. Trạng thái

**Đã làm:** mục 1 đến 6, màn hình `/bo-sung`.

**Chưa làm:** bạn đọc tự gửi đề nghị từ trang tài khoản; sửa đề nghị đã tạo (huỷ rồi tạo lại); tệp đơn đặt gửi nhà cung cấp.
