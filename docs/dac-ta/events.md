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

`*` thay cho đúng một phần của tên, `v*` là mọi phiên bản. Ba điều phải nhớ:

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

Xem sự kiện đã ngừng thử, và phát lại sau khi sửa lỗi (chạy bằng tài khoản quản trị CSDL; lỗi ở đây là lỗi mã của một consumer, không phải việc của trường):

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

Báo cho hệ thống ngoài (LMS, Quản lý đào tạo, tài chính) khi có việc, theo [mục 4.6](../04-tich-hop.md#46-sự-kiện-và-webhook).

```mermaid
flowchart LR
  R[Relay] --> C[Consumer webhook] --> D[(platform.webhook_delivery)] --> S[Việc nền Gửi webhook] --> E[Hệ thống ngoài]
```

### 4.1. Bên nhận thấy gì

`POST` tới địa chỉ đã khai, thân là CloudEvents 1.0 dạng JSON (`content-type: application/cloudevents+json`):

```json
{ "specversion": "1.0", "id": "019b45c2-7f10-7c3e-9a51-2f6f0f4f8a11", "type": "vn.edu.unilib.loan.created.v1",
  "source": "/unilib/truong-a", "tenant": "truong-a", "subject": "loans/019b45c2-11aa-7d20-8d0e-6a1b1c9e0f42",
  "time": "2026-12-22T02:00:00.000Z", "datacontenttype": "application/json",
  "data": { "personCode": "20210001", "dueAt": "2027-01-05T16:59:59Z" } }
```

`source` và `tenant` là mã ngắn của trường, để một hệ thống phục vụ nhiều trường không lẫn. `data` đúng như trong `packages/contracts`, trừ `personId` (mã nội bộ) bị bỏ.

Header `X-UniLib-Signature: t=<giây>,v1=<hex>` với `v1 = HMAC-SHA256(khoá, "<t>.<thân>")`, khoá là nguyên chuỗi `whsec_...`. Bên nhận phải:

1. Tính lại trên thân thô, chấp nhận nếu khớp **một trong các** `v1` (lúc xoay khoá có hai); từ chối nếu `t` lệch quá 5 phút.
2. Trả mã 2xx trong 10 giây, xử lý sau. Mã khác, kể cả chuyển hướng, là chưa nhận.
3. Khử trùng theo `id`; so `time` vì sự kiện có thể tới sai thứ tự.

### 4.2. Gửi

| Việc | Cách làm |
|---|---|
| Xếp hàng | Consumer ghi một dòng cho mỗi nơi nhận đang bật có đăng ký loại đó. Nội dung không chép lại, đọc từ `platform.outbox` lúc gửi; sự kiện bị xoá sau 30 ngày thì lượt gửi cũng mất |
| Thử lại | Sau 1, 2, 4... phút, tối đa 1 giờ, trong 24 giờ. Sau đó dừng, giữ lý do, chờ người quản lý bấm gửi lại |
| Ngắt mạch | Không nối được, hết giờ, mã 5xx hoặc 429 thì hoãn cả hàng của nơi nhận đó 1 phút. Các nơi nhận gửi song song nên không chờ nhau. Mã 4xx chỉ hoãn đúng sự kiện đó |
| Chống SSRF | Chỉ HTTPS, không theo chuyển hướng, kiểm IP ngay trong bước phân giải của kết nối (`outbound/safe-post.ts`). Không đọc, không hiện nội dung trả lời, chỉ hiện mã trạng thái |

Máy chủ trong mạng nội bộ của trường phải do người vận hành khai, ở khoá `webhook_hosts` của một dòng `lms` hoặc `sis` trong `tenancy.integration`: `{"webhook_hosts": ["lms.truong.example"]}`.

### 4.3. Khoá ký

Người vận hành đặt một khoá gốc cho mỗi trường ở `<SECRETS_DIR>/<mã ngắn của trường>/webhook-key` (`openssl rand -hex 32`). Khoá của từng nơi nhận suy ra từ khoá gốc, mã nơi nhận và số phiên bản, nên CSDL không giữ khoá nào. API và worker đều cần đọc tệp này. Khoá hiện đúng một lần lúc tạo và lúc xoay. Xoay khoá thì trong 7 ngày UniLib ký bằng cả khoá mới lẫn khoá cũ. Đổi khoá gốc là đổi mọi khoá ngay lập tức.

### 4.4. Ai quản lý

Vai trò riêng `webhook_admin`, quản trị trường cấp cho người khác. Không gộp vào `tenant_admin`: ai chọn được nơi nhận thì cũng nhận được mã người mượn, mà vai trò quản trị không kèm quyền xem dữ liệu nghiệp vụ ([mục 9.5](../09-nhieu-truong.md#95-ai-quản-lý)). Tạo, sửa, xoá, xoay khoá, gửi lại đều có nhật ký kiểm toán.

| Gọi | Việc |
|---|---|
| `GET /v1/webhooks` | Nơi nhận, số lượng chờ, đã gửi trong 7 ngày, đã bỏ, và lỗi. Không có nội dung sự kiện |
| `POST /v1/webhooks` | Tạo, trả `{ id, secret }`. Tối đa 20 nơi mỗi trường |
| `PUT`, `DELETE /v1/webhooks/:id` | Sửa tên, địa chỉ, loại sự kiện, bật tắt; xoá |
| `POST /v1/webhooks/:id/key` | Xoay khoá, trả `{ secret }` |
| `POST /v1/webhooks/:id/ping` | Gửi `vn.edu.unilib.webhook.ping.v1`, `data` rỗng |
| `POST /v1/webhooks/:id/replay` | Gửi lại mọi sự kiện đã bỏ |

### 4.5. Thêm loại sự kiện được gửi ra ngoài

Mặc định sự kiện chỉ dùng bên trong. Muốn cho ra ngoài, module phát nó thêm vào `providers`:

```ts
declareWebhookEvent('vn.edu.unilib.loan.overdue.v1', 'Sách quá hạn'),   // modules/events/public/webhooks.ts
```

## 5. Khác với kế hoạch

| Kế hoạch | Đã làm | Vì sao |
|---|---|---|
| `index.ts` của `packages/contracts` sinh tự động | Không có `index.ts`; import thẳng `@unilib/contracts/events/<module>` | Không cần danh sách chung nào nên không phải sửa `scripts/` |
| Một việc nền toàn cục đi qua các trường | Việc nền `scope: 'tenant'` | Cơ chế N1 đã đi lần lượt từng trường và cô lập lỗi |
| `platform.feature` có cột `config` | Chưa có cột này | Chưa tính năng nào cần. Cấu hình riêng nên nằm ở bảng của module để có kiểm tra kiểu |
| Quản trị trường khai webhook | Vai trò riêng `webhook_admin` | Mục 4.4 |
| `source` là `/unilib/<module>` | `/unilib/<mã trường>`, thêm `tenant` | Bên nhận cần biết trường nào; module nào phát thì đã thấy ở `type` |
| Khoá chính của `inbox` là `(consumer, event_id)` | `(event_id, consumer)` | Cùng tính duy nhất, thêm được việc xoá theo sự kiện mà không cần chỉ mục nữa |

## 6. Trạng thái

**Đã làm:** lát cắt 1 (mục 1 và 2), bài thử ở `apps/api/test/events.test.ts` và `docs/database/verify/15-platform.sql`; lát cắt 2 (mục 3), bài thử ở `apps/api/test/search-log.test.ts` và `docs/database/verify/75-discovery.sql`; lát cắt 3 (mục 4), bài thử ở `apps/api/test/webhook.test.ts`, màn hình `/webhook` với bài thử `apps/admin/test/tinh-nang/webhook.mjs`; màn hình bật tắt cờ `/cau-hinh/tinh-nang`.

**Chưa làm:** `circulation` và `repository` vẫn ghi `platform.outbox` bằng câu lệnh riêng, chuyển sang `emitter` khi thread sở hữu sửa tới.

**Chưa kiểm tra được:** gửi webhook qua HTTPS tới một hệ thống thật; bài thử dùng máy chủ HTTP giả.
