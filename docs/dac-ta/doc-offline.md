# Đọc offline: lưu đệm mã hoá trên máy, thiết bị chính

Đặc tả cho việc bạn đọc **không phải tải lại từ máy chủ** những trang đã đọc. Phần nối tiếp của bảo vệ nội dung số (`bao-ve-noi-dung.md`, PR #40, chưa vào `develop` nên chưa liên kết được). Chỗ ghi **Giả định** là mặc định do nhóm phát triển chọn, đổi được mà không sửa thiết kế. Viết ngày 26/12/2026; **chưa có mã**.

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
- Máy chính **gỡ** máy khác, **chuyển vai trò** chính sang máy khác (máy kia xác nhận lại bằng mã). Máy thường chỉ tự gỡ chính nó. Không gỡ được máy chính; muốn gỡ thì chuyển vai trò trước.
- **Máy chính không ở gần** (mất, hỏng, đã xoá dữ liệu): bấm "Tôi không còn máy chính". Hệ thống ghi một yêu cầu `reset` **có thời gian chờ 24 giờ** và báo vào email của bạn đọc. Máy chính cũ còn dùng được thì huỷ yêu cầu bằng một lần bấm. Hết 24 giờ thì mọi thiết bị cũ bị thu hồi, máy đang yêu cầu thành máy chính. Thủ thư xác minh người ngay (thẻ, giấy tờ) rồi bấm "Đặt lại thiết bị" để bỏ qua thời gian chờ.
- Sau này có TOTP (mục 7) thì xác thực xong **bỏ qua** 24 giờ chờ, không cần thủ thư.
- **Chống đổi máy liên tục:** gỡ hoặc thu hồi tối đa **3 lần mỗi 30 ngày** (Giả định; tính theo bản ghi `revoked_at`). Đặt lại do thủ thư không tính vào hạn mức. Thiết bị không dùng 90 ngày tự thu hồi.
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

- **Khoá đệm** = `HKDF-SHA256(khoá chính đệm, "cache" || tenant || person || device || loan || file)`, 32 byte. **Tính ra, không lưu CSDL.** Khoá chính đệm `content-cache-<v>.key` nằm ở thư mục bí mật của gateway (cùng cách KEK trong bảo-ve-noi-dung); API không có. Có phiên bản để xoay.
- **Cấp khoá chỉ cho người giữ khoá riêng của thiết bị:** máy chủ gửi thử thách ngẫu nhiên, máy ký bằng khoá thiết bị. Chép cookie sang máy khác không đủ.
- Khối đệm: `[1 byte phiên bản][12 byte nonce][AES-256-GCM, tag 16 byte]`; AAD = `"cache:" + file + ":" + loan + ":" + trang + ":" + device`. Ghép nhầm trang, nhầm lượt mượn, nhầm máy thì giải mã thất bại.
- `GET /v1/page/:n?cache=1` đi qua đủ kiểm tra quyền, đếm trang và ngưỡng bùng nổ như trang thường, chỉ khác bước cuối: đóng dấu xong thì mã hoá bằng khoá đệm thay vì trả ảnh trần. Máy chưa đăng ký không dùng được `cache=1`.
- Trình đọc: có trong đệm thì giải mã trong RAM, vẽ ra `blob:`, **không gọi máy chủ**; chưa có thì tải, hiện, đồng thời lưu bản mã. Đệm theo khoá `(file, loan, trang)`.
- **Hết hạn mượn, trả sớm, gỡ thiết bị, lượt mượn bị thu hồi:** `unlock` trả 403; app xoá mọi đệm của lượt mượn đó. Vì mỗi lần mở đều kiểm nên **không có độ trễ thu hồi**.
- Mượn lại: `loan` khác nên khoá và đệm khác; đệm cũ bị xoá, tải lại với watermark mới.
- Đệm trên máy quá **30 ngày không gặp mạng** thì xoá. Xoá theo ít dùng nhất khi vượt `OFFLINE_CACHE_MB` (Giả định 300 MB mỗi máy, ~100 KB mỗi trang).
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

- API (`access/devices.ts`, `devices.controller.ts`, cổng `access/public/devices.ts`): `GET /v1/devices`, `POST /v1/devices/requests` (thêm), `POST /v1/devices/requests/:id/approve|cancel`, `DELETE /v1/devices/:id`, `POST /v1/devices/:id/make-primary`, `POST /v1/devices/reset`. Mọi endpoint khai `@Access`; thủ thư có `POST /v1/admin/readers/:person/devices/reset` kèm nhật ký kiểm toán.
- Gateway: `POST /v1/cache/challenge`, `POST /v1/cache/unlock`, tham số `cache=1` của `/v1/page/:n`, `POST /v1/read/events`.
- Mã dùng chung mã hoá ở `packages/storage/src/cache-crypto.ts` (cạnh `content-crypto.ts`).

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

## 9. Đã làm / Chưa làm

**Đã làm:** đặc tả và plan này.

**Chưa làm:** toàn bộ mã (mục 8); tải trước cả cuốn (cần ngưỡng riêng); đệm lớp chữ trợ năng; TOTP qua WSO2 và `device_step_up`; lấy `amr` thật từ WSO2 của trường; số liệu giả định (3 máy, 3 lần đổi mỗi 30 ngày, 24 giờ chờ, 300 MB, 90 ngày không dùng) chờ trường xác nhận; EPUB, âm thanh, video.
