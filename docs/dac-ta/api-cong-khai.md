# API công khai và bảo mật bề mặt (đợt D)

Đặc tả kỹ thuật, viết ngày 28/12/2026, **chưa có mã sản phẩm**. Hiện trạng đọc ở commit `1f312f6`; số dòng có thể lệch khi `develop` đổi. Chỗ ghi **Giả định** chờ xác nhận ở [mục 10](#10-giả-định-chờ-xác-nhận).

Quy ước API đã chốt ở [mục 4.5](../04-tich-hop.md#45-api-công-khai), nhưng mã mới có phần xác thực máy. Đợt này làm nốt để hệ thống khác tích hợp được mà không cần đọc mã nguồn.

Viết tắt đường dẫn: `api/` = `apps/api/src/`, `web/` = `apps/web/`, `admin/` = `apps/admin/`, `sip/` = `apps/sip-bridge/src/`, `lms/` = `apps/api/src/modules/library/` trong kho LMS.

## 1. Phạm vi và điều không hứa

| # | Làm | Hiện trạng đã kiểm |
|---|---|---|
| 1 | OpenAPI 3.1, versioning, SDK TypeScript | Chưa có. Body là `Raw`, không có DTO để sinh schema (`api/modules/space/space.module.ts:6`) |
| 2 | Lỗi RFC 9457 có `traceId` | Không có exception filter; mỗi module một dạng ([mục 3.2](#32-lỗi-theo-rfc-9457)) |
| 3 | Rate limit nhiều instance | `requests_per_s` có trong CSDL (`docs/database/schema/00-tenancy.sql:36`), chưa mã nào dùng |
| 4 | `Idempotency-Key`, `ETag`/`If-Match`, cursor | Chỉ có khoá trong thân ở mượn trả (`api/modules/circulation/idempotency.ts:15-34`) |
| 5 | Scope mới, màn hình token máy | Chỉ có `clearance:read`, `sip:session` (`api/auth/machine-token.ts:6`) |
| 6 | SIP2 thêm 01, 37, 15, 65; idempotency bền | 93, 97, 98/99 **đã có** (`sip/server.ts:66-113`); lệnh lạ bị bỏ qua (`sip/commands.ts:99-110`) |
| 7 | HSTS, CORS, CSP có nonce | API không đặt header nào (`api/app.ts:34-49`); web/admin có CSP tối thiểu, không có `script-src` (`web/next.config.ts:9-20`) |
| 8 | Audit đủ IP, từ chối, đăng nhập hỏng; màn hình; TLS CSDL | Cột `ip` có (`docs/database/schema/15-platform.sql:150-162`), chưa nơi nào ghi |
| 9 | well-known thêm `openapi`, `webhook` | Có `api`, `search`, `dspace`, `oai` (`api/modules/integration/integration.module.ts:12-41`) |

**Đính chính so với đề bài:** trong SIP2, `25` là Patron Enable; Renew All là **`65`/`66`**. Đặc tả dùng `65`.

**Không hứa:**
- Không thay WAF hay chống DDoS ở tầng mạng. Không thấy được lần gõ sai mật khẩu: việc đó ở WSO2.
- Không bảo đảm SIP2 chạy với máy của hãng cụ thể: chưa có thiết bị thật để thử.
- Không mở API mượn trả cho bên thứ ba, không GraphQL, không cổng tự đăng ký cho nhà phát triển.
- Không đổi giao diện DSpace, OAI-PMH và chuỗi `UniLib 1.0`.

## 2. Nguồn ngoài

| Nguồn | Dùng cho | Mức xác minh |
|---|---|---|
| [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html) | `webhooks` ở gốc, JSON Schema 2020-12, `deprecated` | Đã đọc, trừ phần security scheme |
| [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html) | `type`, `title`, `status`, `detail`, `instance`; client phải bỏ qua khoá lạ | Đã đọc |
| [RFC 6585](https://www.rfc-editor.org/rfc/rfc6585.html) | 429 có thể kèm `Retry-After`, không được cache; 428 | Đã đọc |
| [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html) | ETag 8.8.3, If-Match 13.1.1, 412 ở 15.5.13, Retry-After 10.2.3 | Mới xác nhận số mục |
| [RateLimit headers, draft-12](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/) | `RateLimit-Policy`, `RateLimit`; `Retry-After` được ưu tiên | Đã đọc; **còn là draft** |
| [Idempotency-Key, draft-09](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/) | Thiếu khoá 400, khác nội dung 422, đang xử lý 409 | Đã đọc; **còn là draft** |
| [RFC 9745 Deprecation](https://www.rfc-editor.org/rfc/rfc9745.html) | `Deprecation: @<giây>`, `Link rel="deprecation"`; Sunset không sớm hơn | Đã đọc |
| [OWASP API4:2023](https://api-security.owasp.org/editions/2023/en/0xa4-unrestricted-resource-consumption/) | Giới hạn theo client, chặt hơn ở endpoint nhạy cảm; trần kích thước và số bản ghi | Đã đọc |
| [OWASP A09:2025](https://owasp.org/Top10/2025/A09_2025-Security_Logging_and_Alerting_Failures/), ASVS 5.0, RFC 8594 (Sunset), RFC 9470 (step-up) | Ghi đăng nhập hỏng, truy cập bị chặn; `Sunset`; xác thực lại | **Chưa xác minh** nội dung |
| [Next.js CSP](https://nextjs.org/docs/app/guides/content-security-policy) | Nonce trong `proxy.ts`, trang phải render động, `wasm-unsafe-eval` | Đã đọc |
| [CSP Level 3](https://www.w3.org/TR/CSP/latest/) | `form-action` với chuyển hướng, CSP của worker | **Chưa xác minh**; phải thử bằng trình duyệt |
| [3M SIP2 Developer's Guide](https://wiki.chilifresh.com/lib/exe/fetch.php/sip2_developers_guide.pdf) (bản sao của bên thứ ba) | Ví dụ 01, 37, 98; 96/97 không mang số thứ tự | Đọc phần lớn. **Không có** khuôn 15/16, 65/66 và thứ tự `BX` |

Tài liệu SIP2 trên nói máy 3M SelfCheck không dùng hold và renew all, nên 15 và 65 xếp sau 01 và 37.

## 3. Thiết kế

### 3.1. Đường đi của một yêu cầu

```mermaid
flowchart TD
  R[Yêu cầu] --> H[Header bảo mật, traceId] --> T{Host là trường nào}
  T -- lạ --> E404[404]
  T --> K{Khoá gateway đúng}
  K -- có --> G
  K -- không --> L1{Lớp 1: LMS / IP, rồi trường}
  L1 -- quá --> E429[429 + Retry-After]
  L1 --> G[AccessGuard]
  G -- từ chối --> A[401/403, gộp vào audit]
  G --> L2{Lớp 2: client_id hoặc người}
  L2 -- quá --> E429
  L2 --> I[Idempotency-Key, If-Match] --> S[Service, RLS]
```

Lớp 1 chạy ở `onRequest`, sau hook nhận trường (`api/tenancy/tenant-hooks.ts:19-24`) và trước khi đọc thân. Lớp 2 phải sau `AccessGuard` (`api/auth/access.guard.ts:19-77`) vì chỉ tin `client_id` khi token đã được kiểm.

### 3.2. Lỗi theo RFC 9457

Một filter toàn cục đổi mọi lỗi HTTP của API thành `application/problem+json`:

```json
{ "type": "urn:unilib:error:over_balance", "title": "Conflict", "status": 409,
  "detail": "Số tiền lớn hơn số còn nợ", "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "code": "over_balance", "message": "Số tiền lớn hơn số còn nợ", "fields": {} }
```

- **Chỉ thêm, không bớt.** Mọi khoá cấp 1 đang trả giữ nguyên tên, kiểu và giá trị: `code`, `message`, `fields`, `statusCode`, `error`, `reason`, `retryAfter`. Trùng tên với khoá chuẩn thì giá trị cũ thắng, và bài thử phải chỉ ra chỗ trùng.
- Lỗi không có `code`: `type` là `about:blank`, không bịa mã. Lỗi 5xx không mong đợi: `detail` là câu chung, chi tiết chỉ nằm trong log cùng `traceId`.
- `traceId` lấy từ `traceparent` hợp lệ, không có thì tự sinh. OpenTelemetry mặc định tắt ([van-hanh](van-hanh.md)) nên không dựa vào nó. Trả thêm header `X-Trace-Id`.
- `Retry-After` do nơi ném lỗi đặt phải còn nguyên. 404 của tên miền lạ nằm ngoài vòng filter nên sửa ngay tại hook.
- OAI-PMH giữ lỗi XML. Media-gateway giữ dạng `{reason}` của mình.

Các bên đọc đã kiểm: `admin/src/lib/send.ts:26-49` (`message`, `fields`), `admin/src/lib/offline/sync.ts:49` (mã HTTP, `reason`, `message`), `web/src/lib/reading-session.ts:210,242,306` (`reason`, `Retry-After`), `sip/api.ts:93-98` (`code`, `message`), LMS (chỉ mã HTTP, `lms/dspace.ts:96-109`). Không bên nào đòi `content-type` đúng bằng `application/json`. Bỏ các khoá cũ là việc của `/v2`.

### 3.3. OpenAPI, versioning, SDK

- Dùng `@nestjs/swagger` 12 (hỗ trợ NestJS 12 và TypeScript 7), `setOpenAPIVersion('3.1.1')`.
- **Mặc định không công khai.** Chỉ handler có `@PublicApi({...})` (decorator mới, khai schema tường minh) vào bản công khai. Bản nội bộ gồm mọi tuyến chỉ xuất ra tệp khi phát triển, không có đường HTTP.
- `GET /v1/openapi.json`: `public`, cache 300 s, không chứa tên trường hay tên miền nội bộ; `servers` là `/`. `GET /v1/docs`: trang HTML tĩnh dựng lúc build, không tải gì từ CDN.
- Phần `webhooks` sinh từ danh mục sự kiện đã khai ([events](events.md)).
- `packages/sdk`: kiểu sinh từ spec cộng client mỏng. `openapi-typescript` 7.13 đòi TypeScript 5, kho dùng 7, nên cài TypeScript 5 **riêng trong package này**. Tệp sinh ra được commit; bài thử sinh lại và so. **Giả định:** chưa đăng lên npm.
- **Phiên bản:** trong `/v1` chỉ được thêm. Bỏ hay đổi nghĩa thì ra `/v2`, giữ bản cũ ít nhất 12 tháng.
- `@Deprecated({since, sunset, link})` đặt `Deprecation`, `Sunset`, `Link` và `deprecated: true` trong spec. Thiếu `sunset` hoặc `sunset` cách `since` dưới 12 tháng thì API không khởi động.
- Bài thử so spec với bản đã commit: mất đường dẫn, mất trường, thêm tham số bắt buộc thì hỏng.
- **well-known:** thêm `openapi: {path: '/v1/openapi.json'}` và `webhook: {path: '/v1/webhooks'}`; mọi `path` phải bắt đầu bằng `/` (`apps/api/test/integration.test.ts:28-47`). `version: '1.0'` và `dspaceVersion: 'UniLib 1.0'` (`api/modules/integration/dspace.controller.ts:72`) thành **hằng số hợp đồng**, có bài thử khoá. Phiên bản phát hành nằm ở khoá mới `release`, đọc từ `version` của `apps/api/package.json`; hiện chưa `package.json` nào có trường này nên phải thêm.
- Ở tên miền kho, reverse proxy chỉ cho qua `/server/*` và well-known (`web/test/lms.mjs:15`). Vì vậy `openapi` chỉ khai trên tên miền có mở `/v1`; cấu hình proxy thuộc đợt C.

### 3.4. Rate limit

Token bucket, một script Lua chạy nguyên tử trong Valkey. Khoá `rl:{<tenant_id>}:<loại>:<chủ thể>`, tự hết hạn. IP và mã người được băm có khoá trước khi vào khoá Valkey.

| Bucket | Chủ thể | Mặc định (**Giả định**, chỉnh sau khi đo) |
|---|---|---|
| Trường | `tenant_id` | `requests_per_s` (đang là 100), burst 2 lần |
| IP | IP thật của client | 50/s, burst 500 |
| LMS | Dải CIDR khai loại `lms` | 50/s, burst 300; **không trừ** vào bucket trường |
| Client | `client_id` đã kiểm | 20/s, burst 100; sửa được theo từng client |
| Người | `person_id` | 20/s, burst 100 |

- Kiểm IP trước, đạt mới trừ bucket trường: một IP dội không làm cạn phần của cả trường.
- **Mạng trường thường ra ngoài bằng một IP chung.** Vì vậy hạn mức IP phải rộng, và có thể khai CIDR loại `campus` với hạn mức riêng.
- `requests_per_s` đã được `tenancy.resolve` trả về (`00-tenancy.sql:76-83`). Chỉ cần đọc thêm cột ở `api/tenancy/tenant-directory.ts:58-61`; đổi có hiệu lực sau tối đa 60 s (cache).
- **Chế độ theo trường:** `off`, `observe` (chỉ đếm và ghi log, không chặn), `enforce`. Mặc định `observe`.
- Vượt: 429, `code: rate_limited`, `Retry-After` làm tròn lên, `Cache-Control: no-store`. Header `RateLimit*` chỉ gửi trên API công khai, vì còn là draft.
- **Valkey hỏng thì cho qua** với bộ đếm trong RAM của từng instance, cùng hạn mức, và ghi cảnh báo. Thư viện không được ngừng vì mất bộ đếm. Lệnh Valkey có timeout 100 ms, có ngắt mạch.
- API chưa nối Valkey. Thêm `VALKEY_URL` vào `api/config.ts` và phụ thuộc `iovalkey`; `packages/auth/src/valkey-store.ts:4-54` là kho phiên, không mở rộng nó.
- **Miễn trừ:** `healthz`, và media-gateway gọi `@Access('gateway')` (`api/modules/access/media.controller.ts:26-52`). Gateway chỉ được miễn **sau khi khoá đã so đúng**, không miễn theo đường dẫn; lượt đọc đã có hạn mức riêng (`api/modules/access/read-sessions.ts:362,518`). SUSHI của đợt B chuyển sang cơ chế này khi có.

**Điều kiện tiên quyết: IP thật.** Web và admin gọi API từ máy chủ Next. Hiện chỉ phần đọc chuyển `x-forwarded-for` (`web/src/lib/reading-api.ts:15-16`); `web/src/lib/forward.ts:14` và `admin/src/lib/api.ts` thì không. Bật giới hạn theo IP lúc này là gộp mọi bạn đọc vào một IP. Vì vậy:
- PR 1 chuyển XFF ở mọi đường BFF. API vẫn chỉ tin XFF từ `TRUSTED_PROXIES` (`api/http/client-ip.ts:11-33`).
- Không xác định được IP, hoặc IP chính là một proxy tin cậy: bỏ bucket IP, vẫn tính bucket trường.
- Proxy của admin phải chuyển thêm `Retry-After`; hiện chỉ chuyển `content-type` và `content-disposition`.

### 3.5. Ghi an toàn, sửa đồng thời, phân trang

**`Idempotency-Key`** bắt buộc ở mọi lệnh ghi công khai:

| Tình huống | Trả |
|---|---|
| Thiếu hoặc sai dạng (8 đến 128 ký tự ASCII, nhận cả có và không ngoặc kép) | 400 `idempotency_key_required` |
| Cùng khoá, cùng nội dung | Kết quả cũ, thêm `Idempotency-Replayed: true` |
| Cùng khoá, khác nội dung | 422 `idempotency_mismatch` |
| Lần đầu còn đang chạy | 409 `idempotency_in_progress`, `Retry-After: 1` |

Lưu trong `platform.idempotency_key` (`15-platform.sql:140-148`), prefix `api:<client_id>`, giữ 7 ngày, ghi cùng giao dịch với nghiệp vụ. Lỗi 4xx/5xx không được lưu. Khoá cũ trong thân (`requestKey`, `key`) **giữ 409** như hiện nay, để quầy và SIP2 không đổi. Việc dọn hiện chỉ xoá prefix của mượn trả (`api/modules/circulation/notices.ts:71`), nên cần việc nền riêng.

- **`ETag`/`If-Match`:** `GET` một tài nguyên công khai trả ETag; `If-None-Match` khớp trả 304. Lệnh sửa cấu hình (token máy, giới hạn tốc độ) và huỷ đặt trước đòi `If-Match`: thiếu 428, lệch 412. So sánh nằm trong câu `UPDATE`, không đọc rồi ghi.
- **Cursor:** `?limit=` (1 đến 100, mặc định 50) và `?cursor=`; trả `{items, next}`, hết thì `next: null`. Cursor là chuỗi mờ chứa khoá sắp xếp và mã băm bộ lọc, có HMAC gắn với trường; sai hoặc đổi bộ lọc trả 400 `cursor_invalid`. Không trả tổng số.
- **Đường cũ:** DSpace `page`/`size` (tối đa 100, trần 10.000) và OAI `resumptionToken` **giữ nguyên**, là hợp đồng với LMS. `GET /v1/instances` vẫn trả mảng 50 dòng, chỉ trả dạng mới khi có `limit` hoặc `cursor`. `/v1/search` và màn hình biên mục giữ `page`.

### 3.6. Token máy và scope

Bí mật của máy do WSO2 giữ; UniLib chỉ khai `client_id` được làm gì. Scope phải có **cả** trong token lẫn dòng khai (`api/auth/access.guard.ts:50-56`).

| Scope | Đường (tệp mới, `@PublicApi`) | Trả về |
|---|---|---|
| `instances:read` | `GET /v1/instances/changes` | Biểu ghi công khai theo thứ tự thay đổi, để đồng bộ |
| `loans:read` | `GET /v1/patrons/{code}/loans` | Sách đang mượn, hạn trả. Không có lịch sử đã trả |
| `holds:read` | `GET /v1/patrons/{code}/holds` | Đặt trước còn hiệu lực |
| `holds:write` | `POST` như trên, `DELETE /v1/holds/{id}` | Đặt, huỷ thay bạn đọc |
| `reading-lists:read` | `GET /v1/reading-lists`, `/{id}` | Danh mục đã công bố, mã học phần, mã tài liệu |
| `bookings:read` | `GET /v1/bookings?from=&to=` (tối đa 31 ngày) | Phòng, khung giờ, trạng thái; không có người đặt |

- `clearance:read` và `sip:session` giữ nguyên.
- Dữ liệu người chỉ hỏi được **từng mã**, không có danh sách toàn trường. Mã lạ và mã không có dữ liệu trả giống nhau, để không dò được ai là bạn đọc.
- `holds:write` đi qua cùng luật với quầy (`Desk.placeHold`, `api/modules/circulation/desk.ts:503`), qua cổng mới `HoldPort` trong `circulation/public/`.
- **Thu hồi:** tắt hoặc xoá dòng khai, có hiệu lực ở yêu cầu kế tiếp vì mỗi yêu cầu đều tra lại.
- **Xoay:** đổi khoá tại WSO2; hoặc khai client mới trỏ `replaces_id` về client cũ, chạy song song, rồi client cũ tự hết hạn ở `expires_at`. UniLib không hiện hay giữ secret.
- Màn hình khai máy cũ ở `/dao-tao/ket-noi` và `/tu-phuc-vu` giữ nguyên, chỉ sửa được scope của mình. Client có nhiều scope chỉ xoá được ở màn hình mới.

### 3.7. SIP2

| Lệnh | Xử lý | Mặc định |
|---|---|---|
| `01` Block Patron | Ghi `circulation.card_block`; trả `24` với cờ chặn. Chặn mượn, gia hạn, đặt trước. Thủ thư gỡ ở quầy | Tắt theo trạm |
| `37` Fee Paid | Qua `LedgerPort.post`; chỉ nhận `VND`, số nguyên dương. `BK` bắt buộc, thành `externalRef` tiền tố `sip:` (tối đa 64, dài thì băm). Quá số nợ: `38N` | Tắt theo trạm |
| `15` Hold | `+` đặt, `-` huỷ qua `HoldPort`; `*` đổi chưa hỗ trợ, trả `160` | **Hoãn: chờ tài liệu SIP2 của hãng máy** |
| `65` Renew All | Gia hạn từng cuốn, mỗi cuốn một khoá; trả `66` kèm số đạt, số không đạt | **Hoãn: chờ tài liệu SIP2 của hãng máy** |
| `25` Patron Enable | Không gỡ chặn từ máy tự phục vụ: trả `26` với trạng thái thật | Không làm |
| `93`, `97` | Đã có. Thêm bài thử: lặp `97` trả đúng tin cuối | Bật |
| `98` | Đã đúng khung. `BX` (`sip/server.ts:18`) thành **tính theo cấu hình trạm**, chỉ ghi `Y` cho lệnh thật sự bật; cờ on-line theo tình trạng nối API | Bật |

**Idempotency bền.** Phía máy chủ đã bền; phần mất khi khởi động lại là `KeyBook` trong RAM của cầu nối (`sip/keys.ts:9-24`). Chuyển sổ này về máy chủ:
- Cầu nối gửi `fingerprint` = SHA-256(trạm + nội dung tin, bỏ số thứ tự và checksum) thay cho `key`.
- Bảng `circulation.kiosk_operation` giữ **thao tác gần nhất của mỗi cuốn**. Trùng `fingerprint` trong 10 phút: dùng lại khoá cũ. Khác: thay khoá mới, trong một câu `INSERT … ON CONFLICT`.
- Giữ được tính chất hiện có: thao tác khác trên cuốn đó làm khoá đổi, nên thiết bị đứng đồng hồ không nhận lại kết quả cũ.
- Lệnh nào được bật là do **máy chủ** quyết theo dòng khai của trạm (`sip_commands`), không theo cấu hình của cầu nối.
- API nhận cả `key` và `fingerprint`, để nâng cấp API trước, cầu nối sau.

### 3.8. Header, CORS, CSP

- **API:** `@fastify/helmet` với `nosniff`, `Referrer-Policy: no-referrer`, `frame-ancestors 'none'`. Không đặt `Cross-Origin-Resource-Policy` (chưa biết LMS có nhúng ảnh hay không). HSTS 1 năm, không `includeSubDomains`, không `preload` (tên miền gốc thuộc về trường); đặt ở Caddy của [đợt C](cai-dat-van-hanh.md), ứng dụng chỉ tự đặt khi `HSTS=on` để không trùng header.
- **CORS:** mặc định không gửi header cho phép nào. Chỉ `/v1/openapi.json` và `/.well-known/unilib` trả `Access-Control-Allow-Origin: *`, không kèm credentials. Media-gateway giữ CORS riêng (`apps/media-gateway/src/app.ts:73-82`).

**CSP web/admin**, nonce mới cho mỗi phản hồi, đặt trong `proxy.ts`:

```text
default-src 'self'; script-src 'self' 'nonce-…' 'strict-dynamic' 'wasm-unsafe-eval';
style-src-elem 'self' 'nonce-…'; style-src-attr 'unsafe-inline';
img-src 'self' blob: data:; font-src 'self' data: blob:; worker-src 'self';
connect-src 'self' <media>; frame-src <media>; form-action 'self' <media> <issuer>;
object-src 'none'; base-uri 'none'; frame-ancestors 'none'
```

| Chỗ dễ vỡ | Cách giữ |
|---|---|
| Nhận diện trường và trình đọc dùng `style={}` | `style-src-attr 'unsafe-inline'`, chỉ cho thuộc tính |
| PDF.js worker và WASM (`web/src/components/reader.tsx:129-137`) | `worker-src 'self'`; CSP riêng cho `/pdfjs/*`, có `'wasm-unsafe-eval'` |
| Đọc, tải từ tên miền media (`reader.tsx:382,502`) | Thêm miền media **của đúng trường** vào `connect-src`, `form-action`, `frame-src` |
| Đăng xuất là form POST rồi chuyển sang WSO2 (`packages/auth/src/handlers.ts:137-154`) | Thêm origin của issuer vào `form-action` |
| Quầy offline: `admin/public/sw.js` lưu trang kèm header (đọc offline ở web dùng IndexedDB, không ảnh hưởng) | Nonce trong HTML và header lưu cùng nhau nên khớp; phải thử lại khi mất mạng |
| `web/src/proxy.ts:6` đang chuyển `/handle` | Gộp vào cùng tệp, không tạo tệp thứ hai; admin tạo mới |
| Quét mã khi kiểm kê | `Permissions-Policy: camera=(self)` ở admin, `camera=()` ở web |

`frame-ancestors` giữ `'none'` như hiện nay. [Mục 5.5](../05-bao-mat.md) cho phép miền LMS đã đăng ký, nhưng chưa có luồng nhúng nào; khi có thì thêm miền theo từng trường. Nonce đòi trang render động; layout đọc nhận diện và phiên nên có vẻ đã động, kiểm lại khi làm. Chạy `Report-Only` trước (biến `CSP_MODE=report|enforce`); trọn luồng trình duyệt không còn vi phạm mới chuyển `enforce`.

### 3.9. Audit, xác thực lại, TLS CSDL

- **IP:** đưa IP vào ngữ cảnh yêu cầu; bốn nơi ghi audit (`api/modules/catalog/audit.ts:7`, `api/modules/circulation/desk.ts:121`, `api/auth/accounts.ts:87`, `api/auth/machine-token.ts:109`) lấy từ đó. Việc nền ghi `NULL`.
- **Bị chặn:** ghi `access.denied` cho 403 của người hoặc máy **đã xác thực**: mẫu đường dẫn, lý do; không ghi query hay thân. Gộp một dòng cho mỗi (chủ thể, đường, lý do) trong 10 phút. 401 ẩn danh chỉ đếm bằng metric, để kẻ dội không làm đầy nhật ký.
- **Đăng nhập hỏng:** xảy ra ở Next (`handlers.ts:88-121`), API không thấy. Thêm `onFailure` vào handler, gọi `POST /v1/auth/failures` với khoá nội bộ riêng (so sánh thời gian hằng). Chỉ ghi lý do, ứng dụng, IP; không ghi tên đăng nhập. Gộp theo IP như trên. Báo hỏng không được làm chậm hay hỏng trang đăng nhập.
- **Xem, lọc, xuất:** `GET /v1/audit` (cursor; lọc thời gian, hành động, chủ thể, đối tượng, IP) và `/v1/audit/export` (CSV, tối đa 100.000 dòng, chống công thức bảng tính). Xem khoảng rộng và xuất đều tự ghi vào audit.
- **Xác thực lại:** cấp vai trò, sửa cấu hình đăng nhập, khai token máy, đổi nơi nhận webhook, xuất nhật ký cần `auth_time` không quá 15 phút. Thiếu thì trả 401 `reauth_required`; admin chuyển qua `?lai=1` đã có (`handlers.ts:77`) rồi quay lại màn hình. **Giả định:** WSO2 đưa `auth_time` vào access token. Chưa xác minh, nên mặc định tắt (`STEP_UP=off`).
- **TLS CSDL:** `api/database/pool.ts:8-23` chưa đặt `ssl`. Thêm `DATABASE_TLS=off|verify` và `DATABASE_CA_FILE`; `verify` luôn kiểm chứng chỉ và tên máy, không có mức "mã hoá nhưng không kiểm". Production để `off` thì cảnh báo khi khởi động.

## 4. Màn hình

Chỉ nêu nội dung và trạng thái; hình ảnh theo bản thiết kế giao diện chung. Cả ba ở admin, mỗi màn một thư mục `features/`, menu tự đăng ký.

| | Token máy và scope | Nhật ký thao tác | Giới hạn tốc độ |
|---|---|---|---|
| Đường dẫn, vai trò | `/ket-noi-may`, `api_admin` (mới) | `/nhat-ky`, `auditor` (mới) | `/gioi-han-toc-do`, `api_admin` |
| Nội dung | Tên, `client_id`, scope kèm câu giải thích dữ liệu lộ ra, người phụ trách, dùng lần cuối, hết hạn, trạng thái | Thời gian, ai, hành động, đối tượng, IP, chi tiết mở rộng | Chế độ, trần của trường (chỉ xem), hạn mức theo loại, dòng CIDR và client, số lượt vượt 24 giờ |
| Thao tác | Thêm, sửa scope, tắt, thay thế, xoá (gõ lại tên) | Lọc, xem thêm, xuất CSV | Sửa hạn mức, thêm CIDR, đổi chế độ (xác nhận) |
| Rỗng | "Chưa khai máy nào", nút thêm và hướng dẫn WSO2 | "Không có thao tác nào khớp bộ lọc", nút bỏ lọc | "Chưa có ngoại lệ", vẫn hiện mặc định |
| Lỗi | Trùng `client_id`; scope lạ; 412: "Người khác vừa sửa, tải lại" | Khoảng thời gian sai; quá giới hạn xuất thì gợi ý thu hẹp | CIDR sai hoặc chồng; hạn mức cao hơn trần; Valkey mất nối: "Đang đếm riêng từng máy chủ" |
| Cảnh báo | Sắp hết hạn 30 ngày; 90 ngày không dùng; thiếu người phụ trách | Dữ liệu giữ 24 tháng | Chưa khai LMS mà bật `enforce`: nói rõ hậu quả ở [mục 6](#6-tác-động-lmsdspace) |

Chung: có trạng thái đang tải, mất mạng, hết phiên, 403; dùng được bằng bàn phím; thông báo không chỉ dựa vào màu. Quầy thêm nút "Gỡ chặn thẻ" (vai trò quầy hiện có, bắt buộc ghi lý do).

## 5. Schema và migration

| Tệp | Thay đổi |
|---|---|
| `12-machine.sql` | `iam.machine_client` thêm `expires_at`, `contact`, `replaces_id` (FK kép cùng trường), `version integer NOT NULL DEFAULT 1`, `sip_commands text[] NOT NULL DEFAULT '{}'` (lệnh SIP2 được bật) |
| `15-platform.sql` | Index `audit_log (tenant_id, action, at DESC)` và `(tenant_id, actor_id, at DESC)` |
| `17-rate-limit.sql` (mới) | `platform.rate_limit_setting` (`tenant_id` PK, `mode` CHECK ba giá trị, `version`); `platform.rate_limit_rule` (`id`, `kind` CHECK `ip`/`campus`/`lms`/`client`/`person`, `network cidr`, `client_id`, `per_second` > 0, `burst` ≥ `per_second`, `note`) |
| `41-kiosk.sql` (mới) | `circulation.card_block` (`person_id`, `library_id`, `client_id`, `card_retained`, `reason`, `created_at`, `released_at`, `released_by`; một dòng chưa gỡ mỗi người); `circulation.kiosk_operation` (PK `tenant_id, client_id, barcode`; `fingerprint`, `key`, `at`) |

- Mọi bảng có `tenant_id`; RLS và GRANT do `99-bao-ve.sql` tự đặt. Tệp 17 chỉ tham chiếu tầng 00 đến 15; tệp 41 tham chiếu 10, 12, 40.
- Verify: tạo `verify/17-*.sql`, `verify/41-*.sql` (khác trường không thấy, CHECK, unique, FK chéo trường bị từ chối). Sửa `verify/12`; sửa số index phân vùng ở `verify/15-platform.sql:103` (đang đòi đúng 2).
- Migration **chỉ mở rộng**, mỗi PR một tệp, đánh **số kế tiếp lúc gộp** (hiện có 0001, 0002). Không sửa `baseline.sql`. Index trên `audit_log` khoá ghi trong lúc tạo và không dùng được `CONCURRENTLY`: chạy ngoài giờ.
- Không thêm hàm `SECURITY DEFINER`, nên danh sách ở `verify/99-ranh-gioi.sql` không đổi.
- `card_block` và `kiosk_operation` vào danh sách dữ liệu xuất/xoá của trường; `kiosk_operation` dọn sau 1 giờ.

## 6. Tác động LMS/DSpace

LMS gọi ẩn danh, không gọi `/v1`. Các điểm đang gọi:

| Đường | Nơi gọi ở LMS | Phải giữ |
|---|---|---|
| `GET /.well-known/unilib` | `lms/dspace.ts:48-70` | `name = 'UniLib'`; `interfaces.dspace.url` kết thúc bằng `/api`; `interfaces.oai.url` |
| `GET /server/api` | `:117-126` | `dspaceName`, `dspaceVersion: 'UniLib 1.0'`, `dspaceUI`, `dspaceServer` |
| `GET /server/api/discover/search/objects` | `:173-186` | `dsoType`, `page`, `size`, `query`, `scope`, bộ lọc `has_content_in_original_bundle` |
| `GET /server/api/core/items/{uuid}?embed=bundles/bitstreams` | `:204` | Cấu trúc HAL, 404 khi không có |
| `GET /server/api/authz/authorizations/search/object?feature=canDownload` | `:189-198` | Mỗi tệp một lượt, tuần tự, tối đa 20 tệp |
| `GET /server/api/core/bitstreams/{id}/content` | `:189-198`, `lms/library.service.ts:191` | 206 khi có Range, 200 trọn tệp khi không, 401 khi hạn chế |
| OAI `ListRecords` (`oai_dc`) | `:297-309` | `set`, `from`, `resumptionToken`, lỗi XML |
| Webhook UniLib gửi sang | `lms/webhook.ts:16-33` | `X-UniLib-Signature: t=,v1=` |

**Rủi ro lớn nhất:** LMS không hiểu 429. Nếu `canDownload` trả 429, LMS thử tải bằng Range; đường đó cũng 429 thì **tệp mở bị hiện nhầm là hạn chế**, không báo lỗi. Với tìm kiếm và OAI thì thành lỗi hiện ra.

**Cách bật mà không chặn LMS:**

1. Triển khai ở `observe`, ít nhất 7 ngày, gồm một lần thu thập OAI trọn vẹn.
2. Khai dải IP của LMS loại `lms` trên màn hình. IP là dữ liệu vận hành, **không ghi vào kho mã**.
3. Xem số lượt "đáng lẽ bị chặn" của LMS; phải bằng 0 với hạn mức đã đặt.
4. Chuyển `enforce`. Chưa có dòng `lms` thì `/server/*` **tự ở lại `observe`**, dù phần còn lại đã `enforce`.
5. `canDownload` không bao giờ trả 429 cho IP đã khai `lms`; chỉ đếm và cảnh báo.

Khai IP LMS chỉ cho gọi nhiều hơn, không cho thấy nhiều hơn ([mục 8.7](../08-tuong-thich-dspace.md#87-vận-hành-và-an-toàn)). Nên đề nghị nhóm LMS xử lý `Retry-After`, nhưng đợt này không phụ thuộc việc đó.

**Bài thử hợp đồng phải đạt nguyên trạng, không sửa kỳ vọng:** `apps/api/test/dspace.test.ts`, `apps/api/test/integration.test.ts`, `apps/api/test/webhook.test.ts`, `apps/web/test/lms.mjs`; phía LMS: `unilib.contract.spec.ts`, `dspace.spec.ts`, `webhook.spec.ts`.

## 7. Bảo mật, quyền và đường vòng

| Rủi ro | Chặn bằng |
|---|---|
| Giả `X-Forwarded-For` để né hạn mức hoặc giả IP trong audit | Chỉ tin từ `TRUSTED_PROXIES`; bài thử gửi XFF từ máy lạ |
| Đổi token giả liên tục để có bucket mới | Lớp 2 chỉ dùng danh tính đã kiểm; token hỏng vẫn tốn bucket IP |
| Endpoint nội bộ lọt vào spec | Chỉ nhận `@PublicApi`; bài thử so danh sách đường |
| Người khai máy tự mở dữ liệu cho mình | `api_admin` tách khỏi `tenant_admin`, không tự cấp vai trò; mọi thay đổi có audit; client vẫn cần scope ở WSO2 |
| Nhật ký lộ dữ liệu nghiệp vụ cho quản trị | Vai trò `auditor` riêng, `tenant_admin` không có ([mục 9.5](../09-nhieu-truong.md#95-ai-quản-lý)) |
| Dùng `01` để khoá thẻ người khác | Tắt mặc định; giới hạn theo trạm; audit; gỡ được ngay ở quầy |
| Máy ghi nhận thu tiền khống qua `37` | Tắt mặc định, bật theo trạm; mã giao dịch duy nhất; đối soát ở [thu phí](payment.md) |
| Cursor, khoá Idempotency dùng chéo trường; bộ đếm lộ IP; `traceId` bẩn | HMAC và RLS theo trường; băm IP có khoá; chỉ nhận đúng 32 ký tự hex |

Quyền đọc tài liệu số vẫn chỉ quyết ở `access/decide.ts`. API vẫn chạy bằng `unilib_app`.

## 8. Kiểm thử

Tự chạy trên máy, không dựa vào CI.

| Mục | Bài thử |
|---|---|
| Lỗi | Quét mọi tuyến: đúng content-type, có `traceId`; ảnh chụp khoá cũ trước và sau; 5xx không lộ chi tiết |
| OpenAPI | `redocly lint` không lỗi; spec khớp bản commit; không có đường ngoài danh sách; SDK gọi được API thật; đường mẫu deprecated có đủ ba header, khai dưới 12 tháng thì không khởi động |
| Rate limit | Hai instance chung một bộ đếm; `observe` không chặn; Valkey tắt vẫn phục vụ; IP chung và IP trống; LMS chưa khai không bị 429; LMS đã khai không bao giờ bị 429 ở `canDownload` |
| Idempotency, ETag, cursor | 20 yêu cầu song song cùng khoá chỉ ghi một lần; đủ 400/409/422/412/428; thêm, xoá dòng giữa hai trang không lặp, không sót; cursor trường khác bị từ chối |
| Token máy | Mỗi scope chỉ mở đúng đường; tắt là mất ngay; hết hạn; hai client chồng nhau. `goi-cheo-moi-endpoint.test.ts` tự kiểm đường mới |
| SIP2 | Trình giả lập: từng lệnh, checksum sai, lặp 97; **khởi động lại cầu nối giữa hai lần gửi** không ghi đôi; `BX` khớp cấu hình |
| CSP | Playwright trọn luồng, hỏng khi có `securitypolicyviolation`: đọc PDF, đọc ảnh trang, tải về, đọc offline, quầy mất mạng, đăng xuất WSO2, nhận diện trường |
| Audit, TLS | Có IP; 1.000 lần bị chặn chỉ ra vài dòng; `tenant_admin` xem bị 403; CSV không chạy công thức; chứng chỉ CSDL sai hoặc sai tên máy thì không nối |
| Tải nhẹ | k6 kịch bản tìm kiếm, tắt rồi bật rate limit: p95 tăng không quá 5 ms. Đặt `requests_per_s` cao trước, vì kịch bản khoảng 900/s vượt mặc định 100 |

Trong lúc làm: `pnpm kiem-tra --nhanh`. Bắt buộc đạt trước mỗi PR, và chạy lại trên `develop` sau khi gộp: `pnpm kiem-tra`.

## 9. Kế hoạch PR

Mỗi PR dưới khoảng 800 dòng, không tính test, tệp sinh ra và lockfile.

| PR | Nội dung (mỗi ý một commit) | Vùng sở hữu | Ước lượng |
|---|---|---|---|
| 1. Bề mặt | problem+json, traceId; header API và CORS; chuyển XFF; CSP `Report-Only`; TLS CSDL | `api/http/`, hai `proxy.ts`, hai `next.config.ts` | 700 |
| 2. OpenAPI | `@PublicApi`, `@Deprecated`, spec, docs, SDK, well-known | `api/openapi/`, `packages/sdk/` | 600 |
| 3. Rate limit | Bộ đếm, hai lớp, bảng, màn hình | `api/rate-limit/`, `features/gioi-han-toc-do/`, schema 17 | 750 |
| 4. Token và API đọc | Scope, đường mới, cursor, Idempotency, ETag, màn hình | `api/modules/public-api/`, `features/ket-noi-may/`, schema 12 | 800 |
| 5. SIP2 | 01, 37, rồi 15, 65; idempotency bền; gỡ chặn ở quầy | `sip/`, `api/modules/self-service/`, schema 41 | 650 |
| 6. Audit | IP, từ chối, đăng nhập hỏng, màn hình, xác thực lại; CSP `enforce` | `api/modules/audit/`, `features/nhat-ky/`, schema 15 | 750 |

Thứ tự: 1 → 2 → 4, 1 → 3, 1 → 6. PR 5 cần `HoldPort` của PR 4 cho lệnh 15 và 65; phần 01, 37 làm trước được. PR 4 vượt 800 dòng thì tách `holds:write` ra sau.

**Tệp dùng chung phải đụng (báo người điều phối trước):**
- `api/app.ts` (PR 1, 2, 3): mỗi PR một dòng đăng ký. `api/manifest.ts`: chỉ khi cách tự đăng ký không đủ.
- `api/auth/` (3, 4, 6): kiểu scope, sự kiện từ chối, khoá nội bộ, `auth_time`. `api/tenancy/` (1, 3): 404 dạng mới, đọc `requests_per_s`. `api/database/pool.ts` (1): TLS.
- `api/modules/circulation/public.ts` (4, 5): `HoldPort`, chặn thẻ.
- `package.json`, `scripts/` (2, 3): lệnh lint spec, `VALKEY_URL` cho bài thử.

Không nằm trong danh sách CORE nhưng dễ đụng: `api/config.ts`, `api/modules/integration/integration.module.ts`, `web/src/proxy.ts`, `packages/auth/src/handlers.ts`, `api/modules/catalog/audit.ts`, `apps/api/package.json`, `pnpm-lock.yaml`, `scripts/thu-chay.sh`.

**Tránh xung đột với đợt khác:**
- **A (kho số chuẩn):** A sở hữu OAI, DSpace, sitemap. D chỉ sửa khối well-known, sau khi A gộp. Đường mới của A không vào spec cho tới khi gắn `@PublicApi`.
- **B, E:** B dùng cursor và rate limit của D cho SUSHI, khoá SUSHI vẫn của B. E dùng `reauth_required` nếu cần; `card_block` nằm trong dữ liệu xuất cho bạn đọc.
- **C (triển khai):** C sở hữu Dockerfile, reverse proxy, log JSON, bảng biến môi trường. D gửi danh sách biến mới. C không đặt rate limit ở proxy.
- Số migration, lockfile và số index ở `verify/15` luôn chỉnh ở lần rebase cuối.

## 10. Giả định chờ xác nhận

1. Hai vai trò mới `api_admin` và `auditor`, không gộp vào `tenant_admin`.
2. `holds:write` có trong đợt này; đặt phòng qua API thì chưa.
3. Các hạn mức ở mục 3.4 là số khởi đầu, chưa có số đo thật.
4. Valkey hỏng thì cho qua, không chặn.
5. Lệnh SIP2 01, 37, 15, 65 tắt mặc định, bật theo trạm.
6. WSO2 đưa được `auth_time` vào access token. Không được thì bỏ xác thực lại khỏi đợt này.
7. SDK chỉ dùng trong kho, chưa đăng npm. Tài liệu API công khai cho mọi người xem.
8. Audit giữ 24 tháng, gồm cả IP. Cần người phụ trách pháp lý của trường đồng ý.

## 11. Rủi ro

| Rủi ro | Khả năng | Giảm bằng |
|---|---|---|
| 429 làm LMS hiện sai quyền đọc | Cao nếu bật vội | Năm bước ở mục 6 |
| CSP làm hỏng trình đọc hoặc quầy offline | Vừa | `Report-Only` trước, thử bằng trình duyệt thật, có biến lùi lại |
| Cả trường chung một IP bị chặn | Vừa | Hạn mức IP rộng, CIDR `campus`, `observe` trước |
| Khuôn SIP2 15/65 sai chi tiết; draft IETF đổi | Vừa | Tìm bản đặc tả đầy đủ trước khi viết, tắt mặc định; tên header gom một chỗ |
| `openapi-typescript` không theo kịp TypeScript 7 | Vừa | Cô lập trong `packages/sdk` |

## 12. Đã làm / Chưa làm

**Đã làm:**
- PR 1 (bề mặt): lỗi RFC 9457 có `traceId` và `X-Trace-Id`; header bảo mật và CORS cho API (làm bằng hook của Fastify, không thêm `@fastify/helmet` vì chỉ cần ba header); `HSTS=on`; `DATABASE_TLS=verify` và `DATABASE_CA_FILE`; web và admin chuyển `X-Forwarded-For`; CSP có nonce ở chế độ `CSP_MODE=report`, nguồn media và issuer lấy từ `GET /v1/auth/config` (thêm khoá `origins`).
- PR 2 (OpenAPI): `modules/openapi` với `@PublicApi`, `@Deprecated`, `GET /v1/openapi.json`, `GET /v1/docs` (HTML tĩnh), phần `webhooks` từ danh mục sự kiện; spec dựng bằng mã riêng đọc metadata của Nest chứ không dùng `@nestjs/swagger` (không cần DTO, không thêm phụ thuộc). Sáu tuyến đầu đã gắn: well-known, tìm kiếm, gợi ý, danh sách, chi tiết và trích dẫn tài liệu. `packages/sdk`: `openapi.json` đã commit, kiểu sinh bằng `openapi-typescript`, client mỏng `createClient`. well-known thêm `openapi`, `webhook`, `release`. `redocly lint` không lỗi (còn ba cảnh báo `tag-description`, kiểm tay bằng `npx @redocly/cli lint`, chưa thành bài thử).
- PR 3 (giới hạn tốc độ, phần máy chủ): `modules/rate-limit` với thùng token trong Valkey (một script Lua, giờ lấy từ Valkey), hai lớp, ba chế độ `off`/`observe`/`enforce` (mặc định `observe`), thùng LMS riêng, ngắt mạch khi Valkey hỏng, API cấu hình `/v1/rate-limit` cho vai trò mới `api_admin` (If-Match, audit), bảng `platform.rate_limit_setting`, `platform.rate_limit_rule` (migration 0003). Biến mới: `VALKEY_URL`, `RATE_LIMIT_SALT`. Header `RateLimit*` trên API công khai chưa gửi.
- PR 4 (token máy và API đọc, phần máy chủ): `modules/public-api` với bốn tuyến đọc `GET /v1/instances/changes`, `/v1/patrons/{code}/loans`, `/v1/patrons/{code}/holds`, `/v1/bookings` (cursor có HMAC gắn trường, ETag và 304 cho dữ liệu người); scope mới và hạn dùng của máy (`expires_at`), `contact`, `replaces_id`, `version` ở `iam.machine_client` (migration 0004); API khai máy `/v1/api-clients` cho vai trò `api_admin` (If-Match theo từng dòng, xoá phải gõ lại tên, cảnh báo sắp hết hạn, 90 ngày không dùng, thiếu người phụ trách). Máy có nhiều scope chỉ xoá được ở API mới.
- PR 6 (nhật ký thao tác, phần máy chủ): `modules/audit`. Bốn nơi ghi audit lấy IP từ `http/request-context.ts` (việc nền ghi `NULL`); `access.denied` cho 403 của người hay máy đã xác thực (bộ lọc lỗi gọi `setDeniedHandler`, gộp 10 phút theo từng instance); `POST /v1/auth/failures` bằng khoá `AUTH_FAILURE_KEY`, hai cổng Next gọi qua `onFailure` của `AuthHandlers` (hết 2 giây thì bỏ, lỗi bị nuốt); `GET /v1/audit` (cursor ký HMAC gắn với bộ lọc) và `GET /v1/audit/export` (CSV UTF-8 có BOM, tối đa 100.000 dòng, chống công thức), xem khoảng rộng và xuất tự ghi; vai trò `auditor`; `@RecentAuth()` với `STEP_UP=on` (mặc định tắt); hai chỉ mục audit (migration 0010).
- PR 5 (SIP2, phần làm được): lệnh `01` và `37` tắt mặc định, bật theo trạm do quản lý mượn trả ở màn hình Trạm tự mượn; cờ `BX` do cầu nối tính theo `commands` trong `GET /v1/self-service/session`. Làm khác đặc tả: lệnh bật nằm ở bảng `circulation.kiosk_station` (không thêm cột `sip_commands` vào `iam.machine_client`, để khỏi đụng `12-machine.sql` của PR 4). `01` ghi `circulation.card_block` (một dòng chưa gỡ mỗi người) và chặn mượn, gia hạn, đặt trước bằng mã `card_blocked`; thủ thư gỡ bằng `POST /v1/circulation/patrons/:id/card-block/release` kèm lý do, và nút "Gỡ chặn thẻ" ở quầy. `37` qua `LedgerPort.post`, chỉ VND số nguyên, `BK` bắt buộc thành `externalRef` `sip:<BK>` (quá 64 ký tự thì băm). Idempotency bền: cầu nối gửi `fingerprint`, máy chủ giữ sổ ở `circulation.kiosk_operation` (dọn sau 1 giờ); vẫn nhận `key` của cầu nối cũ. Lệnh `15` và `65` hoãn, chờ tài liệu SIP2 của hãng máy.
- Ba màn hình quản trị (không có chế độ tối, theo yêu cầu của người dùng): `/gioi-han-toc-do` (vai trò `api_admin`), `/ket-noi-may` (`api_admin`, trạm tự mượn vẫn khai ở màn Trạm tự mượn), `/nhat-ky` (`auditor`), mỗi màn một thư mục `features/<tên>/`, menu tự đăng ký. Có đủ trạng thái rỗng, lỗi theo từng ô, cảnh báo, đang tải, mất mạng, hết phiên, "người khác vừa sửa" (412), bàn phím, không chỉ dựa vào màu. Cầu nối của admin nay chuyển `If-Match` và trả `etag`. Bài thử trình duyệt: `apps/admin/test/tinh-nang/api-cong-khai.mjs`. Người thiếu vai trò vẫn bị đưa về trang chủ như các màn hình khác, chưa có trang "thiếu vai trò nào" riêng.
- Phần còn lại của PR 4 và 6: `holds:write` qua cổng mới `HoldPort` (`circulation/public/holds.ts`, cài ở `ports.ts`, dùng đúng `Desk.placeHold` và `Desk.cancelHold` của quầy). `POST /v1/patrons/{code}/holds` nhận `{instanceId, library}` (chỉ biểu ghi công khai), trả 201 kèm `etag`; `DELETE /v1/holds/{id}?patron=<mã>` đòi `If-Match` bằng `etag` (thiếu 428, lệch 412), đặt trước của người khác trả 404. Nhật ký ghi `actor_kind = 'client'` kèm mã máy. `GET .../holds` thêm `etag` mỗi dòng. `reading-lists:read`: `GET /v1/reading-lists` (học phần có ít nhất một tài liệu công khai, cursor theo mã học phần, `updatedSince`) và `GET /v1/reading-lists/{id}` (chỉ tài liệu công khai, có ETag; học phần chỉ có bản nội bộ trả 404 như không có). `@RecentAuth()` gắn cho cấp và thu vai trò, đổi cấu hình đăng nhập, tạo, sửa, xoá, đổi khoá nơi nhận webhook, và khai, sửa, xoá máy ở `/v1/api-clients` (có hiệu lực khi bật `STEP_UP=on`).

**Chưa làm:** `Idempotency-Key` dạng header cho `POST .../holds` (đặt trùng đã bị chặn bởi chỉ mục duy nhất và trả 409 `already_held`, nên gửi lại không đặt hai lần); PR 5 còn lệnh `15`, `65` (chờ tài liệu của hãng máy) và thử với thiết bị thật; PR 6 còn: `@RecentAuth()` cho khai trạm tự mượn và khai kết nối đào tạo (hai nơi còn lại khai máy), metric cho 401 ẩn danh (chưa có hạ tầng metric), khai `AUTH_FAILURE_KEY` ở `ops/cai-dat` (đợt C), chuyển CSP sang `enforce`, hạn giữ 24 tháng gồm cả IP chờ xác nhận pháp lý; con trỏ trang của audit viết riêng, nên gộp với `Cursors` của PR 4 (`modules/public-api/paging.ts`); gắn `@PublicApi` cho các tuyến còn lại khi chúng được cam kết với bên ngoài; chạy `redocly lint` trong `pnpm kiem-tra`; trước khi viết mã còn cần: câu trả lời cho mục 10; đặc tả SIP2 đầy đủ cho 15/16, 65/66 và thứ tự `BX`; thử `auth_time` của WSO2 và `form-action` khi đăng xuất trên trình duyệt thật; đọc ASVS 5.0, RFC 8594, RFC 9470.
