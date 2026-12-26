# Bảo vệ nội dung số: phát trang mã hoá, khoá theo từng tài liệu

Đặc tả cho việc chặn tải và ghép lại tệp khi đọc online. Thay phần "Phát ảnh trang" còn thiếu ở [mục 5.3](../05-bao-mat.md#53-bảo-vệ-nội-dung-số). Chỗ ghi **Giả định** là mặc định do nhóm phát triển chọn, đổi được mà không sửa thiết kế.

## 1. Vấn đề

Trình đọc hiện nhận **PDF gốc** theo từng dải byte rồi pdf.js ghép lại trong trình duyệt. Mọi chặn tải đều nằm ở giao diện hoặc ở cổng `/v1/download`; người dùng DevTools gọi `/v1/content` bằng script là ghép được cả tệp sạch dấu, vì watermark chỉ phủ bằng CSS.

Mã hoá riêng nó không giải quyết: nếu trình duyệt nhận được khoá để giải mã PDF thì người dùng vẫn lấy được PDF. Vì vậy thiết kế dưới đây đặt **việc giải mã và đóng dấu ở máy chủ**, trình duyệt chỉ nhận ảnh một trang đã đóng dấu theo người đọc.

## 2. Phạm vi

- **Tài liệu được bảo vệ** (`protected`): lệnh `decide` trả `no_download`, tức mức `read_online`, `controlled_loan`, `authenticated` không cho tải, và bản xem thử của người duyệt luận văn ([docs/13](../13-nop-duyet-luan-van.md)).
- **Giữ nguyên cách cũ:** tài liệu `open` và `authenticated` cho phép tải (bản thân đã tải được thì phát ảnh trang là vô ích), DSpace/OAI-PMH (chỉ phát tệp mở).
- Chỉ PDF. EPUB, âm thanh, video không thuộc phần này.

## 3. Học từ các bên lớn, và phần lấy

| Nguồn | Cách làm | Lấy gì |
|---|---|---|
| [Readium LCP 1.0](https://readium.org/lcp-specs/releases/lcp/latest) | Nội dung mã hoá bằng khoá riêng của từng tài liệu; khoá này được bọc bằng khoá người dùng, đặt trong giấy phép có hạn, thu hồi/gia hạn được | Khoá theo tài liệu, giấy phép ngắn hạn gắn người. **Không lấy** việc giao khoá cho máy khách, vì trên web máy khách là kẻ cần chặn |
| [AWS KMS envelope encryption](https://docs.aws.amazon.com/kms/latest/developerguide/workflow.html), [key hierarchy](https://docs.aws.amazon.com/kms/latest/cryptographic-details/key-hierarchy.html) | Khoá dữ liệu (DEK) mã hoá nội dung, khoá bọc (KEK) mã hoá DEK; xoay KEK chỉ bọc lại DEK, không mã hoá lại nội dung | Phân cấp KEK/DEK, xoay khoá không đụng nội dung |
| [Kindle Cloud Reader](https://noh.am/en/posts/kindle-web-reader-pages/) | Phát trang đã dựng sẵn ở máy chủ (ảnh, phông chữ xáo trộn), không phát tệp sách | Máy chủ dựng trang, trình duyệt không bao giờ có tệp |
| Widevine/EME (Netflix, Disney+) | Giải mã trong mô-đun phần cứng của trình duyệt | **Không dùng được** cho PDF/ảnh trên web; ghi lại để khỏi nhắc lại |
| Google Play Books | Sách quét phát từng trang ảnh, văn bản qua lớp riêng | Ảnh theo trang, lớp chữ tách riêng cho trợ năng |

Kết luận: **khoá không bao giờ rời máy chủ**. "Khoá có hạn cho từng đầu sách" được cài thành: (1) DEK riêng cho từng tệp, bọc bằng KEK có phiên bản; (2) quyền xem trang là **giấy phép ngắn hạn** (vé 5 phút, gắn người, trình duyệt, lượt mượn), hỏi lại ở mỗi trang; (3) thu hồi bằng cách xoá/đánh dấu thu hồi khoá.

## 4. Kiến trúc

```mermaid
flowchart LR
  w[Worker: dựng trang] -->|PDF đọc| fp[file-processor render<br/>cách ly]
  fp -->|ảnh WebP từng trang| w
  w -->|AES-256-GCM, DEK riêng| s[(SeaweedFS serving<br/>pages/fileId/n)]
  w -->|DEK bọc bằng KEK| db[(repository.file_key)]
  b[Trình đọc] -->|vé + cookie thiết bị| g[Media Gateway]
  g -->|hỏi quyền trang n| a[API]
  a -->|ok + DEK đã bọc + chữ dấu| g
  g -->|tải khối mã hoá| s
  g -->|giải mã bằng KEK,<br/>đóng dấu pixel| b
```

Phân quyền khoá: **KEK nằm ở thư mục bí mật của worker và gateway, API không có**. API chỉ giữ DEK đã bọc, nên chiếm được API cũng không mở được nội dung.

### 4.1. Khoá

- KEK: 32 byte ngẫu nhiên, tệp `content-kek-<phiên bản>.key` trong thư mục bí mật (cùng cách `ObjectStorage` đọc khoá S3). Nhiều phiên bản cùng tồn tại; phiên bản mới nhất dùng để bọc khoá mới.
- DEK: 32 byte ngẫu nhiên cho **mỗi tệp `page_images`**.
- Bọc DEK: AES-256-GCM, nonce 12 byte, AAD = `"dek:" + tenant_id + ":" + file_id`. Lưu `kek_version`, `nonce`, `wrapped` (gồm tag).
- Mã hoá trang: AES-256-GCM, nonce 12 byte ngẫu nhiên mỗi trang, AAD = `"page:" + file_id + ":" + số trang`. Định dạng khối: `[1 byte phiên bản = 1][12 byte nonce][bản mã + tag 16 byte]`. Ghép nhầm trang hay nhầm tệp thì giải mã thất bại.
- Xoay KEK: lệnh vận hành bọc lại mọi DEK bằng phiên bản mới, không động tới ảnh. Xoay DEK của một tệp: dựng lại cả tệp (hiếm, khi nghi lộ).
- Thu hồi (crypto-shredding): `revoked_at` khác NULL hoặc xoá dòng `file_key` thì gateway từ chối mọi trang, dù khối mã hoá còn trong kho.

### 4.2. Dữ liệu

Thêm vào `docs/database/schema/30-repository.sql` và tệp migration mới:

```sql
-- Bản dựng trang của một bản đọc: role = 'page_images' trong repository.file (cùng digital_object_id và version với bản 'reading').
-- file.processing = {"render": {"width":1240,"format":"webp","quality":78}, "outline": [{"title":"…","page":3,"children":[…]}]}
CREATE TABLE repository.page_image (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  file_id   uuid NOT NULL,                     -- tệp role 'page_images'
  page      integer NOT NULL CHECK (page > 0),
  width     integer NOT NULL CHECK (width > 0),
  height    integer NOT NULL CHECK (height > 0),
  byte_size integer NOT NULL CHECK (byte_size > 0),   -- khối đã mã hoá
  PRIMARY KEY (tenant_id, file_id, page),
  FOREIGN KEY (tenant_id, file_id) REFERENCES repository.file ON DELETE CASCADE
);
CREATE TABLE repository.file_key (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  file_id     uuid NOT NULL,
  kek_version integer NOT NULL CHECK (kek_version > 0),
  nonce       bytea NOT NULL CHECK (octet_length(nonce) = 12),
  wrapped     bytea NOT NULL CHECK (octet_length(wrapped) = 48),   -- 32 byte khoá + 16 byte tag
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  PRIMARY KEY (tenant_id, file_id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES repository.file ON DELETE CASCADE
);
```

Bảng có RLS theo `tenant_id` như mọi bảng nghiệp vụ. Quyền mức bảng của `unilib_app` là chung cho cả schema (`99-bao-ve.sql`), nên "API chỉ đọc" là quy ước của mã: chỉ worker ghi hai bảng này, và API chỉ có `SELECT` trong mã của nó. Thêm kiểm tra vào `docs/database/verify/30-repository.sql`.

Khối ảnh nằm ở bucket `serving`, khoá `<objectId>/<version>/pages/<số trang>`.

### 4.3. Dựng trang (worker)

- Chế độ mới `render` của `apps/file-processor/processor.py`: đọc PDF từ stdin, dựng từng trang bằng pypdfium2 (đã có trong ảnh), rộng **1240 px** (trang cao hơn 3 lần rộng thì giới hạn cao 3720 px), WebP chất lượng 78, trần 2000 trang và thời gian như OCR. Trả một dòng JSON `{pages:[{page,width,height,bytes}], outline:[…]}` rồi các khối ảnh nối nhau, cùng cách `answer()` đang làm. Container cách ly như các bước khác.
- Việc nền mới trong `modules/repository`: tìm tệp `reading` chưa có `page_images` cùng phiên bản, dựng, mã hoá từng trang bằng DEK mới, ghi kho, rồi ghi `file`, `page_image`, `file_key` **trong một giao dịch**. Chết giữa chừng thì lượt sau làm lại (khối đã ghi đè được). Việc này cũng **bù cho tài liệu đã nạp trước đây**; lệnh vận hành `pnpm --filter @unilib/api render-pages [--object <id>]` ép dựng.
- Tài liệu chưa dựng xong mà bạn đọc mở: trình đọc báo "Tài liệu đang được chuẩn bị, thử lại sau ít phút", **không** lùi về PDF gốc.
- Dung lượng (**Giả định**): ~100 KB mỗi trang, sách 300 trang ≈ 30 MB, thêm bản gốc và bản đọc PDF. CPU dựng: vài trăm ms mỗi trang trong worker, không ảnh hưởng người đọc.

### 4.4. Phát trang (API + gateway)

API (`access/read-sessions.ts`, `reading.controller.ts`, `media.controller.ts`):

- `open()` thêm trường `mode: 'pages' | 'pdf'` trong `session`. Tài liệu `protected` thì `mode='pages'` và kèm `pages`, `sizes: [[w,h],…]`, `outline`. Chưa có bản dựng: `503` kèm mã `preparing`.
- `GrantRequest.purpose` thêm `'page'` và trường `page`. Với tài liệu `protected`: `content` và `download` trả `403 protected` (gateway không bao giờ phát PDF của tài liệu này). Với `page`, câu trả lời gồm `fileId, storageKey, width, height, kekVersion, nonce, wrapped (base64), watermark` (chữ đóng dấu) và `delayMs`.
- Quyền hỏi lại **mỗi trang**: hết hạn mượn, gỡ tài liệu, khoá tài khoản, `revoked_at` có hiệu lực ngay.
- Đếm nhịp: mỗi trang tính 1 trang vào `access.read_usage`. Thêm **ngưỡng bùng nổ**: tổng trang của một tài liệu trong 20 phút gần nhất vượt `READ_BURST_PAGES` (**Giả định** 150, đặt được bằng biến môi trường) thì trả `429 too_fast`, `retryAfter` 600. Người đọc thật hiếm khi vượt 7 trang/phút kéo dài; kéo cả cuốn bằng script thì bị chặn ở trang thứ 150 và để lại dấu vết. Trang đã tải lại (lật qua lại) vẫn tính; trình đọc giữ cửa sổ ±2 trang trong bộ nhớ để không gọi lại.
- Văn bản cho trợ năng và tìm kiếm: `POST /v1/read/text {ticket, page}` trả chữ của một trang, **tính như một trang đọc** vào cùng hạn mức và ngưỡng bùng nổ. Tìm trong tài liệu dùng lại `POST /v1/read/search` đã có (đoạn trích ≤ 240 ký tự).

Gateway (`apps/media-gateway`):

- `GET /v1/page/:n` (Bearer vé, cookie thiết bị, Origin như cũ): hỏi quyền → tải khối mã hoá từ kho → mở DEK bằng KEK trong thư mục bí mật (giữ DEK trong bộ nhớ tối đa 60 giây) → giải mã → **đóng dấu pixel** bằng `sharp`: dòng chữ `watermark` lặp chéo mờ phủ cả trang, thêm một dải chân trang đọc được; mã hoá lại WebP → trả `image/webp`, `cache-control: private, no-store`. Mỗi bạn đọc nhận ảnh khác byte, nên ảnh rò rỉ truy ngược được về người đọc và thời điểm.
- Phông: dấu chữ dựng bằng SVG qua librsvg của `sharp`, tìm phông hệ thống `DejaVu Sans` rồi `Liberation Sans`. Máy hay ảnh Docker chạy gateway phải cài một trong hai (Ubuntu/Debian: `fonts-dejavu-core`); thiếu thì chữ dấu thành ô vuông hoặc mất. Đã dựng thử ảnh mẫu, kể cả chữ tiếng Việt có dấu, hiển thị đúng với DejaVu Sans.
- Chữ đóng dấu: `BD-<8 ký tự cuối mã người>` + giờ UTC tới phút + mã phiên rút gọn. Không in họ tên hay email (như hiện nay).
- Không giữ ảnh đã giải mã trên đĩa; không cache ảnh đã đóng dấu.
- Khoá giải mã sai/khối bị sửa → `502`, ghi nhật ký, không lộ nội dung lỗi.

### 4.5. Trình đọc (apps/web)

- `reading.mode === 'pages'` dùng `PageReader` mới; `'pdf'` giữ trình đọc pdf.js hiện có. Dùng chung thanh công cụ, tìm kiếm, mục lục, ghi chú.
- Ảnh tải bằng `fetch` kèm `Authorization` rồi hiện từ `blob:` URL (huỷ ngay khi trang rời cửa sổ ±2). Bố cục dựng sẵn từ `sizes`, nên cuộn mượt khi ảnh chưa tới.
- Không chọn/chép chữ trên trang, tắt kéo thả và menu chuột phải trên ảnh, in chỉ ra dòng "Trình đọc không hỗ trợ in" (đã có).
- **Trợ năng:** nút "Chế độ văn bản" (và tự mở khi phát hiện trình đọc màn hình đang dùng `aria` trên vùng trang) lấy chữ từng trang qua `/v1/read/text`, hiện trong vùng `aria-live="polite"` gắn `lang="vi"`, ẩn khỏi mắt thường nhưng đọc được bằng trình đọc màn hình. Chỉ tải chữ trang đang xem.
- Tìm: dùng tìm kiếm máy chủ, nhảy tới trang có kết quả; **chưa tô sáng được chữ trên ảnh** (cần toạ độ từ, xem "Chưa làm").
- Ghi chú: chỉ ghi chú theo trang, không trích dẫn đoạn chữ (không còn chọn chữ).

## 5. Mô hình đe doạ

| Cách tấn công | Trước | Sau |
|---|---|---|
| Gọi `/v1/content` bằng script, ghép PDF | Được | **Chặn** (`403 protected`); không còn PDF nào trên đường truyền |
| Nút Tải về, `/v1/download` | Chặn | Chặn |
| Xoá watermark CSS bằng DevTools | Được | **Không còn** (đóng vào ảnh) |
| Chép vé và gọi từ máy khác | Chặn | Chặn |
| Kéo từng trang ảnh bằng script | n/a | Được ≤ ngưỡng bùng nổ, mỗi ảnh có dấu truy được; vượt ngưỡng bị chặn và ghi nhật ký |
| Lấy khoá từ DevTools | n/a | Không có khoá nào ở trình duyệt |
| Chiếm API hoặc đọc CSDL | Thấy tệp (qua gateway) | Chỉ thấy DEK đã bọc; cần KEK của worker/gateway |
| Rò rỉ khối mã hoá trong kho | PDF đọc được | Vô dụng khi không có KEK; thu hồi bằng xoá khoá |
| Chụp màn hình, ghi hình, chụp bằng điện thoại | Không chặn được | **Không chặn được.** Chỉ truy được nhờ dấu |
| OCR ảnh đã kéo để lấy chữ | n/a | Làm được nếu kéo đủ trang; bị ngưỡng bùng nổ làm chậm |
| Tìm toàn văn lần lượt để lấy chữ | Đoạn ≤ 240 ký tự, chưa tính hạn mức | Vẫn đoạn ngắn; `/v1/read/text` tính vào hạn mức |

Nói thẳng: người kiên nhẫn đọc cả cuốn trong nhiều giờ rồi chụp màn hình từng trang vẫn lấy được bản sao; bản sao mang dấu của họ. Không công nghệ web nào chặn được việc này; mục tiêu là làm nó chậm, tốn công và truy được.

## 6. Cách làm và kiểm thử

Một nhánh, các commit theo thứ tự: tài liệu và đặc tả; lược đồ, migration, kiểm tra CSDL; thư viện mã hoá phong bì (`packages/storage/src/content-crypto.ts`); chế độ `render` của file-processor; việc nền dựng trang và lệnh vận hành; API và gateway; trình đọc; bài thử trình duyệt và cập nhật docs/05.

Bài thử bắt buộc:

- Mã hoá: vòng đi về, sửa 1 byte thì lỗi, sai AAD (nhầm trang/tệp) thì lỗi, bọc lại bằng KEK mới vẫn giải mã được, thu hồi thì từ chối.
- Gateway: `/v1/page/n` đúng quyền; `/v1/content` và `/v1/download` của tài liệu `protected` bị từ chối; hai bạn đọc nhận hai ảnh khác byte; hết hạn mượn dừng ngay ở trang kế; vé ở máy khác bị chặn; ngưỡng bùng nổ trả 429.
- Worker: dựng một PDF thật trong container, kiểm số trang, kích thước, khối giải mã được.
- Trình duyệt thật (`apps/web/test/doc-online.mjs`): mở tài liệu `read_online`, ghi mọi phản hồi mạng, **khẳng định không có phản hồi nào bắt đầu bằng `%PDF`**; thử gọi `/v1/content` từ console trang đọc nhận 403; thử kéo 200 trang nhận 429; đóng dấu hiển thị đúng mã bạn đọc (so điểm ảnh giữa hai người); chế độ văn bản trả đúng chữ.

## 7. Đã làm / Chưa làm

**Đã làm:**

- Chế độ `render` của `apps/file-processor/processor.py` và phương thức `FileProcessor.render` (container cách ly): ảnh WebP rộng 1240 px, mục lục từ pypdfium2, trần 2000 trang, hết giờ theo trang.
- Việc nền `PageRendering` (`modules/repository/page-render.ts`): dựng, mã hoá từng trang, ghi kho và `file`, `page_image`, `file_key`; bù cho tài liệu đã nạp trước đây; thiếu KEK thì bỏ qua và ghi cảnh báo. Dòng `file` role `page_images` được giữ chỗ bằng `scan_status = 'pending'` trong lúc dựng (chặn hai worker cùng dựng, quá 2 giờ thì coi worker đã chết); **chỉ dòng `clean` là đã dựng xong**, nơi khác đọc `page_images` phải lọc `scan_status = 'clean'`. `sha256` của tệp là SHA-256 của dãy băm từng khối đã mã hoá, nên kiểm toàn vẹn không cần KEK. Tài liệu hỏng thì nghỉ 10 phút, 30 phút, 2 giờ, 6 giờ rồi thử lại (nhớ trong một tiến trình worker).
- Nạp phiên bản mới thì xoá bản dựng cũ (dòng CSDL trong giao dịch nạp, khối trong kho ngay sau đó).
- Lệnh vận hành `pnpm --filter @unilib/api render-pages [--object <id>] [--truong <mã>]` và `rewrap-keys [--truong <mã>]`.

- API và cổng phát tệp (mục 4.4):
  - `POST /v1/read-sessions`: tài liệu `protected` trả `mode: 'pages'` kèm `pages`, `sizes`, `outline`; chưa dựng xong hoặc khoá bị thu hồi thì `503 {reason:'preparing'}`, không mở phiên, không giữ chỗ mượn. Tài liệu còn lại `mode: 'pdf'`, giữ nguyên.
  - `POST /v1/media/grant`: `purpose: 'page'` kèm `page`; kiểm quyền như `content` ở mọi bước, kiểm trang trong khoảng, `revoked_at`; trả khoá đã bọc và chữ đóng dấu. `content` và `download` của tài liệu `protected` trả `403 protected`; `page` của tài liệu thường trả `403 not_protected`.
  - Nhịp đọc: mỗi trang tính 1 trang vào `read_usage` (giữ trần giờ); ngưỡng bùng nổ `READ_BURST_PAGES` (mặc định 150) cho một tài liệu trong hai khe 10 phút gần nhất, vượt thì `429 too_fast`, `retryAfter` 600, không cộng, ghi `console.warn` JSON (`read_burst`: trường, tài liệu, mã bạn đọc, không tên người).
  - `POST /v1/read-sessions/text {ticket, page}`: chữ một trang cho trợ năng, chỉ tài liệu `protected` đã dựng xong; tính chung hạn mức và ngưỡng bùng nổ.
  - `GET /v1/page/:n` ở cổng: vé, cookie thiết bị, Origin; KEK nạp một lần từ thư mục bí mật (ở lần cần đầu); DEK giữ tối đa 60 giây, tối đa 500 mục; đóng dấu bằng `sharp` (chữ chéo mờ khoảng 12% cộng dải chân trang), WebP chất lượng 78; không ghi đĩa; khối hỏng hay nhầm khoá thì `502 unavailable`, nhật ký không có nội dung.
- Bài thử: `apps/media-gateway/test/media.test.ts` (nhóm "Ảnh trang của tài liệu được bảo vệ") và `pages.test.ts`, dựng khối trang thật bằng `sharp` + `encryptPage` ghi vào SeaweedFS.

- Giao diện (`apps/web`): `ReadingSession` nhận `mode`, `pages`, `sizes`, `outline`, có `page(n)` (ảnh trang, gia hạn vé tối đa 3 lần, chờ `retry-after` khi 429 `too_fast`) và `pageText(n)`; mở mà `503 preparing` thì hiện "Tài liệu đang được chuẩn bị" kèm nút Thử lại.
- `PageReader` (`components/page-reader.tsx`): bố cục dựng sẵn từ `sizes`, chỉ giữ ảnh trang trong ±2 quanh trang đang xem (nhả `blob:` khi ra ngoài hoặc khi huỷ), mục lục từ `outline`, tìm tới mức trang, ghi chú theo trang, nhớ trang đang đọc, không có nút Tải về, không phủ dấu mờ CSS. `Reader` chỉ chọn nhánh, nhánh PDF.js giữ nguyên.
- Trợ năng: vùng trang `role="document"`, nút "Chế độ văn bản" (`aria-pressed`) lấy chữ trang đang xem qua `/v1/read-sessions/text` vào vùng `aria-live="polite" lang="vi"`, thông báo "Đang tải trang n", bàn phím đầy đủ, tôn trọng `prefers-reduced-motion`.
- Bài thử trình duyệt thật `apps/web/test/doc-online.mjs` có kịch bản chế độ trang (viết theo hợp đồng, chạy cùng API và gateway).

**Chưa làm:**

- Tự bật chế độ văn bản khi phát hiện trình đọc màn hình (chưa có cách phát hiện đáng tin).
- Toạ độ từng từ để tô sáng kết quả tìm và chọn chữ có kiểm soát (cần lớp chữ có toạ độ từ OCR hoặc từ PDF).
- Dấu pháp y vô hình (steganography) trên ảnh để truy ngược khi ảnh bị cắt bỏ chân trang.
- Đóng dấu khi **tải về** của tài liệu cho phép tải.
- Đọc ngoại tuyến bằng ứng dụng (LCP): vẫn chỉ đầu tư khi hợp đồng ebook yêu cầu.
- Giữ KEK trong HSM hay KMS của đám mây thay cho tệp bí mật.
