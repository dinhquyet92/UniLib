# Đọc offline: lưu đệm mã hoá trên máy, thiết bị chính

Đặc tả cho việc bạn đọc **không phải tải lại từ máy chủ** những trang đã đọc. Phần nối tiếp của bảo vệ nội dung số (`bao-ve-noi-dung.md`, PR #40, chưa vào `develop` nên chưa liên kết được). Chỗ ghi **Giả định** là mặc định do nhóm phát triển chọn, đổi được mà không sửa thiết kế. Viết ngày 26/12/2026; **chưa có mã sản phẩm**. Thiết kế đã được thử bằng một bản PoC chạy thật (mục 9), tách khỏi mã sản phẩm.

Bật theo trường bằng cờ `offline_reading` (mặc định tắt) và theo từng đầu sách bằng `access.policy.offline_allowed` (mặc định `false`, để nhà xuất bản cấm được).

## 1. Phạm vi và điều không hứa

- Mở app **vẫn cần mạng**: đăng nhập, kiểm thiết bị, kiểm lượt mượn rồi mới được khoá giải mã. Đang mở mà rớt mạng thì đọc tiếp được vì khoá còn trong RAM. Không có chế độ đọc khi mất mạng hẳn rồi mở lại app (chủ ý, khác phương án lease 72 giờ đã bỏ).
- Chỉ đệm **trang đã đọc**, không tải trước cả cuốn (để sau, mục 9). Nhờ vậy ngưỡng `READ_BURST_PAGES` vẫn chặn kéo cả cuốn.
- Chỉ PDF dựng thành ảnh trang như bảo-ve-noi-dung. Lớp chữ trợ năng không đệm (phải qua máy chủ để tính hạn mức).
- **Không thấp hơn đọc online.** Đọc online, máy đã nhận ảnh đã giải mã kèm watermark; đệm chỉ giữ lại đúng ảnh đó dưới dạng mã hoá. Người dùng DevTools lấy được ảnh như trước, ảnh vẫn mang dấu truy vết. Đệm không chống chụp màn hình.
- Giới hạn thiết bị chỉ áp cho **đệm**. Đọc online không giới hạn thiết bị.

## 2. Các hệ thống khác làm thế nào

| Nguồn | Cách làm | Lấy gì |
|---|---|---|
| [Spotify](https://support.spotify.com/us/article/listen-offline/) | Tải trên tối đa 5 thiết bị, máy thứ 6 làm mất bản tải ở máy lâu không dùng nhất; phải có mạng ít nhất 30 ngày một lần. [Offline Backup](https://support.spotify.com/us/article/offline-backup/) phát lại bài còn trong đệm | Hạn mức thiết bị, buộc gặp mạng định kỳ |
| [YouTube Premium](https://support.google.com/youtube/answer/6308288) | Tối đa 10 thiết bị, vượt thì gỡ máy cũ nhất, đổi tối đa 4 lần mỗi năm; mất mạng xem tối đa 29 ngày ([tải trên máy tính](https://support.google.com/youtube/answer/11977233)) | Giới hạn số lần đổi máy |
| [Kindle](https://blog.the-ebook-reader.com/2018/01/27/kindle-book-license-limit-explained/) (bài của bên thứ ba) | Tối đa 6 thiết bị mỗi sách, giải phóng bằng gỡ thiết bị | Hạn mức, gỡ thiết bị |
| [Libby](https://help.libbyapp.com/en-us/6289.htm) | Tự tải để đọc offline khi có Wi-Fi; đồng bộ máy khác bằng passkey khôi phục hoặc mã cài đặt | Máy mới được chuẩn y bằng mã |

Trang trợ giúp của Libby và [Google Play Books](https://support.google.com/googleplay/answer/16914689) không nêu giới hạn thiết bị hay hạn dùng; không suy đoán thêm.

## 3. Thiết bị và thiết bị chính

Mỗi bạn đọc có tối đa **3 thiết bị đệm** (laptop, máy bàn, điện thoại), trong đó **một là thiết bị chính**.

- Thiết bị là một trình duyệt đã tạo **cặp khoá ECDSA P-256 không xuất được** (WebCrypto, non-extractable, lưu IndexedDB). Khoá công khai gửi lên máy chủ. Mất khoá riêng (xoá dữ liệu trình duyệt, iOS tự xoá) thì máy đó thành máy lạ.
- **Máy đầu tiên đăng ký tự là máy chính**, không cần duyệt.
- **Máy thứ 2 và 3:** bạn đọc đăng nhập trên máy mới, bấm "Dùng đệm trên máy này", đặt tên máy. Máy mới hiện **mã 6 chữ số**; trong lúc đó máy chính (đang mở app) hiện yêu cầu kèm tên máy, giờ, mã để so khớp rồi bấm Duyệt. Yêu cầu sống 15 phút. Số lần thử mã tối đa 5.
- Máy chính **gỡ** máy khác, **chuyển vai trò** chính sang một máy đang hoạt động khác (không cần mã vì máy chính đã chứng minh bằng chữ ký). Máy thường chỉ tự gỡ chính nó. Không gỡ được máy chính; muốn gỡ thì chuyển vai trò trước.
- **Máy chính không ở gần** (mất, hỏng, đã xoá dữ liệu): bấm "Tôi không còn máy chính". Hệ thống ghi một yêu cầu `reset` **có thời gian chờ 24 giờ** và báo vào email của bạn đọc. Máy chính cũ còn dùng được thì huỷ yêu cầu bằng một lần bấm. Hết 24 giờ thì mọi thiết bị cũ bị thu hồi, máy đang yêu cầu thành máy chính. Thủ thư xác minh người ngay (thẻ, giấy tờ) rồi bấm "Đặt lại thiết bị" để bỏ qua thời gian chờ.
- Sau này có TOTP (mục 7) thì xác thực xong **bỏ qua** 24 giờ chờ, không cần thủ thư.
- **Chống đổi máy liên tục:** gỡ hoặc thu hồi tối đa **3 lần mỗi 30 ngày** (Giả định; tính theo bản ghi `revoked_at`). Đặt lại do thủ thư không tính vào hạn mức. Thiết bị không mở 90 ngày thì **gỡ đăng ký** (trả chỗ trong 3 máy, `revoked_by='idle'`); việc này khác với xoá nội dung đệm, xảy ra sớm hơn ở 30 ngày (mục 4).
- Gửi email thông báo mỗi khi thêm, gỡ, chuyển vai trò, đặt lại (dùng [thông báo](notification.md)).
- **Máy dùng chung:** không cho đăng ký ở các dải mạng khai là `public_machine` trong cấu hình trường (Giả định: mặc định rỗng, thư viện tự khai). Máy chưa đăng ký vẫn đọc online, không lưu gì. Đăng xuất có tuỳ chọn "xoá dữ liệu trên máy này".
- Giới hạn này là **chống chia sẻ tài khoản**, không phải ranh giới an ninh: ai có tài khoản cũng đọc online được. Vì vậy 24 giờ chờ và thông báo email là đủ, không cần mức xác thực nặng hơn.

## 4. Mã hoá đệm

```mermaid
sequenceDiagram
  participant B as Trình đọc (máy đã đăng ký)
  participant G as Media Gateway
  participant A as API
  B->>G: unlock (vé đọc, chữ ký khoá thiết bị trên thử thách)
  G->>A: vé, thiết bị, lượt mượn còn hiệu lực?
  A-->>G: ok
  G-->>B: khoá đệm (chỉ giữ trong RAM)
  B->>G: GET /v1/page/n?cache=1
  G-->>B: ảnh đã đóng dấu, mã hoá bằng khoá đệm
  B->>B: lưu bản mã vào Cache Storage
```

- **Khoá đệm** = `HKDF-SHA256(khoá chính đệm, info = "unilib-cache|<tenant>|<person>|<device>|<file>")`, 32 byte, với `file` là tệp `page_images` (một bản dựng của một tài liệu). Không gắn với `digital_loan`: lượt mượn số của UniLib chỉ sống vài phút theo phiên đọc (`LOAN_MINUTES` trong `read-sessions.ts`), nên gắn khoá theo lượt sẽ xoá đệm sau mỗi lần mở. Quyền được kiểm ở **mỗi lần mở khoá**: phải có phiên đọc còn sống (giữ chỗ `controlled_loan` như đọc online) và `decide(read)` còn cho phép. **Tính ra, không lưu CSDL.** Khoá chính đệm `content-cache-<v>.key` nằm ở thư mục bí mật của gateway (cùng cách KEK trong bảo-ve-noi-dung); API không có. Có phiên bản để xoay.
- **Cấp khoá chỉ cho người giữ khoá riêng của thiết bị:** gateway phát thử thách không trạng thái (`<giờ>.<HMAC>`, sống 60 giây), máy ký `unlock|<thử thách>|<seq>` bằng khoá thiết bị; `seq` lệch thì coi là bản chép, thu hồi thiết bị. Chép cookie sang máy khác không đủ.
- Khối đệm: `[1 byte phiên bản][12 byte nonce][AES-256-GCM, tag 16 byte]`; AAD = `"cache:" + file + ":" + trang + ":" + device`. Ghép nhầm trang, nhầm tệp, nhầm máy thì giải mã thất bại. Khoá chính đệm có phiên bản (`content-cache-<v>.key`); xoay khoá thì bản mã cũ giải mã hỏng, trình đọc coi là chưa có trang và tải lại.
- `GET /v1/page/:n?cache=1` đi qua đủ kiểm tra quyền, đếm trang và ngưỡng bùng nổ như trang thường, chỉ khác bước cuối: đóng dấu xong thì mã hoá bằng khoá đệm thay vì trả ảnh trần. Máy chưa đăng ký không dùng được `cache=1`.
- Trình đọc: có trong đệm thì giải mã trong RAM, vẽ ra `blob:`, **không gọi máy chủ**; chưa có thì tải, hiện, đồng thời lưu bản mã. Đệm theo khoá `(file, loan, trang)`.
- **Hết quyền đọc (hết hạn giấy phép, embargo, gỡ tài liệu, khoá tài khoản), gỡ thiết bị, thu hồi khoá tệp:** `unlock` trả 403; app xoá đệm của tài liệu đó. Vì mỗi lần mở đều kiểm nên **không có độ trễ thu hồi**. Trả sớm một lượt `controlled_loan` chỉ nhả chỗ; đọc lại thì phải mượn lại, và đệm dùng tiếp được khi mượn được.
- Bản dựng mới (`file` khác) thì khoá khác, đệm cũ vô dụng và bị xoá.
- Đệm trên máy quá **30 ngày không gặp mạng** thì xoá. PWA đã đóng không tự chạy để xoá đúng ngày, nên việc xoá xảy ra **ở lần mở sau**; an toàn đến từ chỗ máy chủ **không cấp khoá** khi hết hạn mượn, trả sớm hay gỡ thiết bị, còn bản mã nằm lại máy chỉ là dữ liệu vô dụng. 30 ngày theo mức của Spotify (30) và YouTube (29); không có chuẩn nào quy định con số này (tìm DRM/thư viện chỉ thấy hạn do bên cấp phép tự đặt cho từng lượt thuê), nên đây là chính sách, đổi được. Hết hạn mượn thì xoá sớm hơn, ở lần mở sau.
- Bản chép profile: khoá thiết bị không xuất được nhưng **nằm trong profile**, nên chép profile sang máy khác là dùng được. Chống bằng **bộ đếm `seq`**: mỗi lần mở khoá, máy chủ kỳ vọng đúng `seq` hiện tại rồi tăng lên. Hai bản cùng `seq` thì bản đến sau bị phát hiện, thiết bị bị thu hồi và đệm bị xoá. Chỉ *phát hiện* chứ không *ngăn* (xem mục 9).
- Đệm tính bằng **độ lớn thật của bản mã**, không dựa vào `navigator.storage.estimate()` (mục 4.1).

### 4.1. Quản lý dung lượng (giống Spotify, YouTube)

Màn hình "Dung lượng đọc offline" trong "Thiết bị của tôi", theo từng máy:

- **Đã dùng / mức tối đa của máy này / chỗ trống còn lại của trình duyệt**; mỗi cuốn một dòng: tên, số trang đã lưu, dung lượng, lần đọc cuối.
- **Xoá từng cuốn**, **Xoá tất cả**; bật/tắt "Lưu trang để đọc nhanh" (tắt thì chỉ đọc online, không ghi gì).
- **Chọn mức tối đa** cho máy này (trượt: 100 MB, 300 MB, 1 GB, 2 GB; **300 MB là mặc định**, không phải mức cứng; trần do trường đặt bằng `OFFLINE_CACHE_MB_MAX`).
- **Đầy thì tự xoá cuốn lâu không đọc nhất** (theo `lần đọc cuối` của cuốn), chỉ xoá nguyên cuốn, không xoá lẻ trang giữa chừng; cuốn đang mở không bị xoá.
- Trình duyệt cho ít chỗ hơn mức đã chọn: mức hiệu lực = min(mức chọn, chỗ trống trình duyệt báo). Ghi bị `QuotaExceededError` thì: xoá cuốn lâu nhất rồi thử lại một lần; vẫn lỗi thì **bỏ qua việc lưu và vẫn hiển thị trang**, báo một dòng "Máy này hết chỗ, trang không được lưu".
- Số liệu đã dùng do app **tự cộng độ dài bản mã theo cuốn** (lưu trong bản ghi cuốn), `storage.estimate()` chỉ dùng để hiện "chỗ trống còn lại" và để cảnh báo. Lý do ở mục 9.
- iOS tự xoá dữ liệu: không sao, chỉ phải tải lại; máy chính bị xoá thì đi đường "Tôi không còn máy chính".

## 5. Dữ liệu

Thêm vào `docs/database/schema/35-access.sql` kèm tệp migration mới (lược đồ đã đóng băng); thêm kiểm tra vào `docs/database/verify/35-access.sql`:

```sql
CREATE TABLE access.reader_device (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  person_id    uuid NOT NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  public_key   bytea NOT NULL,                       -- ECDSA P-256, dạng SPKI
  is_primary   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  seq          integer NOT NULL DEFAULT 1,           -- bộ đếm mở khoá, phát hiện bản chép profile
  revoked_at   timestamptz,
  revoked_by   text CHECK (revoked_by IN ('self','primary','reset','librarian','idle')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);
-- một máy chính còn hiệu lực mỗi người; tối đa 3 máy còn hiệu lực kiểm trong mã, trong giao dịch có khoá dòng người
CREATE UNIQUE INDEX ON access.reader_device (tenant_id, person_id) WHERE is_primary AND revoked_at IS NULL;

CREATE TABLE access.device_request (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  person_id    uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('add','make_primary','reset')),
  public_key   bytea NOT NULL,
  device_name  text NOT NULL,
  device_id    uuid,                                  -- máy hiện có, với make_primary
  code_hash    bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  attempts     integer NOT NULL DEFAULT 0,
  expires_at   timestamptz NOT NULL,
  effective_at timestamptz,                           -- reset: thời điểm hết chờ 24 giờ
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','cancelled','expired','done')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);

ALTER TABLE access.policy ADD COLUMN offline_allowed boolean NOT NULL DEFAULT false;
```

Hai bảng mới có RLS theo `tenant_id` như mọi bảng nghiệp vụ. Thống kê đọc từ đệm: app ghi sự kiện đọc theo lô, gửi lúc mở app sau, kèm khoá idempotency. Máy chủ ghi `source='cache'` vào bộ đếm riêng, **không** dùng cho `READ_BURST_PAGES` hay hạn mức (giả mạo được); COUNTER vẫn đếm theo phiên mở. Bảng này thuộc thiết kế của T10, xem [analytics](analytics.md); nếu cần cột mới thì thêm migration riêng.

## 6. API và gateway

Cờ tính năng `offline_reading` (khai ở module access, mặc định tắt) cộng `access.policy.offline_allowed` của từng tài liệu. Cả hai bật thì `read-sessions/open` trả thêm `session.offline = true` và `session.fileId` cho tài liệu được bảo vệ; trình đọc chỉ dùng đệm khi `offline` đúng.

**API** (`access/devices.ts`, `devices.controller.ts`, cổng `access/public/devices.ts`). Người gọi là bạn đọc đã nối hồ sơ (`@Access('member')`); thiết bị chứng minh bằng chữ ký:

- **Bằng chứng thiết bị** (`X-Device-Proof: <deviceId>.<giờ ms>.<chữ ký base64>`): ECDSA P-256 SHA-256, định dạng P1363, trên chuỗi `<METHOD> <đường dẫn>|<giờ ms>`; giờ lệch quá 2 phút thì bỏ. Máy phải là máy còn hiệu lực của chính người gọi.
- `GET /v1/devices` → `{ enabled, limit: 3, devices: [{id, name, primary, createdAt, lastSeenAt}], requests: [{id, name, createdAt}], reset: {effectiveAt} | null }`. Lần gọi này cũng áp đặt lại đã hết thời gian chờ.
- `POST /v1/devices` `{name, publicKey}` → `{status: 'active', id, seq: 1, primary: true}` (máy đầu tiên) hoặc `{status: 'pending', requestId, code}` (máy thứ 2, 3, mã 6 số hiện trên máy mới); 409 `too_many` khi đủ 3 máy; 403 `disabled` khi cờ tắt.
- `GET /v1/devices/requests/:id` → `{status: 'pending'|'active'|'cancelled'|'expired'|'locked', id?, seq?}`; `active` là máy đã được duyệt.
- `POST /v1/devices/requests/:id/approve` `{code}` kèm bằng chứng của **máy chính**; sai mã 400 `bad_code`, quá 5 lần khoá yêu cầu (429 `locked`).
- `DELETE /v1/devices/:id` kèm bằng chứng của máy chính, hoặc của chính máy đó (tự gỡ). Máy chính chỉ gỡ được khi còn là máy duy nhất. Quá 3 lần gỡ trong 30 ngày: 429 `too_many_changes`.
- `POST /v1/devices/:id/make-primary` kèm bằng chứng của máy chính hiện tại.
- `POST /v1/devices/reset` (không cần bằng chứng, vì máy chính đã mất) → `{effectiveAt}` sau 24 giờ, gửi thông báo; `POST /v1/devices/reset/cancel` kèm bằng chứng của một máy còn hiệu lực. Khi hết thời gian chờ, mọi máy cũ bị thu hồi (`revoked_by = 'reset'`); máy đầu tiên đăng ký sau đó là máy chính.
- Thủ thư: `POST /v1/admin/readers/:person/devices/reset` thu hồi ngay (`revoked_by = 'librarian'`), ghi nhật ký kiểm toán.
- Việc nền hằng giờ: thu hồi máy không mở 90 ngày (`'idle'`), đánh dấu yêu cầu hết hạn.
- `POST /v1/media/grant` (chỉ gateway) thêm `purpose: 'cache_unlock'` với `deviceId, nonce, seq, sig`; trả `{ok: true, cache: true, tenantId, personId, fileId, deviceId, nextSeq, maxMb}` hoặc từ chối `device_unknown | device_revoked | bad_signature | fork_detected (409) | offline_off`. `PageGrant` thêm `personId`.
- `POST /v1/read-sessions/cache-events` `{ticket, events: [{page, at, key}]}` ghi lượt đọc từ đệm vào thống kê, nguồn `cache`; `key` là khoá idempotency.

**Gateway:**

- `POST /v1/cache/challenge` (Bearer vé) → `{nonce}`.
- `POST /v1/cache/unlock` `{deviceId, nonce, seq, sig}` (Bearer vé, cookie thiết bị) → `{key: base64, keyVersion, fileId, nextSeq, maxMb}`.
- `GET /v1/page/:n?cache=1&device=<uuid>` trả `application/octet-stream`: khối `[1][nonce 12][AES-256-GCM + tag]` của ảnh đã đóng dấu; vẫn qua đủ kiểm quyền, đếm trang và ngưỡng bùng nổ. Không có `cache=1` thì như cũ.
- Khoá chính đệm `content-cache-<v>.key` (32 byte) ở thư mục bí mật của gateway; API không có. Không có tệp thì `cache/unlock` trả 503 `no_cache_key` và trình đọc đọc online bình thường.
- Mã dùng chung ở `packages/storage/src/cache-crypto.ts` (cạnh `content-crypto.ts`).

## 7. TOTP: để WSO2 lo

UniLib **không giữ bí mật TOTP**. Khi trường bật bước xác thực thêm (cờ `device_step_up`, mặc định tắt), các việc nhạy cảm (đặt lại không chờ, chuyển máy chính khi máy chính vắng) chuyển người dùng sang WSO2 với `acr_values`, rồi kiểm `acr`/`amr` trong ID token trước khi bỏ qua 24 giờ chờ. Trang tài liệu WSO2 IS có mục "Request ACR from applications", "acr and amr" và "Add TOTP" ([acr-based adaptive auth](https://is.docs.wso2.com/en/next/guides/authentication/conditional-auth/acr-based-adaptive-auth/), [acr và amr](https://is.docs.wso2.com/en/next/guides/authentication/conditional-auth/acr-and-amr/)), nhưng tôi chưa đọc được phần thân trang nên **chưa xác nhận** tên `acr`, giá trị `amr` và cách ánh xạ. Việc này làm sau, thử với WSO2 thật của trường.

## 8. Cách làm và kiểm thử

Một nhánh, các commit theo thứ tự, **phụ thuộc PR #40 đã vào `develop`** (cần `PageReader`, gateway `pages.ts`, `content-crypto.ts`). Commit 1 đã có ở nhánh này.

| # | Commit | Chạy song song được |
|---|---|---|
| 1 | Đặc tả và plan (tệp này) | |
| 2 | Lược đồ + migration + kiểm tra CSDL (`reader_device`, `device_request`, `offline_allowed`), kiểu hợp đồng ở `packages/contracts` | Làm trước; mọi commit sau dựa vào |
| 3 | `cache-crypto.ts`, khoá chính đệm, thử vòng đi về/sai AAD | song song với 4, 5 |
| 4 | API sổ thiết bị: đăng ký, duyệt bằng mã, gỡ, chuyển vai trò, đặt lại, hạn mức đổi, email | song song với 3, 5 |
| 5 | Gateway: `cache/challenge`, `unlock`, `page?cache=1`, `read/events` (cần 2, 3) | |
| 6 | Trình đọc: "Thiết bị của tôi", luồng duyệt mã, lớp đệm trong `PageReader`, gửi sự kiện đọc (cần 4, 5) | |
| 7 | Bài thử trình duyệt, cập nhật `docs/05` và "Đã làm" | |

Bài thử bắt buộc:

- Mã hoá: vòng đi về; sửa 1 byte thì lỗi; nhầm trang, lượt mượn, máy thì lỗi.
- Thiết bị: máy đầu thành chính; máy thứ 4 bị từ chối; duyệt sai mã 5 lần thì khoá yêu cầu; gỡ quá 3 lần mỗi 30 ngày bị từ chối; `reset` chỉ hiệu lực sau 24 giờ (đẩy đồng hồ), máy chính cũ huỷ được; thủ thư đặt lại ngay.
- Gateway: thiếu chữ ký thiết bị thì không cấp khoá; hết hạn mượn, trả sớm, gỡ thiết bị thì `unlock` trả 403; `cache=1` vẫn bị ngưỡng bùng nổ; trang trong đệm không gọi máy chủ (đếm yêu cầu mạng).
- Trình duyệt thật (`apps/web/test/`): đọc, tải lại trang, trang đã đọc không phát sinh yêu cầu `/v1/page`; mượn hết hạn thì đệm bị xoá; đổi người đăng nhập thì đệm bị xoá; **không có phản hồi `%PDF`** như bài của bảo-ve-noi-dung.

Chạy `pnpm kiem-tra` đủ trước khi đẩy; không dựa vào CI.

## 9. Kết quả PoC (26/12/2026)

PoC (server Node nhỏ, trang đọc, kịch bản Playwright) chạy thật trên **Chromium headless**, sách giả 300 trang 1240×1754 WebP có watermark. Mã ở `unilib/poc-offline/` trong thư mục dự án, **không nằm trong kho mã**.

| Điểm cần chứng minh | Kết quả |
|---|---|
| Mã hoá, lưu trang đã đóng dấu vào IndexedDB, giải mã ra ảnh đúng | Đạt. 300 trang, bản mã ~150 KB/trang, tổng 45 MB |
| Đóng hẳn rồi mở lại: đọc từ đệm, không tải lại | Đạt. 0 yêu cầu `/page` tới server cho 300 trang; giải mã ~30 ms/trang |
| Không có khoá hay ảnh trần trên đĩa profile (cả HTTP cache) | Đạt. Quét 379 tệp: không khớp khoá (raw, hex, base64, base64url), không có chữ ký RIFF/WEBP |
| Rớt mạng khi đang mở | Đạt: khoá còn trong RAM nên đọc tiếp trang đã đệm |
| Mở lại khi mất mạng hẳn | Đạt như thiết kế: service worker mở được app, **không có khoá nên không đọc được** |
| Hết hạn mượn, trả sớm, gỡ thiết bị | Đạt: máy chủ không cấp khoá, app xoá đệm. Trả sớm dùng cùng đường với hết hạn |
| Mượn lại | Đạt: khoá và đệm mới, trang tải lại |
| Đổi tài khoản trên cùng profile | Đạt: xoá đệm; khoá của người khác không giải mã được bản mã |
| Duyệt máy mới từ máy chính; sai mã; máy thứ 4 | Đạt (mã 6 số, sai mã bị từ chối, máy 4 bị từ chối) |
| 30 ngày không gặp mạng | Đạt, nhưng xoá ở **lần mở sau**, không chạy ngầm |
| Chép profile sang máy khác | **Không ngăn được**: bản chép mở khoá và đọc được. **Phát hiện được** nhờ `seq`: bản gốc mở sau bị báo `fork_detected`, thiết bị bị thu hồi, đệm xoá. Đã đưa vào thiết kế (mục 4) |
| `storage.estimate()` | Chromium: lệch ~1% so với tổng bản mã tự đếm (15,06 MB so với 14,99 MB cho 100 trang), xoá xong trả lại ~14,9 MB. **Chỉ là ước lượng**, và API cố ý làm mờ số liệu; Firefox/Safari chưa đo nên vẫn tự đếm byte |
| Hết quota | Đạt phần chịu lỗi: ép quota nhỏ bằng CDP, 102 lần ghi báo `QuotaExceededError` nhưng cả 150 trang vẫn hiển thị online. Lưu ý `estimate().quota` **không phản ánh** mức ép, nên không thể chỉ dựa vào nó để biết sắp hết chỗ; phải bắt lỗi khi ghi |
| `navigator.storage.persist()` | Chromium headless trả `false`; không dựa vào nó (thiết kế vốn chịu được mất đệm) |

**Chưa kiểm chứng được:** Firefox và WebKit (môi trường chỉ có Chromium; WebKit của Playwright cũng không phải iOS Safari thật); iOS Safari thật, việc iOS tự xoá dữ liệu và hạn mức thực trên điện thoại; PWA cài vào màn hình chính; WSO2 của trường và TOTP; hiệu năng và dung lượng trên máy yếu; sách quét thật (PoC dùng nền nhiễu cho cỡ ~150 KB/trang, lớn hơn con số giả định ~100 KB); độ an toàn của khoá không xuất được trước người có quyền đọc đĩa (khoá thiết bị nằm trong profile).

## 10. Đã làm / Chưa làm

**Đã làm (cờ `offline_reading` mặc định tắt; mỗi tài liệu còn cần `offline_allowed`):**

- Lược đồ + migration `0002-doc-offline.sql`: `access.reader_device`, `access.device_request`, `access.policy.offline_allowed`; kiểm tra trong `verify/35-access.sql`.
- API `v1/devices` (danh sách, đăng ký bằng mã 6 số, duyệt, gỡ, đổi máy chính, đặt lại sau 24 giờ, huỷ), `v1/admin/readers/:person/devices/reset` cho thủ thư, việc nền gỡ máy 90 ngày không dùng, email báo thay đổi (gửi sau khi commit). Thiếu chữ ký máy thì 428 `proof_required`. Phát hiện chép profile (`seq` lệch) thì thu hồi máy với `revoked_by='fork'`, chỉ ghi audit, không gửi email.
- Gateway: `GET /v1/page/:n?cache=1&device=`, `POST /v1/cache/challenge`, `POST /v1/cache/unlock`; khoá chủ `content-cache-<v>.key` trong SECRETS_DIR của gateway.
- Cấu hình `OFFLINE_*` (số máy, số lần đổi, giờ chờ, ngày không dùng, MB mặc định và tối đa). Chưa có trong README: người điều phối thêm khi gộp vào `main`, cùng dòng `content-cache-1.key`.
- Web: đệm IndexedDB mã hoá, khoá chỉ trong RAM, màn hình thiết bị và dung lượng (mục 4.1), xoá đệm khi hết hạn/đổi người; đếm trang đọc từ đệm ẩn danh (`cache-events`).
- Bài thử: gateway 12 bài offline, web 5 bài đơn vị + 8 bài trình duyệt giả lập, `pnpm kiem-tra` đạt trọn.

**Chưa làm:** tải trước cả cuốn (cần ngưỡng riêng); đệm lớp chữ trợ năng; kiểm Firefox, WebKit, iOS thật và PWA trên màn hình chính (mục 9); bài trình duyệt offline trên chồng thật (hiện chỉ có bản giả lập); TOTP qua WSO2 và `device_step_up`; lấy `amr` thật từ WSO2 của trường; số liệu giả định (3 máy, 3 lần đổi mỗi 30 ngày, 24 giờ chờ, 300 MB mặc định, 30 ngày không mở thì xoá đệm, 90 ngày không dùng thì gỡ đăng ký) chờ trường xác nhận; EPUB, âm thanh, video.
