# 13. OCR tiếng Việt, làm sạch PDF và tìm trong toàn văn

Đặc tả cho việc 3 ở [mục 12.2](12-tien-do.md#122-chưa-làm-theo-thứ-tự-đề-xuất). Bổ sung cho [mục 5.4](05-bao-mat.md#54-xử-lý-tệp-nộp) (xử lý tệp nộp) và [mục 1.7](01-kien-truc.md#17-tìm-kiếm) (tìm kiếm). Chỗ nào ghi **Giả định** là mặc định do nhóm phát triển chọn khi chưa có ý kiến nhà trường; đổi được mà không phải sửa thiết kế.

## 13.1. Mục tiêu

1. Bản quét (chỉ có ảnh trang) có lớp chữ tiếng Việt: bạn đọc tìm được, người khiếm thị nghe đọc được ([mục 2.2](02-chuc-nang.md), WCAG).
2. PDF có mã JavaScript, tệp đính kèm hay hành động tự chạy không bị từ chối nữa mà được **gỡ khỏi bản đọc**; bản gốc giữ nguyên.
3. Ô tìm của cổng tìm cả trong nội dung, hiện đoạn trích và số trang khớp. Trong trình đọc, tìm cả tài liệu mà không phải tải hết tệp.

Không thuộc phần này: EPUB, âm thanh, video; tách trang thành ảnh để phát (lớp phát ảnh trang ở mục 5.3); tìm theo nghĩa bằng vector; OCR chữ viết tay.

## 13.2. Quy trình

```mermaid
flowchart TD
  up[Thủ thư tải PDF<br/>hoặc lệnh ingest] --> q[(Khu cách ly)]
  q --> av[Worker: quét ClamAV,<br/>băm SHA-256]
  av -->|nhiễm| rej1[Từ chối, giữ 7 ngày]
  av --> ins[Mở thử bằng PDF.js<br/>trong tiến trình con]
  ins -->|hỏng, có mật khẩu| rej2[Từ chối, nói rõ lý do]
  ins --> clean[Container 1: làm sạch<br/>gỡ mã chạy, dựng lại bằng qpdf,<br/>đọc chữ từng trang]
  clean -->|không gỡ hết, quá phức tạp| rej2
  clean -->|có trang ít chữ mà có ảnh| ocr[Container 2: OCR<br/>Tesseract vie+eng]
  clean -->|mọi trang đã có chữ| store
  ocr -->|xong| store[Cất bản gốc và bản đọc,<br/>ghi tệp, chữ từng trang<br/>trong một giao dịch]
  ocr -->|quá giờ, quá bộ nhớ| store
  store --> trg[Trigger ghi hàng đợi<br/>discovery.page_queue]
  trg --> idx[Worker: chỉ mục trang<br/>trong OpenSearch]
  idx --> s1[Ô tìm của cổng:<br/>đoạn trích, số trang]
  store --> s2[Trình đọc:<br/>tìm trong bản đang mở]
```

- Mỗi bước container là **một container mới**, chạy xong tự xoá. Hai bước tách nhau để OCR hỏng không làm mất kết quả làm sạch.
- Bộ xử lý hỏng (thiếu ảnh, máy chủ container dừng) thì lượt tải **được thử lại** theo nhịp sẵn có (5 × 2ⁿ giây, tối đa 7 lần), không từ chối tệp của thủ thư.
- OCR quá giờ hay vượt trần bộ nhớ: tệp vẫn được nhận với bản đã làm sạch, ghi `ocrProblem`, thủ thư thấy lời nhắc tách nhỏ.
- Tải phiên bản mới: chữ của phiên bản cũ bị xoá trong cùng giao dịch; chỉ mục trang xoá trang của bản cũ ở lượt kế tiếp.

## 13.3. Bộ xử lý cách ly

Mã: [`apps/file-processor`](../apps/file-processor) (Python, chạy trong container), gọi từ [`file-processor.ts`](../apps/api/src/modules/repository/file-processor.ts).

**Cách chạy mỗi bước** (thoả mục 5.4, khoản 2):

| Ràng buộc | Cờ |
|---|---|
| Không mạng | `--network none` |
| Không root, không quyền đặc biệt | `--user 65534:65534 --cap-drop ALL --security-opt no-new-privileges` |
| Hệ tệp chỉ đọc, chỗ tạm trong RAM | `--read-only --tmpfs /tmp:noexec,nosuid,nodev,size=…` |
| Trần tài nguyên | `--memory` (gồm cả /tmp), `--cpus`, `--pids-limit 256`, `--ulimit nofile=1024` |
| Không tự tải ảnh lạ | `--pull never`: ảnh phải dựng hoặc kéo sẵn lúc triển khai |
| Trần thời gian | làm sạch 10 phút; OCR `OCR_TIMEOUT_MINUTES` (mặc định 120). Hết giờ thì `docker kill` theo tên |

Tệp vào qua stdin, kết quả ra stdout (một dòng JSON rồi đúng `pdfBytes` byte PDF). Không chia sẻ thư mục nào giữa worker và container. Tuỳ chọn `FILE_PROCESSOR_OCI_RUNTIME=runsc` để chạy dưới gVisor, thêm một lớp ngăn với nhân máy chủ.

**Làm sạch gỡ gì:**

| Loại (`removed`) | Gồm |
|---|---|
| `javascript` | Cây tên `/JavaScript`, khoá `/JS`, hành động JavaScript |
| `attachments` | Cây `/EmbeddedFiles`, `/EF` trong mọi Filespec, chú thích FileAttachment, Portfolio (`/Collection`) |
| `actions` | `/OpenAction` dạng hành động, mọi `/AA`, hành động khác GoTo/URI/Named (Launch, SubmitForm, ImportData, GoToR...), URI không phải http, https, mailto, chuỗi `/Next` |
| `forms` | Biểu mẫu XFA |
| `media` | Chú thích RichMedia, Movie, Sound, Screen, 3D; cây Renditions, AlternatePresentations |

Giữ lại: liên kết web, liên kết trong tệp, mục lục, trường biểu mẫu thường (không chạy được mã), lớp chữ có sẵn. Tệp được qpdf viết lại hoàn toàn (bảng xref mới, chỉ đối tượng còn được trỏ tới, bỏ mật khẩu chủ sở hữu) rồi **kiểm lại**: còn sót thì từ chối. Không tuyến tính hoá: trình đọc xin từng dải, và cách xếp đó làm trình đọc nạp sẵn nhiều dữ liệu hơn cần.

**OCR:** trang cần OCR là trang có dưới 25 chữ cái **và** có ảnh; trang bìa, trang trắng không có ảnh thì bỏ qua. OCRmyPDF 17 chế độ `redo` chỉ trên các trang đó, ngôn ngữ `vie+eng` (mô hình Tesseract "best" 4.1.0), vẽ trang bằng pypdfium2, xuất PDF thường. Chữ đã có trên trang không bị đổi. Trần `OCR_MAX_PAGES` (mặc định 2.000 trang mỗi tệp), trang quá 100 megapixel bị bỏ qua.

**Giả định:** ngôn ngữ OCR cố định `vie+eng` cho mọi tài liệu. Tài liệu tiếng Pháp, Nga, Trung chưa nhận dạng đúng; thêm mô hình khi trường có kho tiếng đó.

## 13.4. Vai trò và quyền

| Ai | Được gì |
|---|---|
| Biên mục viên toàn trường | Tải tệp như trước; thấy kết quả làm sạch và OCR của từng phiên bản ([màn hình](#137-màn-hình)) |
| Người phụ trách một cơ sở | Chỉ xem, như trước |
| Khách | Tìm trong nội dung tài liệu **mở cho mọi người** đang trong hạn đọc |
| Thành viên có hồ sơ | Thêm tài liệu "cần đăng nhập" (`authenticated`, `read_online`) |
| Ai đang mở trình đọc | Tìm trong bản đang mở, bằng vé đọc còn hạn |

Tài liệu có điều kiện khác (theo nhóm, học phần, chỉ đọc tại thư viện, giới hạn số người đọc cùng lúc, `closed`) **không được tìm trong nội dung** ở ô tìm của cổng, kể cả với người đủ điều kiện; họ vẫn tìm được trong trình đọc. Lý do: lọc theo từng điều kiện của từng người trên hàng triệu trang tốn kém, mà để lọt thì thứ hạng hay đoạn trích đã làm lộ nội dung. **Giả định**, xem lại khi trường có nhiều tài liệu theo học phần.

Quản trị hệ thống không có quyền gì thêm (mục 9.5). Chữ từng trang là dữ liệu nghiệp vụ, có `tenant_id` và RLS như mọi bảng.

## 13.5. Dữ liệu

| Bảng | Nội dung |
|---|---|
| `repository.file.processing` (cột mới, jsonb) | `{removed, ocr: {tried, recognised, skipped, engine}, ocrProblem}` của bản đọc. NULL: tệp vào kho khi chưa có bộ xử lý |
| `repository.page_text` | Chữ từng trang (NFC, gộp khoảng trắng, tối đa 20.000 ký tự) của **bản đọc mới nhất** mỗi tài liệu số. Khoá `(tenant_id, file_id, page)`, xoá theo tệp |
| `discovery.page_queue` | Tệp cần cập nhật chỉ mục trang. Trigger theo câu lệnh trên `page_text`: tệp 500 trang chỉ ghi một dòng |

`repository.file` của bản đọc nay có `sha256`, `byte_size`, `page_count`, `has_text` của **tệp đã xử lý**; bản gốc giữ số của tệp tải lên. Tải về từ LMS hay trình đọc là bản đọc.

**Chỉ mục trang** `{trường}-pages` (OpenSearch, mỗi trường một chỉ mục, như `{trường}-instance`): mỗi trang một tài liệu với `instanceId, objectId, fileId, page` và `body` phân tích ba cách như mục 1.7 (giữ dấu, bỏ dấu, cụm hai tiếng). `_source` tắt. Theo quy tắc chung, chỉ mục chỉ trả mã; mọi thứ hiện ra được đọc lại:

- Quyền đọc: `access.online_object` tại lúc tìm, nên ngừng cho đọc có hiệu lực ngay, không chờ chỉ mục.
- Chữ đoạn trích: `repository.page_text`. Trang của phiên bản đã thay không còn dòng, nên không có đoạn trích.
- Ranh giới trường: RLS. Chỉ mục trỏ nhầm sang trường khác thì không đọc được dòng nào.

Dựng lại cả chỉ mục trang: `node dist/worker.js --reindex <mã trường>` (dựng cả hai chỉ mục). Dung lượng ước tính theo mục 1.2 (30 triệu trang, ~2 KB chữ mỗi trang): khoảng 60 GB trong PostgreSQL trước nén TOAST, 40–60 GB chỉ mục. Phải đo lại với kho thật.

## 13.6. Tìm kiếm và API

**Ô tìm của cổng** (`GET /v1/search`, nay là `@Access('anyone')`: có mã đăng nhập thì biết là thành viên):

1. Hỏi chỉ mục trang trước, gộp theo tài liệu (`collapse`), lấy 200 tài liệu khớp nhất kèm trang khớp nhất và số trang khớp.
2. Lọc theo quyền như mục 13.4.
3. Câu tìm biểu ghi như cũ, cộng thêm điểm hằng số cho các tài liệu đó (20 đầu: 3, còn lại: 1). Biểu ghi khớp nhan đề, tác giả vẫn đứng trên tài liệu chỉ khớp trong nội dung; bộ lọc và số đếm tính chung.
4. Mỗi kết quả có thêm `inText: { objectId, page, pages, excerpt }` (đoạn trích 240 ký tự quanh chỗ khớp, dạng đoạn chữ, không HTML).

Hai câu cùng một chỗ chạy và cùng bộ ngắt: OpenSearch hỏng thì cả hai chuyển sang chế độ đơn giản trên PostgreSQL, ở đó không có tìm trong nội dung. Trường chưa có chỉ mục trang thì chỉ tìm biểu ghi. LMS tìm qua giao diện DSpace cũng được tìm trong nội dung tài liệu mở.

**Trong trình đọc** (`POST /v1/read-sessions/search`, thân `{ticket, q}`, qua `/api/doc/search` của cổng web):

| Trả | Khi |
|---|---|
| 200 `{total, pages: [{page, excerpt}]}`, tối đa 100 trang, theo thứ tự trang | Vé còn hạn, đúng người, còn quyền đọc. Trang khớp khi có đủ mọi từ, không phân biệt dấu (`đ` = `d`) |
| 400 | Thiếu vé, câu trống hoặc dài quá 200 ký tự |
| 404 | Vé sai, hết hạn, của người khác, của trường khác, hay đã mất quyền đọc |
| 429 | Quá 20 lần trong một phút cho một phiên đọc |

Tìm trên bản mà phiên đó đang mở (`read_session.file_id`), đọc thẳng PostgreSQL nên đúng ngay cả khi chỉ mục chưa kịp cập nhật. Giới hạn nhịp để không ai rút cả cuốn qua đoạn trích; **giả định** 20 lần/phút, hiện đếm trong bộ nhớ từng tiến trình API.

## 13.7. Màn hình

Ảnh chụp thật từ bài thử trình duyệt, phong cách A: [OCR và tìm trong toàn văn](https://claude.ai/artifact/FdHjTV1r4THBMyEi2groFM). Chỉ chủ tài khoản mở được.

| Nơi | Thay đổi |
|---|---|
| Cổng, kết quả tìm | Dưới tóm tắt: vạch vàng bên trái, liên kết "Khớp ở trang N (và M trang khác)", đoạn trích tô vàng chỗ khớp. Liên kết mở thẳng trình đọc ở trang đó: `/vi/doc/{mã}?trang=N&tim=...` |
| Trình đọc, ô tìm | Gõ xong 0,6 giây hoặc Enter: khung "Trong toàn văn" bên trái liệt kê các trang có đủ từ, mỗi trang một dòng đoạn trích; bấm để sang trang. Ô tìm cũ của PDF.js vẫn tô chỗ khớp trên trang đang xem. Đến từ kết quả tìm thì ô tìm mở sẵn với câu đó |
| Thủ thư, mục Bản đọc online | Dưới phiên bản hiện tại: "Bản đọc đã gỡ ...", "Đã nhận dạng chữ (OCR) N trang ảnh"; lời nhắc khi OCR không xong hoặc vượt trần số trang. Lúc đang xử lý: "Đang quét virus, làm sạch tệp và nhận dạng chữ nếu là bản quét" |

## 13.8. Trường hợp lỗi

| Tình huống | Kết quả |
|---|---|
| Nhiễm virus, không phải PDF, hỏng, có mật khẩu mở | Từ chối như trước |
| Có JavaScript, đính kèm, hành động tự chạy | Nhận; gỡ khỏi bản đọc, báo thủ thư. Chưa cài bộ xử lý thì vẫn từ chối như trước |
| Gỡ xong vẫn còn sót | Từ chối: "Không gỡ hết được..." |
| Làm sạch quá 10 phút hoặc vượt trần bộ nhớ | Từ chối: "Tệp PDF quá phức tạp..." |
| OCR quá giờ, vượt bộ nhớ, OCRmyPDF báo tệp lỗi | Nhận bản đã làm sạch, `has_text = false`, `ocrProblem` |
| Quá `OCR_MAX_PAGES` trang cần OCR | OCR phần đầu, `skipped` là số trang còn lại, thủ thư được nhắc |
| Thiếu ảnh, máy chủ container dừng, báo cáo sai dạng | Thử lại sau; quá 7 lần thì `failed`, thủ thư bấm "Thử lại" |
| Worker chết giữa chừng | Như trước: hết hạn giữ việc thì worker khác làm lại; bản đọc ghi đè được, bản gốc khoá chống xoá không ghi lần hai |
| OpenSearch hỏng | Tìm biểu ghi chế độ đơn giản; trình đọc vẫn tìm được |

## 13.9. Tiêu chí nghiệm thu

| Tiêu chí | Bài thử |
|---|---|
| Bản quét hai trang có chữ tiếng Việt đúng dấu ("đồng bằng sông Cửu Long", "Nguyễn Thị Hoà"); bản gốc giữ nguyên từng byte | `apps/api/test/fulltext.test.ts` |
| PDF có JavaScript và đính kèm: bản đọc mở lại không còn, bản gốc còn | như trên |
| Container không có mạng, không root, hệ tệp chỉ đọc | như trên |
| Bộ xử lý hỏng: thử lại, không từ chối; OCR không xong: vẫn nhận | như trên |
| Phiên bản mới thay chữ của bản cũ | như trên |
| Tìm được chữ chỉ có trong nội dung, có dấu và không dấu, đúng trang, có đoạn trích | như trên, và `apps/web/test/toan-van.mjs` bằng trình duyệt thật |
| Khách không tìm được trong tài liệu chỉ thành viên đọc; thành viên được; tài liệu chỉ đọc tại chỗ không ai tìm được; trường khác không thấy gì; ngừng cho đọc có hiệu lực ngay | như trên |
| Biểu ghi khớp nhan đề đứng trên tài liệu chỉ khớp nội dung | `fulltext.test.ts` |
| Trình đọc: đúng bản đang mở, cần vé, 404 với vé lạ hay trường khác, 429 khi quá nhịp; mở từ kết quả tìm đúng trang; gõ không dấu bấm sang trang | `fulltext.test.ts`, `toan-van.mjs` |
| Ràng buộc và ranh giới trường của bảng mới | `docs/database/verify.sql`, mục Toàn văn |

**Cần đo với tài liệu thật trước khi nghiệm thu chính thức:** tỉ lệ chữ đúng của OCR trên 50 trang luận văn quét của trường (mục tiêu ≥ 97% ký tự, đúng cả dấu), thời gian OCR mỗi trang trên máy chủ thật, tỉ lệ tìm thấy trên bộ 200 truy vấn của mục 1.7 khi có toàn văn.

## 13.10. Giấy phép phần mềm dùng trong bộ xử lý

Đều cho phép dùng trong sản phẩm bán ra. Không dùng Ghostscript (AGPL) và Poppler (GPL).

| Phần | Giấy phép |
|---|---|
| Tesseract 5, mô hình tessdata_best | Apache-2.0 |
| OCRmyPDF 17 | MPL-2.0 (sửa tệp của nó thì phải công bố phần sửa) |
| pikepdf, qpdf | MPL-2.0, Apache-2.0 |
| pypdfium2, PDFium | Apache-2.0 hoặc BSD-3, BSD-3 |
| fpdf2, img2pdf (phụ thuộc của OCRmyPDF) | LGPL-3.0: dùng nguyên bản, không sửa; kèm văn bản giấy phép |
| Pillow, pdfminer.six, pydantic, rich, lxml, cryptography | HPND, MIT, MIT, MIT, BSD-3, Apache-2.0 hoặc BSD |
| Ảnh nền Ubuntu 24.04 | Các gói Ubuntu theo giấy phép riêng từng gói |

Danh sách ghim đủ phiên bản ở [`requirements.txt`](../apps/file-processor/requirements.txt). Trước khi phát hành, chạy quét giấy phép và SBOM của ảnh như mục 5.5.

## 13.11. Triển khai

```bash
docker build -t unilib/file-processor:1 apps/file-processor
```

| Biến (worker và lệnh ingest) | Mặc định | Ý nghĩa |
|---|---|---|
| `FILE_PROCESSOR_IMAGE` | trống = tắt | Ảnh bộ xử lý. Tắt thì như trước khi có phần này |
| `FILE_PROCESSOR_RUNTIME` | `docker` | `docker` hoặc `podman`, đường dẫn đầy đủ cũng được |
| `FILE_PROCESSOR_OCI_RUNTIME` | trống | Ví dụ `runsc` |
| `FILE_PROCESSOR_CPUS` | 2 | CPU cho mỗi container, cũng là số trang OCR song song |
| `OCR_MAX_PAGES`, `OCR_TIMEOUT_MINUTES` | 2000, 120 | Trần mỗi tệp |

Worker phải gọi được máy chủ container. **Không** gắn `/var/run/docker.sock` của máy chủ vào container worker: ai chiếm được worker là có quyền root máy đó. Đề xuất: worker chạy trên một nút xử lý tệp riêng (mục 6.1, nút "xử lý tệp cách ly, không Internet") với Podman không root, ảnh kéo sẵn từ kho ảnh nội bộ. Mỗi trang OCR cần khoảng 1–3 giây một lõi; nút 8 lõi xử lý khoảng 10.000 trang một giờ, **ước tính**, phải đo lại.

## 13.12. Chưa làm

- Chưa thử với bản quét thật của trường, máy chủ Podman không root, gVisor, kho 30 triệu trang.
- Tài liệu đã vào kho trước khi có bộ xử lý chưa được làm sạch và OCR lại; cần lệnh chạy lại cho cả kho.
- Trình đọc chưa tô chỗ khớp ở đúng trang ngay khi bấm từ khung "Trong toàn văn" nếu PDF.js chưa đọc tới trang đó; người đọc thấy trang và đoạn trích ở khung bên trái.
- Giới hạn nhịp tìm trong trình đọc đếm theo từng tiến trình API, chưa chung giữa nhiều máy.
- Chưa có nhật ký tìm kiếm, gợi ý khi gõ trong toàn văn, tìm theo nghĩa (`course_chunks`).
