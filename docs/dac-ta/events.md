# Sự kiện, cờ tính năng, nhật ký tìm kiếm, webhook

Đặc tả của phần N4 ([làm song song, mục 4.4](../ke-hoach/lam-song-song.md#44-n4-nền-sự-kiện-cờ-tính-năng-theo-trường-thread-sự-kiện)). Hợp đồng với hệ thống ngoài ở [mục 4.6](../04-tich-hop.md#46-sự-kiện-và-webhook). Thư gửi bạn đọc có đặc tả riêng.

Làm theo ba lát cắt, mỗi lát một pull request: (1) relay, consumer, cờ tính năng; (2) nhật ký tìm kiếm; (3) webhook.

## 1. Dùng thế nào

**Phát sự kiện.** Khai kiểu ở `packages/contracts/src/events/<module>.ts` (thread phát sở hữu tệp này), rồi ghi trong cùng giao dịch với thay đổi:

```ts
const emit = emitter<CirculationEvents>();               // modules/events/public/emit.ts
await emit(tx, 'vn.edu.unilib.loan.created.v1', `loans/${id}`, { personCode, dueAt });
```

Tên có dạng `vn.edu.unilib.<danh từ>.<động từ>.v<số>`, chữ thường và gạch dưới; CSDL từ chối tên sai dạng. `data` không chứa nhan đề sách, tên người hay nội dung ghi chú. Đổi nghĩa hoặc bỏ một trường thì tăng số phiên bản; thêm trường thì không.

**Nhận sự kiện.** Đặt `@EventConsumer` trên phương thức của một provider, không khai thêm ở đâu:

```ts
@EventConsumer({ name: 'notification.loan', types: ['vn.edu.unilib.loan.due_soon.v1', 'vn.edu.unilib.loan.overdue.v1'] })
async onLoan(event: EventOf<CirculationEvents, 'vn.edu.unilib.loan.due_soon.v1' | 'vn.edu.unilib.loan.overdue.v1'>) { ... }
```

`*` thay cho đúng một phần của tên. Ba điều phải nhớ:

1. Phương thức chạy trong một giao dịch, trong ngữ cảnh của trường. Lỗi thì mọi thứ đã ghi được huỷ, sự kiện được giao lại sau.
2. **Chỉ ghi CSDL, không gọi ra ngoài.** Cần gửi thư hay gọi HTTP thì ghi một dòng chờ, để một `@BackgroundJob` gửi.
3. `name` dùng để khử trùng lặp, đặt rồi thì không đổi. Consumer thêm sau chỉ nhận sự kiện chưa giao xong, không nhận lại sự kiện cũ.

**Cờ tính năng.** Module sở hữu tính năng thêm `declareFeature('rooms', 'Đặt phòng', '...')` vào `providers`, rồi hỏi `await features.isOn('rooms')`. `Features` tiêm được ở mọi module. Mặc định tắt. Hỏi một khoá chưa khai thì báo lỗi, để gõ sai không bị hiểu là "tắt". Khoá đã giữ chỗ ở [chia thread, mục 3](../ke-hoach/chia-thread.md#3-giữ-chỗ-tên-để-không-trùng). Cờ không thay cho phân quyền.

Quản trị trường bật tắt qua `GET /v1/tenant-admin/features` và `PUT /v1/tenant-admin/features/:key` với `{ enabled }`; có ghi nhật ký kiểm toán.

## 2. Relay

Hai việc nền trong `worker`, chạy lần lượt từng trường. Không dùng BullMQ hay Valkey: PostgreSQL đủ cho lượng sự kiện của thư viện và không thêm thứ phải vận hành.

| Bước | Cách làm |
|---|---|
| Nhận việc | Mỗi giây lấy tối đa 20 sự kiện tới hạn bằng `FOR UPDATE SKIP LOCKED`, đẩy `next_attempt_at` thêm 5 phút rồi commit ngay. Worker khác bỏ qua các dòng này; worker chết thì sau 5 phút chúng được giao lại |
| Giao | Mỗi consumer một giao dịch riêng: ghi `platform.inbox`, chạy consumer, commit cùng nhau. Đã có dòng trong inbox thì bỏ qua |
| Xong | Mọi consumer xong thì đặt `published_at`. Sự kiện không ai nhận cũng coi là xong |
| Lỗi | Consumer lỗi không chặn consumer khác. Thử lại sau 30 giây, 1, 2, 4... phút, tối đa 1 giờ. Sau 30 lần (khoảng 23 giờ) thì đặt `failed_at` và ngừng, giữ lý do ở `last_error` |
| Dọn | Xoá sự kiện đã xong hoặc đã bỏ quá 30 ngày cùng dòng inbox của nó, vì `data` có mã người mượn ([mục 3.4](../03-du-lieu.md#34-vòng-đời-dữ-liệu-cá-nhân)) |

**Bảo đảm:** giao ít nhất một lần, còn phần ghi CSDL của mỗi consumer có hiệu lực đúng một lần. Không bảo đảm thứ tự: bên nhận so `time`.

**Giới hạn thời gian:** một câu lệnh tối đa 10 giây, giao dịch bỏ không tối đa 15 giây (cấu hình sẵn của kết nối), nên consumer treo cũng tự bị huỷ.

Xem sự kiện đã ngừng thử, và phát lại sau khi sửa lỗi (chạy bằng tài khoản quản trị CSDL, tới khi có màn hình ở lát cắt 3):

```sql
SELECT tenant_id, id, type, last_error FROM platform.outbox WHERE failed_at IS NOT NULL;
UPDATE platform.outbox SET failed_at = NULL, attempts = 0, next_attempt_at = now() WHERE id = '...';
```

## 3. Nhật ký tìm kiếm ẩn danh (lát cắt 2)

Trả lời "bạn đọc tìm gì mà không có", đầu vào cho mua bổ sung và báo cáo. Ghi từ `SearchService.run()` vào `discovery.search_log`.

| Cột | Nội dung |
|---|---|
| `query` | Chữ thường, giữ dấu, bỏ dấu câu |
| `results` | Số tài liệu khớp đúng. Chỉ có kết quả gần giống thì ghi 0 |
| `patron_group` | Nhóm bạn đọc (`iam.affiliation.kind`), trống nếu chưa đăng nhập |
| `searched_at` | Làm tròn tới giờ |

- **Không biết ai tìm:** không có mã người, địa chỉ IP hay mã phiên. Mã dòng là số ngẫu nhiên, vì `uuidv7` chứa thời điểm tới mili giây, đủ để ghép với nhật ký truy cập.
- **Không ghi** câu có email hoặc dãy số dài (điện thoại, căn cước, mã sinh viên). ISBN-13 thì ghi.
- **Một câu tìm một dòng:** chỉ ghi trang 1, chưa lọc, thứ tự mặc định. Gợi ý khi gõ, giao diện DSpace và OAI-PMH không ghi.
- **Ghi hỏng** thì tìm kiếm vẫn trả lời.
- **Sau 90 ngày** (làm tròn theo tuần nên tới 97 ngày), chi tiết bị xoá, chỉ còn số lượt và số lần không ra kết quả của từng câu theo tuần ở `discovery.search_weekly`. Câu dưới 5 lượt trong tuần gộp chung vào dòng `query = ''`, vì câu hiếm có thể là tên một người.

Giới hạn: tên người gõ thẳng vào ô tìm vẫn được ghi trong 90 ngày, vì không phân biệt được với tên tác giả. Mốc 90 ngày và ngưỡng 5 là đề xuất, chờ bộ phận pháp chế duyệt.

## 4. Webhook (lát cắt 3)

Theo [mục 4.6](../04-tich-hop.md#46-sự-kiện-và-webhook): một consumer nhận mọi loại sự kiện và ghi dòng chờ cho từng địa chỉ đã đăng ký; một việc nền gửi đi, ký HMAC-SHA256, thử lại trong 24 giờ, chặn địa chỉ nội bộ như `outbound/safe-get.ts`. Quản trị trường khai địa chỉ, xem lỗi và phát lại. Đặc tả chi tiết viết khi bắt đầu lát cắt.

## 5. Khác với kế hoạch

| Kế hoạch | Đã làm | Vì sao |
|---|---|---|
| `index.ts` của `packages/contracts` sinh tự động | Không có `index.ts`; import thẳng `@unilib/contracts/events/<module>` | Không cần danh sách chung nào nên không phải sửa `scripts/` |
| Một việc nền toàn cục đi qua các trường | Việc nền `scope: 'tenant'` | Cơ chế N1 đã đi lần lượt từng trường và cô lập lỗi |
| `platform.feature` có cột `config` | Chưa có cột này | Chưa tính năng nào cần. Cấu hình riêng nên nằm ở bảng của module để có kiểm tra kiểu |
| Khoá chính của `inbox` là `(consumer, event_id)` | `(event_id, consumer)` | Cùng tính duy nhất, thêm được việc xoá theo sự kiện mà không cần chỉ mục nữa |

## 6. Trạng thái

**Đã làm:** lát cắt 1 (mục 1 và 2), bài thử ở `apps/api/test/events.test.ts` và `docs/database/verify/15-platform.sql`; lát cắt 2 (mục 3), bài thử ở `apps/api/test/search-log.test.ts` và `docs/database/verify/75-discovery.sql`.

**Chưa làm:** lát cắt 3; màn hình bật tắt cờ (làm cùng tính năng đầu tiên có cờ); `circulation` và `repository` vẫn ghi `platform.outbox` bằng câu lệnh riêng, chuyển sang `emitter` khi thread sở hữu sửa tới.
