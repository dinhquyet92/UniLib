# Bảo quản và thống kê: fixity, COUNTER R5 và SUSHI, nhập/xuất hàng loạt, sửa metadata hàng loạt

Đợt B của báo cáo rà soát ngày 28/12/2026 (chưa vào kho; các mục "THIẾU": fixity, đếm lượt tải, COUNTER TR/DR/PR và SUSHI, SAF, sửa hàng loạt, PDF/A). Viết ngày 28/12/2026; trạng thái ở mục 12. Chỗ ghi **Giả định** là mặc định do nhóm phát triển chọn, đổi được mà không sửa thiết kế. Phần mở rộng của [analytics](analytics.md) (T10) và [eresource](eresource.md) (T8), không thay chúng.

Bật theo trường bằng hai cờ mới (khai bằng `declareFeature`, mặc định tắt): `preservation` (fixity, nhập/xuất, sửa hàng loạt) và `sushi` (máy chủ SUSHI). Việc **ghi** lượt dùng chạy luôn, không theo cờ, vì không dựng lại được số đã mất (cùng lý do như [analytics, mục 1](analytics.md#1-ai-dùng-bật-thế-nào)).

## 1. Phạm vi và điều không hứa

- **Fixity:** kiểm SHA-256 tệp `original` (bucket `originals`) và `reading` (bucket `serving`) theo lô, ghi `repository.file.fixity_checked_at`, báo hỏng/thiếu, có quy trình khôi phục từ bản sao lưu. Không kiểm `page_images`, `thumbnail`, `hls`, `ocr_text`: dựng lại được từ bản đọc, và chưa rõ `sha256` của dòng `page_images` là băm của gì (**chưa xác minh**; mã chỉ ghi hàng `page_images` không phải là bản gốc, xem `ingestion.ts`, `page-render.ts`).
- **Fixity phát hiện, không tự sửa.** Không tự ghi đè tệp. Khôi phục là thao tác có người xác nhận.
- **COUNTER:** làm đúng các quy tắc xử lý đã đọc được ở mục 2 (double-click 30 giây, unique theo phiên, loại robot theo danh sách COUNTER). **Không hứa "đạt COUNTER"**: đạt chuẩn cần kiểm bằng công cụ của COUNTER và đăng ký COUNTER Registry, cả hai chưa làm được (mục 8, 10).
- Số lượt **trước ngày bật ghi mới** không có `Investigations`, không lọc robot được; báo cáo ghi rõ ở `Exceptions`, không bịa số.
- **SAF:** định dạng "UniLib SAF" dựa trên Simple Archive Format của DSpace, **không hứa nhập được vào DSpace thật** (trang SAF của DSpace bị chặn robots, chưa đọc được, mục 2).
- **PDF/A, OAIS/PREMIS đầy đủ:** không làm ở đợt này (mục 3.8). Chỉ làm bản tối thiểu: nhật ký sự kiện bảo quản theo tên trường của PREMIS và gói xuất theo BagIt.
- Không đổi endpoint DSpace/OAI đang có, không đổi `access/decide.ts`.

## 2. Nguồn ngoài

Đọc ngày 28/12/2026 bằng WebFetch; trang trả bản lưu, ghi ngày lấy ở đầu mỗi dòng.

| Nguồn | Lấy gì | Trạng thái |
|---|---|---|
| [COUNTER 5.1, Item Reports](https://cop5.countermetrics.org/en/5.1/04-reports/04-item-reports.html) | IR có `Total/Unique_Item_Investigations`, `Total/Unique_Item_Requests`, `Limit_Exceeded`, `No_License`; IR dành cho Repository; IR_A1 (chỉ `Article`) cũng cho Repository | Đã đọc. Trang chỉ nói về IR |
| [COUNTER 5.1, 7.2 Double-Click](https://cop5.countermetrics.org/en/5.1/07-processing/02-double-click-filtering.html) | Cửa sổ 30 giây, cùng URL tính một lần; khoá nhận ra theo độ tin cậy tăng dần: IP+user-agent, cookie phiên, cookie người dùng, tên đăng nhập | Đã đọc |
| [COUNTER 5.1, 7.3 Unique](https://cop5.countermetrics.org/en/5.1/07-processing/03-counting-unique-items.html) | Một mục trong một phiên tính một lượt unique; phiên thay thế = ngày + giờ + (mã người, cookie, hoặc IP+UA) | Đã đọc |
| [COUNTER 5.1, 7.8 Robots](https://cop5.countermetrics.org/en/5.1/07-processing/08-internet-robots-and-crawlers.html) | Phải loại giao dịch có user-agent khớp danh sách robot của COUNTER | Đã đọc |
| [COUNTER-Robots](https://github.com/atmire/COUNTER-Robots) | `COUNTER_Robots_list.json` (chỉ `pattern` bắt buộc), giấy phép MIT, bản gắn thẻ theo ngày, nên so khớp không phân biệt hoa thường. **Không rõ pattern có phải regex không** | Đã đọc, điểm này chưa xác minh |
| [COUNTER 5.1, mục 8 SUSHI](https://cop5.countermetrics.org/en/5.1/08-sushi/) và [8.1 Paths](https://cop5.countermetrics.org/en/5.1/08-sushi/01-counter-sushi-api-paths-to-support.html) | Bốn đường **bắt buộc** dưới `/r51/`: `GET status` (công khai), `GET reports`, `GET reports/{report_id}` (mã chữ thường, ví dụ `tr_b1`), `GET members`. OpenAPI 3.1 ở countermetrics.stoplight.io/docs/counter-sushi-api | Đã đọc cả [8.2](https://cop5.countermetrics.org/en/5.1/08-sushi/02-authentication-and-security-for-counter-sushi-api.html) (29/12/2026): bắt buộc HTTPS; mọi đường trừ `status` phải cần cặp customer ID và requestor ID, hoặc API key. Trang **không** nêu tên tham số và để ở query hay header: `customer_id`, `requestor_id`, `api_key` trong query vẫn là **Giả định** |
| [NISO SUSHI](https://www.niso.org/workrooms/sushi) | ANSI/NISO Z39.93-2014; R5 là REST + JSON | Đã đọc |
| [PREMIS (LoC)](https://www.loc.gov/standards/premis/) | Bản hiện hành là Data Dictionary 3.0 | Đã đọc; bốn thực thể Object/Event/Agent/Rights **chưa xác minh** từ trang này |
| DSpace SAF ([wiki](https://wiki.lyrasis.org/display/DSDOC8x/Importing+and+Exporting+Items+via+Simple+Archive+Format)) | Bị chặn robots, **chưa xác minh**. Bố cục ở mục 3.6 (`dublin_core.xml`, `contents`, `handle`, `mapfile`) là hiểu biết chung | Chưa đọc được |
| OAIS (CCSDS 650.0-M-2 / ISO 14721), BagIt (RFC 8493) | Không truy cập được (OAIS) hoặc không thử (BagIt) | **Chưa xác minh**; mục 3.8 chỉ dùng tên khái niệm |
| COUNTER [Appendix D](https://cop5.countermetrics.org/en/5.1/appendices/d-handling-errors-and-exceptions.html), [3.3](https://cop5.countermetrics.org/en/5.1/03-specifications/03-counter-report-common-attributes-and-elements.html), [4.1 PR](https://cop5.countermetrics.org/en/5.1/04-reports/01-platform-reports.html), [4.2 DR](https://cop5.countermetrics.org/en/5.1/04-reports/02-database-reports.html), [4.3 TR](https://cop5.countermetrics.org/en/5.1/04-reports/03-title-reports.html) | Mã lỗi và mã HTTP; Data_Type; `Unique_Title_*` chỉ cho Book và Reference_Work; cách bỏ số 0; cột bắt buộc; TR và DR không có Host_Type `Repository`, PR dành cho mọi Host_Type | Đã đọc 29/12/2026 bằng WebFetch (bản tóm tắt của công cụ, không phải nguyên văn) |

TR và DR không dành cho Host_Type Repository, nên SUSHI chỉ phát IR và PR; TR, DR chỉ để thủ thư tải về xem (mục 3.4).

## 3. Thiết kế

Hai module: **`preservation`** mới (fixity, nhập/xuất, sửa hàng loạt) và mở rộng **`analytics`** bằng tệp mới. Module gọi nhau qua `public/`.

```mermaid
flowchart LR
  subgraph Đọc
    A[access: mở phiên, tải] -->|enqueue, không await| U[(Bộ đệm RAM 5 giây)]
    C[catalog: GET /v1/instances/:id] -->|enqueue| U
    G[media-gateway: bitstream mở] -->|qua access/public-files| U
  end
  U -->|một INSERT theo lô| E[(analytics.usage_event)]
  E -->|việc nền hằng giờ: double-click, unique| D[(analytics.item_usage_daily)]
  D --> R[Báo cáo TR IR DR PR] --> S[SUSHI /v1/sushi/r51/...] --> H[Bên thu thập]
  R --> M[Màn hình Thống kê lượt tải]
  W[Worker: Kiểm toàn vẹn tệp] -->|S3 danh tính worker| O[(originals, serving)]
  W --> F[(repository.file, preservation.fixity_check)] --> N[Cảnh báo, màn hình Báo cáo toàn vẹn]
```

### 3.1. Fixity: việc nền

Việc `Kiểm toàn vẹn tệp` trong `preservation/fixity.ts`: `@BackgroundJob({ name, everyMs: 60_000, scope: 'tenant', drain: true })` ([quy trình, mục 2](../quy-trinh-song-song.md#2-thêm-một-phần-thì-đặt-tệp-ở-đâu)). Chỉ chạy ở **worker**: API chỉ có khoá S3 `upload` (`repository.module.ts:19-23`), không đọc được `originals` hay `serving`; worker có khoá `worker` (`object-storage.ts:7`).

- **Chọn lô:** `UPDATE repository.file SET fixity_lease_until = now() + 15 phút WHERE id IN (SELECT id ... WHERE role IN ('original','reading') AND scan_status = 'clean' AND (fixity_checked_at IS NULL OR fixity_checked_at < now() - chu_ky) ORDER BY fixity_checked_at NULLS FIRST, role LIMIT n FOR UPDATE SKIP LOCKED) RETURNING ...`. Hai worker cùng chạy không trùng; worker chết giữa chừng thì hết lease là lượt khác làm lại. Không giữ giao dịch trong lúc đọc S3 (xem kiểu lease ở `repository.upload.claim`, `30-repository.sql`).
- **Kiểm:** `storage.get(slug, bucket, key)` rồi băm luồng bằng `createHash('sha256')` (cùng cách `Ingestion.stored`, `ingestion.ts:362-365`), so với `file.sha256` và `byte_size`. Bucket theo vai trò: `original` → `originals`, `reading` → `serving`.
- **Kết quả:** `ok` thì chỉ `UPDATE repository.file SET fixity_checked_at = now(), fixity_state = 'ok'`. Cột này **không** làm tài liệu thành "vừa sửa" (trigger `touch_index` chỉ nghe các cột khác, `75-discovery.sql:68`; có bài thử ở `verify/75-discovery.sql:36` và `apps/api/test/dspace.test.ts:514`); hai cột mới (`fixity_state`, `fixity_lease_until`) phải **không** nằm trong danh sách đó và bài thử trên phải vẫn đạt.
- **Hỏng:** `sha256` lệch (`mismatch`) hoặc `NoSuchKey` (`missing`, `ObjectMissingError`) thì **kiểm lại sau 1 giờ** một lần (loại lỗi đọc tạm). Vẫn hỏng: `fixity_state` đổi, ghi `preservation.fixity_check` (chỉ thêm), `audit()`, phát sự kiện `vn.edu.unilib.file.fixity_failed.v1` (chỉ mã tệp, loại lỗi; **không** nhan đề, theo [chia thread, T1](../ke-hoach/chia-thread.md)), gửi thông báo cho người giữ vai trò `preservation` qua `Notifier.send` (`notification/public/notify.ts`). Lỗi mạng, timeout, `AccessDenied` là `error`, **không** tính hỏng, thử lại lô sau và đếm liên tiếp; 5 lần liền thì cảnh báo "kho không đọc được" (khác với tệp hỏng).
- **Không chặn đọc tự động** khi `mismatch`: tránh biến một lỗi nhỏ thành sự cố; màn hình cho thủ thư tự quyết. `missing` ở bản `reading` thì đọc vốn đã hỏng.
- **Ngân sách I/O (Giả định, `preservation.setting` theo trường):** cửa sổ giờ chạy mặc định 22:00 đến 05:00 giờ Việt Nam; trần `max_mbps` mặc định 8 MB/s mỗi worker (bộ giới hạn đặt trên luồng đọc, nghỉ khi vượt); `interval_days` mặc định 90; vòng ưu tiên `original` trước. Tính thử với [docs/07, mục 7.2](../07-luu-tru-seaweedfs.md#72-cụm-và-dung-lượng) (10 TB gốc + 5 TB đọc): 15 TB trong 90 ngày là khoảng 167 GB/ngày, tức 5,8 MB/s nếu chỉ chạy 8 giờ mỗi đêm; mặc định 8 MB/s đủ, nhưng **chưa đo trên cụm thật** (cụm 4 máy chưa thử, docs/07 mục 7.7). Hết cửa sổ thì dừng sau tệp đang kiểm. Tệp đang bị lease không được kiểm lại.
- **Dung lượng tệp lớn:** đọc luồng, không nạp RAM; huỷ khi `signal.aborted`. Tệp đang bị xoá giữa lúc kiểm (`ObjectMissing` do tệp vừa bị gỡ hợp lệ): kiểm lại dòng `file` còn tồn tại và `digital_object` chưa gỡ trước khi báo `missing`.
- Bản `original` trong bucket có Object Lock COMPLIANCE 30 ngày và phiên bản hoá (docs/07 mục 7.1): hỏng ở `serving` khôi phục bằng dựng lại từ `original`; hỏng ở `original` cần bản sao lưu hoặc phiên bản cũ của chính object.

### 3.2. Khôi phục

Quy trình ghi trong `ops/bao-quan/README.md` (mới), kèm lệnh `ops/bao-quan/khoi-phuc-tep.mjs` theo mẫu `ops/backup/lay-lai-truong.mjs` (mặc định xem trước, ghi cần `--xac-nhan <mã tệp>`, chạy bằng `unilib_worker`):

1. Thủ thư xem tệp `mismatch`/`missing` ở màn hình; bấm "Kiểm lại" để loại lỗi tạm.
2. Nếu là `reading` hoặc `page_images`: dùng `reprocess` có sẵn (`repository/public/reprocess.ts`) dựng lại từ `original`; không cần bản sao lưu.
3. Nếu là `original`: lấy bản ứng viên từ (a) phiên bản S3 cũ của đúng khoá, (b) địa điểm `filer.backup` ([docs/07, mục 7.5](../07-luu-tru-seaweedfs.md#75-sao-lưu)). Công cụ **tính SHA-256 của ứng viên và chỉ nhận khi bằng `file.sha256`**; không bằng thì từ chối.
4. Ghi ứng viên vào cùng khoá bằng `ObjectStorage.put` (thêm phiên bản mới, bản hỏng còn trong Object Lock đến hết hạn), kiểm lại ngay, ghi `preservation.event` (`restore`) và `audit`.
5. Không còn ứng viên nào đúng SHA: đánh dấu `lost` (cần thêm `lost` vào `fixity_state`), báo thủ thư xin lại bản từ tác giả/nơi nộp. Không sửa `sha256` trong CSDL để "khớp" tệp hỏng (cấm, `file` bất biến).

### 3.3. Ghi lượt dùng, không làm chậm đường đọc

Sự kiện hiện chỉ có **phiên đọc** (`access.read_session`, xoá sau 30 ngày, `read-sessions.ts:416`; gom giờ ở `analytics/readings.ts`), nên chưa có lượt tải tệp mở hay lượt xem trang biểu ghi ([analytics, mục 8](analytics.md#8-trạng-thái)).

- **Cổng gọi:** `analytics/public/usage.ts` (tệp mới) xuất `UsageSink.record({ kind: 'investigation' | 'request', instanceId, objectId?, subject })`. **Đồng bộ, không `await`, không chạm CSDL**: đẩy vào bộ đệm RAM (trần 5.000 sự kiện; đầy thì bỏ sự kiện mới và tăng bộ đếm `usage_dropped`), một bộ xả mỗi 5 giây `INSERT ... SELECT unnest(...)` trong giao dịch **riêng**, không cùng giao dịch của đường đọc. Mất tối đa vài giây khi tiến trình chết: chấp nhận, ghi ở mục 11.
- **Điểm gắn (mỗi nơi một lời gọi):** `request`: `ReadSessions` lúc mở phiên (`read-sessions.ts:231`) và lúc `grant` với `purpose = 'download'` (`:343`); `PublicFiles.grant` (`public-files.ts:56`, tệp mở qua `/server/api/core/bitstreams/:id/content`, `media-gateway/src/app.ts:218`). `investigation`: `GET /v1/instances/:id` (`catalog.module.ts:56-57`, `@Access('public')`); mọi `request` cũng tự là một `investigation` (**Giả định** theo hiểu biết chung về COUNTER, chưa xác minh từ trang đã đọc). Các lần `content` (từng dải) và `page` **không** đếm; đọc từ đệm offline (`source = 'cache'`, [doc-offline, mục 5](doc-offline.md)) cũng **không** đếm thêm, vì phiên mở đã được đếm.
- **Lọc robot ngay lúc ghi:** `user-agent` khớp `COUNTER_Robots_list.json` (chép vào `analytics/robots/`, kèm tệp ghi ngày và thẻ phiên bản, lệnh cập nhật `pnpm robots:cap-nhat` tải về rồi kiểm) thì ghi `bot = true`, không vào báo cáo. Lệnh so khớp: mỗi `pattern` là regex không phân biệt hoa thường, biên dịch một lần; pattern không biên dịch được thì coi là chuỗi con. (**Giả định**: README của danh sách không nói rõ.) UA bị xoá ngay sau đó.
- **Không lưu IP, UA hay mã người ở sự kiện thô.** `subject_hash` = 16 byte đầu của `HMAC-SHA256(khoá_ngày, tenant | person_id hoặc ip|ua)`; khoá theo ngày xoay nên không nối được giữa các ngày. Hàng thô giữ **35 ngày** rồi xoá (việc nền Dọn).
- **Việc nền `Gom lượt dùng COUNTER`** (mỗi giờ, `scope: 'tenant'`): tính lại 7 ngày gần nhất từ `usage_event`, bỏ `bot`, **double-click**: cùng (`subject_hash`, mục, `kind`) trong 30 giây tính một lần (bản giữ lại là lần sau, như trang 7.2; mẫu `lag()` ở `readings.ts:23-35`), **unique**: một lượt cho mỗi (`subject_hash`, mục, giờ). Ghi đè theo (ngày, mục), số chỉ tăng như `readings.ts`. Chạy lại bao nhiêu lần cũng ra cùng số.
- Khoá mục của COUNTER là **biểu ghi** (`instance_id`), như `analytics/counter.ts:34`; bảng giữ thêm `digital_object_id` (nullable) để ra `Data_Type`/thể loại. Tài liệu nhiều tệp thì tính là một mục, vì [trang 7.3](https://cop5.countermetrics.org/en/5.1/07-processing/03-counting-unique-items.html) tính theo mã của tác phẩm, không theo định dạng.

### 3.4. Báo cáo COUNTER R5.1 và SUSHI

Mã trong `analytics/counter51/` (tệp mới); **giữ nguyên** `GET /v1/analytics/counter` và `analytics/counter.ts` (TSV IR cũ, dựa `reading_daily`).

- **Báo cáo:** `IR` (chắc chắn, mục 2), kèm `TR`, `PR`, `DR` theo Giả định (mục 10): `PR` = nền tảng UniLib một dòng; `TR` = từng nhan đề (sách, tạp chí, luận văn; cột `Title` là bắt buộc nên không gom theo `Data_Type`); `DR` = mỗi bộ sưu tập (`catalog.collection`) là một "database" (**Giả định**). Metric: `Total/Unique_Item_Investigations`, `Total/Unique_Item_Requests`; `Limit_Exceeded` và `No_License` ghi 0 hoặc bỏ (không có sự kiện), ghi vào `Exceptions`. Một hàm dựng cấu trúc chung, hai bộ xuất: **JSON** (`Report_Header`, `Report_Items`, mẫu đã được `eresource/counter.ts:json` đọc) và **TSV** (mở rộng `table.ts`). Tham số: `begin_date`, `end_date` (tháng), `Metric_Type`, `Data_Type` (bộ lọc đầy đủ theo 3.3.7: chưa đọc, **chưa xác minh**).
- **Dữ liệu:** từ `analytics.item_usage_daily`; tháng trước ngày bật ghi (`analytics.counter_since`) dùng `reading_daily` cho `Total/Unique_Item_Requests` và ghi `Exceptions` giải thích, **không** có Investigations.
- **SUSHI máy chủ**, `preservation` không dính: `analytics/sushi.controller.ts`, dưới `/v1/sushi/r51/...` (giữ tiền tố `/v1` của API; base URL khai ở Registry là địa chỉ này): `GET status` (công khai, `@Access('public')`), `GET members`, `GET reports`, `GET reports/{id}` (`ir`, `pr`; chữ thường; hằng `SERVED`). Xác thực bằng khoá riêng của từng bên: `customer_id`, `requestor_id`, `api_key` trong query (**Giả định**, mục 2), kiểm trong mã (`@Access('public')` rồi kiểm khoá; so sánh hằng thời gian trên `sha256(api_key)`). Cờ `sushi` tắt: 404 trừ `status`. Lỗi trả JSON theo mẫu `Exception` của COUNTER (mã và lời báo theo Appendix D).
- **Giới hạn tốc độ:** API chưa có rate limit toàn cục (rà soát, đợt D); SUSHI có giới hạn riêng nhỏ trong mã: 30 yêu cầu/phút mỗi `client`, tối đa 36 tháng mỗi lần hỏi. Đợt D thay bằng cơ chế chung.
- **Phía thu (SUSHI client)** cho `eresource`: **PR phụ**, chỉ làm nếu còn chỗ. Bảng `eresource.sushi_source` (cơ sở dữ liệu, `base_url`, `customer_id`, `requestor_id`, khoá lưu qua `tenancy.integration`/`secret_ref` **chưa kiểm cách giữ bí mật** ở `00-tenancy.sql:61-128`); việc nền hằng tháng gọi `/reports/{id}` bằng `outbound/safe-get.ts` (chống SSRF), đưa JSON vào `parseCounter` có sẵn rồi nhập theo cùng quy tắc "thay toàn bộ số cũ của mã báo cáo và tháng" ([eresource, mục 2](eresource.md#2-nhập-báo-cáo-counter-51)). Rủi ro: `parseCounter` chỉ nhận Release 5.1 (`eresource/counter.ts`, hàm `release`), nhiều nhà xuất bản còn xuất 5.0.

### 3.5. Sửa metadata hàng loạt

`preservation/bulk-edit.ts`. Chỉ sửa trường **thường gặp, an toàn**: thêm/bỏ đề mục (`catalog.instance_subject`), đặt hoặc đổi bộ sưu tập (`instance_collection`), đặt `language`, `publisher`, năm, thay thế chữ trong `publisher` và ghi chú, đổi `kind` theo bảng cho phép. **Không** sửa định danh (handle, DOI), tác giả, quyền đọc (`access.policy`, thuộc `decide.ts`), nhan đề (Giả định).

- Luồng: **chọn** (bộ lọc như tìm kiếm quản trị hoặc danh sách mã dán vào, tối đa 5.000 biểu ghi/lần) → **xem trước** (`POST .../preview`: số biểu ghi bị đụng, số không đổi, số lỗi, 200 dòng đầu dạng "trước/sau") → **áp dụng** → **hoàn tác**.
- **Áp dụng theo lô** bằng việc nền `Áp sửa metadata hàng loạt` (200 biểu ghi/giao dịch, `drain`), mỗi biểu ghi qua hàm `catalog/public/bulk-edit.ts` (tệp mới, bọc `cataloging.service.ts`: cùng kiểm tra, cùng cập nhật `updated_at` để OAI báo datestamp mới). Dùng khoá lạc quan: nếu `updated_at` của biểu ghi khác lúc xem trước thì **bỏ qua, ghi vào danh sách xung đột**, không ghi đè.
- **Hoàn tác:** `preservation.bulk_change` giữ `before`/`after` (jsonb, chỉ các trường đã sửa). Hoàn tác khôi phục `before` **cho biểu ghi còn nguyên như `after`**; biểu ghi đã bị sửa tiếp thì liệt kê, không đè. Chỉ hoàn tác lượt gần nhất của mỗi biểu ghi; thời hạn 30 ngày (Giả định).
- **Audit:** mỗi lô một `audit()` (`bulk.edit.applied` kèm mã lượt, số biểu ghi, thao tác) và mỗi biểu ghi vào lịch sử biên mục có sẵn (`catalog/audit.ts`).
- Quyền: `cataloger` **toàn trường** (cùng mức `mayEditOnline`, `online-documents.ts:43`); người phụ trách một cơ sở không dùng được.

### 3.6. Nhập/xuất hàng loạt kiểu SAF

Gói "UniLib SAF", một bộ sưu tập (kể cả bộ con) mỗi lần, bọc BagIt tối thiểu:

```
<tên>/bagit.txt  manifest-sha256.txt  bag-info.txt
<tên>/data/manifest.json                  # format "unilib-saf/1", mã trường, thời điểm, bộ sưu tập
<tên>/data/items/000001/dublin_core.xml   # tập con tương thích DSpace
<tên>/data/items/000001/metadata_unilib.json   # đầy đủ, không mất mát (mọi trường biên mục)
<tên>/data/items/000001/contents          # "tên tệp<TAB>bundle:ORIGINAL" (và bản đọc: bundle:READING)
<tên>/data/items/000001/handle  <tệp PDF ...>
<tên>/data/items/000001/checksums.sha256
```

- **Xuất** (việc nền `Xuất hàng loạt`): chỉ tài liệu mà người yêu cầu xem được theo `decide.ts` (đã kiểm ở API khi tạo yêu cầu; không bỏ qua quyền); đọc tệp từ `originals`, băm lại khi ghi, so với `file.sha256` (xuất cũng là một lần kiểm fixity: sai thì ghi `fixity_check` và bỏ tệp, báo trong `manifest`). **Đích: thư mục của worker** (`BULK_DIR`, ổ gắn riêng), không phải trình duyệt: API không có khoá đọc `originals` và Trình duyệt không bao giờ nhận địa chỉ kho (AGENTS.md). Màn hình hiện đường dẫn và `manifest-sha256.txt`; vận hành lấy ra bằng công cụ của máy chủ. Tải qua gateway để PR sau (cần grant mới ở `media.controller.ts`, thuộc vùng bảo vệ nội dung). Riêng **xuất chỉ metadata** (CSV/JSON/XML) tải được qua API.
- **Nhập:** (a) lệnh `apps/api/src/bulk-import.ts` cho gói lớn, cùng mẫu `ingest.ts`; (b) màn hình cho gói ≤ 200 mục: trình duyệt đọc gói, gửi metadata cho API và **từng PDF qua đường tải sẵn có** (`Uploads`, phần 8 MB, [17.4](../17-tim-kiem-nhap-lieu.md#174-nhập-hàng-loạt-excelcsv-kèm-zip)), kiểm `checksums.sha256` trước khi gửi và API so lại SHA-256 với `file.sha256` sau khi vào kho. Mặc định tạo biểu ghi **ở trạng thái nháp**, quyền đọc `closed` cho tới khi thủ thư đặt (không tự công khai); handle **không** nhập từ gói (cấp mới theo trường, `catalog/handles.ts`), giá trị cũ giữ ở `metadata_unilib.json`.
- `mapfile` (mã mục trong gói → mã biểu ghi tạo ra) lưu ở `preservation.transfer_item`; nhập lại cùng gói thì bỏ qua mục đã có (khoá idempotency = SHA-256 của `dublin_core.xml` + `contents`), và "Hoàn tác nhập" xoá đúng các biểu ghi đã tạo nếu chưa công bố.
- **Giới hạn:** một gói tối đa 10.000 mục (Giả định); tệp lớn hơn 2 GB mỗi tệp chưa thử.

### 3.7. API (`/v1/preservation`, `/v1/analytics/usage`, `/v1/sushi/r51`)

| Gọi | Quyền | Việc |
|---|---|---|
| `GET /v1/preservation/fixity` | `preservation` | Tóm tắt: số tệp, đã kiểm trong chu kỳ, số `mismatch/missing/lost/error`, tuổi tệp cũ nhất |
| `GET /v1/preservation/fixity/failures?state&cursor` | `preservation` | Danh sách tệp hỏng (mã tệp, mã tài liệu, bucket, phát hiện lúc nào) |
| `POST /v1/preservation/fixity/files/:id/recheck`, `.../resolve` | `preservation` | Kiểm lại ngay; ghi cách xử lý (`restored`, `reprocessed`, `accepted_loss`) |
| `GET/PUT /v1/preservation/settings` | `preservation` | Cửa sổ giờ, `max_mbps`, `interval_days` |
| `POST /v1/preservation/bulk-edits` (`/:id/preview`, `/:id/apply`, `/:id/undo`), `GET .../:id` | `cataloger` toàn trường | Mục 3.5 |
| `POST /v1/preservation/exports`, `GET /v1/preservation/exports/:id`, `POST /v1/preservation/imports` (`/:id/items`, `/:id/finish`), `GET .../imports/:id` | `preservation` | Mục 3.6 |
| `GET /v1/analytics/usage?from&to&group` | `analyst` | Số lượt tải/xem theo tháng, theo bộ sưu tập, theo loại |
| `GET /v1/analytics/counter51/:report?...&format=json\|tsv` | `analyst` | Tải báo cáo COUNTER |
| `GET/POST/DELETE /v1/analytics/sushi/clients` | `analyst` | Quản khoá SUSHI (khoá chỉ hiện một lần) |
| `GET /v1/sushi/r51/status`, `members`, `reports`, `reports/{id}` | khoá SUSHI (công khai: `status`) | Mục 3.4 |

Mọi endpoint khai `@Access`. Cờ tắt: `409 feature_off` như analytics.

### 3.8. PDF/A và gói bảo quản: để giai đoạn sau, làm bản tối thiểu

- **PDF/A: không làm đợt này.** Lý do: (1) `file-processor` cố ý xuất "PDF thường" và không dùng Ghostscript vì giấy phép AGPL (`apps/file-processor/Dockerfile:17`, `docs/16-ocr-toan-van.md:169`); (2) chuyển PDF/A đổi byte của bản đọc, mà `sha256` và trình đọc ảnh trang đang dựa vào đó; (3) cần bộ kiểm hợp lệ (như veraPDF) chưa có trong dự án và chưa xác minh giấy phép; (4) chưa có yêu cầu pháp lý đọc được. Đề xuất sau này: chỉ **ghi nhận** bản gốc có khai PDF/A hay không (đọc XMP trong `pdf-inspector`), không chuyển đổi.
- **PREMIS tối thiểu:** bảng `preservation.event` chỉ thêm, trường theo tên PREMIS (`event_type`: `fixity_check`, `ingestion`, `restore`, `bulk_edit`, `export`; `event_at`; `outcome`: `success|failure`; `outcome_detail`; `linking_object` = mã tệp; `agent`: `system` hoặc mã người). Chưa xuất XML PREMIS: để sau khi xác minh được đặc tả (mục 2).
- **OAIS:** gói BagIt ở 3.6 là "gói lưu trữ tối thiểu" (có manifest băm, có metadata đầy đủ, không phụ thuộc UniLib để đọc); chưa dựng SIP/AIP/DIP riêng, chưa kế hoạch bảo quản định dạng. Ghi vào `docs/02-chuc-nang.md` (hứa BagIt, OAIS ở dòng 51) khi gộp, do người điều phối.

## 4. Màn hình (ứng dụng thủ thư, menu tự đăng ký ở `features/<tên>/feature.ts`)

Chỉ ghi nội dung và hành vi; kiểu dáng theo phong cách A của [docs/09 mục 9.4](../09-nhieu-truong.md). Mọi màn hình có trạng thái đang tải, lỗi (thông điệp + "Thử lại"), rỗng, và khi cờ tắt thì một dòng nói tính năng đang tắt.

**Báo cáo toàn vẹn tệp** (`/bao-quan`, vai trò `preservation`, `features/bao-quan`):
- Đầu trang: tổng tệp, % đã kiểm trong chu kỳ, số hỏng/thiếu/mất/lỗi đọc, tệp chưa kiểm lâu nhất, lần chạy cuối của việc nền, trạng thái "Kho không đọc được" nếu có.
- Bảng tệp có vấn đề: tài liệu (nhan đề chỉ hiện cho người có vai trò này), vai trò tệp, loại lỗi, phát hiện lúc, đã kiểm lại chưa, người xử lý. Lọc theo loại lỗi, trạng thái xử lý. Nút "Kiểm lại", "Đánh dấu đã khôi phục / đã dựng lại / chấp nhận mất" (bắt buộc nhập lý do, ghi audit), "Xuất CSV".
- Phần cài đặt (cửa sổ giờ, trần MB/s, chu kỳ). Rỗng: "Chưa có tệp nào hỏng". Chưa có tệp nào được kiểm: hiện ước thời gian xong vòng đầu theo cài đặt hiện tại.

**Thống kê lượt tải** (`/thong-ke/luot-tai`, `analyst`, `features/luot-tai`): chọn kỳ (như dashboard: 3, 6, 12, 24, 36 tháng), nhóm theo tháng, bộ sưu tập, loại tài liệu; số `Investigations` và `Requests`, tổng và unique; số lượt đã loại vì robot (chỉ số tổng, không theo người); tài liệu được tải nhiều nhất (ẩn nhóm dưới 5 như [analytics, mục 3](analytics.md#3-ẩn-nhóm-nhỏ) áp cho màn hình; báo cáo COUNTER giữ số thật); ghi chú ngày bắt đầu đếm. Tải báo cáo COUNTER (IR/TR/PR/DR, JSON hoặc TSV) và chọn năm. Rỗng: "Chưa có số liệu từ ngày <bắt đầu>".

**Cấu hình SUSHI** (`/thong-ke/sushi`, `analyst`): bật/tắt (cờ `sushi`), địa chỉ SUSHI của trường để sao chép, danh sách khoá (tên bên thu thập, `customer_id`, `requestor_id`, lần dùng cuối, bật/tắt), tạo khoá (hiện một lần, có nút sao chép; sau đó chỉ hiện 4 ký tự cuối), thu hồi. Các trường bắt buộc có thông điệp lỗi riêng; trùng `customer_id` bị chặn.

**Nhập/xuất hàng loạt** (`/bao-quan/nhap-xuat`, `preservation`): hai tab. *Xuất*: chọn bộ sưu tập (cây), bao gồm bộ con hay không, chỉ metadata hay kèm tệp; sau khi bấm, hàng đợi công việc có trạng thái (chờ, đang chạy N/M, xong, lỗi), cuối cùng hiện đường dẫn thư mục và mã băm. *Nhập*: chọn gói (≤ 200 mục), bước kiểm trước (số mục, thiếu tệp, checksum sai, trùng đã nhập), bảng kết quả từng mục, "Hoàn tác nhập". Gói lớn: hướng dẫn dùng lệnh.

**Sửa metadata hàng loạt** (`/bien-muc/hang-loat`, `cataloger` toàn trường; menu ở `features/sua-hang-loat`): chọn biểu ghi (bộ lọc hoặc dán danh sách mã, có số đếm), chọn thao tác từ danh mục cố định, bảng xem trước trước/sau (phân trang, đếm không đổi/xung đột/lỗi), nút Áp dụng (xác nhận bằng cách gõ số biểu ghi), tiến độ, kết quả kèm xung đột, nút "Hoàn tác lượt này" (bật 30 ngày), lịch sử các lượt. Lỗi: biểu ghi bị sửa giữa chừng hiện ở danh sách xung đột, không chặn các biểu ghi khác.

## 5. Schema và migration

Lược đồ đã đóng băng: mọi thay đổi `docs/database/schema/` kèm tệp migration **kiểu mở rộng** ([README](../database/migrations/README.md)), số `NNNN` là **"kế tiếp lúc gộp"** (hiện 0001, 0002 đã dùng; nhánh gộp sau đổi sang số lớn nhất). Không sửa `baseline.sql`. Mỗi PR một migration.

| Tệp schema | Tầng | Nội dung | Tiền tố UUID bài thử |
|---|---|---|---|
| `30-repository.sql` (**sửa**) | 30 | `ALTER TABLE repository.file ADD COLUMN fixity_state text NOT NULL DEFAULT 'unchecked' CHECK (fixity_state IN ('unchecked','ok','mismatch','missing','lost'))`, `ADD COLUMN fixity_lease_until timestamptz`; chỉ mục từng phần `file_fixity_due (tenant_id, fixity_checked_at NULLS FIRST) WHERE role IN ('original','reading')` | `30` |
| `32-preservation.sql` (**mới**) | 32 | schema `preservation`: `setting` (cửa sổ, `max_mbps`, `interval_days`; một dòng mỗi trường), `fixity_check` (chỉ thêm: `file_id`, `checked_at`, `bucket`, `outcome` ∈ ok/mismatch/missing/error, `expected_sha256`, `actual_sha256`, `bytes`, `duration_ms`; chỉ ghi dòng lỗi và dòng khôi phục, **không** mỗi lần `ok`, để bảng không phình), `event` (PREMIS-lite, chỉ thêm), `bulk_edit` + `bulk_change`, `transfer_job` + `transfer_item` | `32` |
| `81-analytics-usage.sql` (**mới**, cùng schema `analytics`) | 81 | `usage_event` (`at`, `instance_id`, `digital_object_id`, `kind` ∈ investigation/request, `subject_hash bytea(16)`, `bot boolean`; phân vùng theo ngày hoặc xoá bằng việc nền sau 35 ngày), `item_usage_daily` (`day`, `instance_id`, bốn bộ đếm integer; khoá `(tenant_id, day, instance_id)`), `sushi_client` (`customer_id`, `requestor_id`, `api_key_hash bytea(32)`, `enabled`, `last_used_at`, UNIQUE `(tenant_id, customer_id, requestor_id)`), `setting_counter` (`counter_since date`) | `81` |

- Mọi bảng có `tenant_id DEFAULT tenancy.current_tenant()` và FK `tenancy.tenant`; RLS và quyền do `99-bao-ve.sql` / `tenancy.protect_all()` (không viết `GRANT`, `BEGIN`, `COMMIT`). Bảng chỉ thêm (`fixity_check`, `event`, `usage_event`) theo cách `15-platform.sql`/`65-engagement.sql`: **không UPDATE/DELETE** cho `unilib_app`; `usage_event` cần DELETE cho `unilib_worker` (xoá 35 ngày); worker ghi `file.fixity_*` bằng `unilib_worker`. `sushi_client` ghi bằng `unilib_app`. Cách cấp quyền hẹp: **cần xem `15-platform.sql` khi làm**, chưa đọc kỹ.
- `verify/32-preservation.sql`, `verify/81-analytics-usage.sql` (mới), `verify/30-repository.sql` (thêm kiểm tra cột mới): CHECK `fixity_state`; `fixity_check` không sửa/xoá được; `usage_event` thiếu `subject_hash` bị từ chối; `api_key_hash` đúng 32 byte; trường 2 không thấy dữ liệu của trường 1 (`99-ranh-gioi.sql` tự kiểm khi có dữ liệu ở cả hai trường). Thêm bài thử: cập nhật `fixity_state`/`fixity_lease_until` **không** xếp tài liệu vào `discovery.index_queue` (cùng kiểu `verify/75-discovery.sql:36`).
- **Không `NOT NULL` không `DEFAULT`, không `DROP`/`RENAME`** (công cụ lint của migration sẽ chặn). Đổi `CHECK` sau này theo ví dụ 2 trong README.
- `pnpm db:verify 32` / `81` chạy riêng; `node ops/migrate/migrate.mjs check` phải khớp (có trong `pnpm kiem-tra`).

## 6. Tác động tới LMS và DSpace

- **Không đổi endpoint hiện có.** `/server/api/...`, OAI-PMH, `/.well-known/unilib`, webhook giữ nguyên hình dạng và mã trả về.
- Tệp bitstream mở qua `/server/api/core/bitstreams/:id/content` sẽ có thêm một lời gọi `UsageSink.record` không chờ: **không** đổi header, dải byte, thời gian phản hồi đo được ở mức mili giây (bài thử `media.test.ts` đã có phải vẫn đạt). LMS tải mỗi bitstream một lần, nên lượt LMS được tính là `request` (từ IP và UA của LMS; có thể bị coi là robot nếu UA khớp danh sách: **cần kiểm** UA thật của LMS, chưa có IP/UA).
- Tăng `updated_at` khi **sửa hàng loạt** làm OAI `ListRecords from=` trả thêm biểu ghi: đúng hành vi, nhưng LMS sẽ kéo lại số lượng lớn; báo trước khi chạy lượt trên 1.000 biểu ghi (nhắc ở bước xem trước).
- Cập nhật `fixity_checked_at` không đổi datestamp OAI (đã có bài thử).
- Tệp xuất UniLib SAF không dùng cho LMS.

## 7. Bảo mật, quyền, riêng tư

- **Vai trò mới `preservation`** ("Bảo quản tài liệu số", toàn trường, khai ở `preservation/manifest.ts`) cho fixity và nhập/xuất; **không** kèm quyền xem nội dung đọc (theo AGENTS.md: vai trò quản trị không kèm quyền xem dữ liệu nghiệp vụ). Màn hình toàn vẹn hiện nhan đề để thủ thư xử lý: **Giả định** chấp nhận, vì vai trò do trường cấp; không hiện người đã đọc.
- `analyst`: xem thống kê, tải COUNTER, quản khoá SUSHI (**Giả định**: không tạo vai trò riêng; khoá chỉ cho đọc số tổng hợp).
- Sửa hàng loạt dùng `cataloger` toàn trường, không vai trò mới.
- **Riêng tư thống kê:** không bảng thống kê nào có mã người; `subject_hash` chỉ nằm ở `usage_event` (xoá sau 35 ngày), băm khoá theo ngày, không cho API đọc ra. IP/UA không lưu. COUNTER giữ số thật vì đếm theo tài liệu (như [analytics, mục 3](analytics.md#3-ẩn-nhóm-nhỏ)); màn hình "Thống kê lượt tải" vẫn ẩn nhóm dưới 5 khi có hiện top tài liệu. Chính sách lưu và căn cứ pháp lý của `subject_hash`: **chưa đối chiếu** với [docs/05](../05-bao-mat.md), chờ pháp chế trường.
- **SUSHI:** khóa lưu băm SHA-256, hiện một lần; chống dò (đếm lỗi, trì hoãn tăng dần theo `auth/backoff.ts` nếu dùng lại được: chưa đọc); không nhận trường từ tham số (trường suy ra từ tên miền, AGENTS.md); `status` công khai không lộ số liệu. Mọi lần dùng khoá ghi `last_used_at` (mỗi giờ một lần như `iam.machine_client`).
- **Fixity:** worker đọc `originals` bằng khoá `worker` có sẵn; không thêm quyền S3, không URL ký sẵn. Kết quả hỏng không ghi đường dẫn kho vào thông báo, email hay sự kiện webhook.
- **Xuất hàng loạt** kiểm quyền bằng `decide.ts` trước khi đưa tệp vào gói; người xuất không thể lấy nội dung họ không được đọc. `BULK_DIR` phải nằm ngoài thư mục web, quyền 0700.
- **Nhập:** mọi PDF đi qua quét virus và kiểm PDF như đường tải thường (`Ingestion`); XML (`dublin_core.xml`) đọc bằng bộ phân tích tắt thực thể ngoài (XXE), giới hạn kích thước.
- Mọi thao tác ghi (đổi cài đặt, khoá SUSHI, sửa, nhập, xuất, khôi phục, đánh dấu mất) vào `platform.audit_log` qua `audit()`.

## 8. Kiểm thử tự kiểm (không dựa CI)

Chạy `pnpm kiem-tra --nhanh` trong lúc làm, `pnpm kiem-tra` đủ trước khi mở PR; thêm `node ops/migrate/migrate.mjs check` và `pnpm db:verify 32` / `81` / `30`.

- **Fixity** (`apps/api/test/fixity.test.ts`, SeaweedFS thật như `upload.test.ts`): tệp đúng → `ok`, `fixity_checked_at` đổi; sửa bao nhiêu byte trong kho → `mismatch` sau kiểm lại; xoá object → `missing`; xoá giữa lúc kiểm thì không báo; kho không đọc được → `error`, không tính hỏng; hai worker cùng chạy không kiểm trùng (lease); worker chết giữa chừng, hết lease làm lại; trần `max_mbps` (đo thời gian trên tệp 20 MB); cửa sổ giờ; sự kiện và thông báo không chứa nhan đề; trường A không kiểm tệp trường B; `verify/75` vẫn đạt. `node --test ops/bao-quan/khoi-phuc-tep.test.mjs`: ứng viên sai SHA bị từ chối, đúng thì khôi phục và ghi `event`, mặc định chỉ xem trước.
- **Ghi lượt dùng** (`counter-usage.test.ts`): bộ xả không nằm trong giao dịch đường đọc; đo thời gian `ReadSessions.open` và bitstream có/không sink, chênh không đáng kể (so sánh, không cứng); bộ đệm đầy thì bỏ và đếm; UA robot (mẫu lấy từ danh sách đã chép) bị loại, UA thường thì không; double-click: hai lần cách 29 giây tính một, 31 giây tính hai; unique: cùng người cùng giờ một; chạy gom hai lần ra cùng số; `usage_event` không có IP/UA/mã người (kiểm cột); xoá sau 35 ngày.
- **COUNTER hợp lệ:** (1) tải OpenAPI 3.1 của COUNTER_SUSHI (địa chỉ ở mục 2) **một lần, lưu vào `apps/api/test/fixtures/counter/`** kèm ngày và phiên bản, kiểm phản hồi `status/members/reports/reports/{id}` bằng JSON Schema (cần thêm `ajv`, **không có sẵn** trong repo: đụng `package.json`); nếu không tải được thì ghi "chưa kiểm schema chính thức" ở PR. (2) Vòng khứ hồi: báo cáo UniLib xuất → `parseCounter` có sẵn (`eresource/counter.ts`) → số khớp bảng nguồn. (3) Tổng tháng = tổng ngày; `Total ≥ Unique` ở mọi dòng; mọi `Request` có `Investigation` đi kèm. (4) Công cụ kiểm của COUNTER (nếu có công cụ công khai): **chưa xác minh**, ghi "Chưa kiểm tra được".
- **SUSHI:** thiếu/sai khoá → từ chối đúng mã; khoá bị thu hồi dừng ngay; cờ tắt → 404 trừ `status`; khoảng ngày quá lớn bị chặn; giới hạn tốc độ; trường suy ra từ tên miền, khoá trường A không đọc được trường B.
- **Sửa hàng loạt:** xem trước không ghi gì (đếm dòng không đổi); áp dụng đúng; xung đột (sửa giữa chừng) bị bỏ qua, không đè; hoàn tác trả đúng `before`; hoàn tác biểu ghi đã sửa tiếp thì liệt kê; mọi lô có audit; `cataloger` một cơ sở bị 403; `updated_at` đổi → OAI có datestamp mới.
- **Nhập/xuất:** xuất rồi nhập vào trường thử khác: metadata và SHA-256 tệp khớp từng mục; sai checksum bị từ chối; nhập lại cùng gói không nhân đôi; XXE bị chặn; không đưa ra tệp mà người xuất không đọc được; `decide.ts` không bị bỏ qua.
- **Màn hình** (`apps/admin/test/tinh-nang/bao-quan.mjs`, `luot-tai.mjs`, `sushi.mjs`, `sua-hang-loat.mjs`, `nhap-xuat.mjs`) theo mẫu có sẵn, kèm axe nếu bài thử trình duyệt hiện đã có.
- Bài `ops/` (khôi phục) **chưa nằm trong `pnpm kiem-tra`** ([12-tien-do](../12-tien-do.md)): chạy tay và ghi vào PR.
- Chưa kiểm được: ngân sách I/O trên cụm 4 máy thật, `filer.backup` thật, COUNTER Registry, nhà thu thập SUSHI thật, UA thật của LMS.

## 9. Kế hoạch PR và commit

Nhánh việc từ `develop` mới nhất; PR vào `develop` (đổi đích, `gh pr create --base develop`); hỏi người dùng trước khi mở và gộp; merge bằng "Create a merge commit". Mỗi PR dưới ~800 dòng mã không tính test; vượt thì tách. Commit và mô tả PR bằng tiếng Việt, ghi "Tệp dùng chung đã sửa", "Đã chạy", "Chưa kiểm tra được". Chạy `node scripts/kiem-tep-dung-chung.mjs` trước mỗi PR (chỉ đọc kết quả; **không sửa script**).

| PR | Nội dung | Vùng sở hữu (tệp mới) | Tệp của module khác phải đụng |
|---|---|---|---|
| 1 | Fixity + màn hình Báo cáo toàn vẹn + lệnh khôi phục | `modules/preservation/{manifest,fixity,settings,preservation.module,...}.ts`, `packages/contracts/src/events/preservation.ts`, `schema/32-preservation.sql`, `verify/32-*`, `migrations/NNNN-bao-quan.sql`, `features/bao-quan`, `app/bao-quan`, `ops/bao-quan/**`, `test/fixity.test.ts` | `schema/30-repository.sql` + `verify/30-repository.sql` (2 cột `file`) |
| 2 | Ghi lượt dùng, robot, gom, màn hình Thống kê lượt tải | `analytics/public/usage.ts`, `analytics/usage-*.ts`, `analytics/robots/**`, `schema/81-analytics-usage.sql`, `verify/81-*`, `migrations`, `features/luot-tai`, `app/thong-ke/luot-tai` | `access/read-sessions.ts` (2 lời gọi), `access/public-files.ts` (1), `catalog/catalog.module.ts:56` (1) |
| 3 | Báo cáo TR/IR/DR/PR (JSON, TSV) + SUSHI máy chủ + màn hình Cấu hình SUSHI | `analytics/counter51/**`, `analytics/sushi*.ts`, `features/sushi`, `app/thong-ke/sushi`, test | `package.json` (`ajv` devDependency), tải OpenAPI vào `test/fixtures` |
| 4 | Sửa metadata hàng loạt | `preservation/bulk-edit*.ts`, `catalog/public/bulk-edit.ts`, `features/sua-hang-loat`, `app/bien-muc/hang-loat` | `catalog` (chỉ thêm tệp, gọi `cataloging.service`) |
| 5 | Nhập/xuất SAF + BagIt + màn hình Nhập/xuất | `preservation/transfer-*.ts`, `apps/api/src/bulk-import.ts`, `features/nhap-xuat`, `app/bao-quan/nhap-xuat` | `package.json` (thư viện zip/XML nếu cần: không có sẵn `jszip`, `fflate`, `yauzl`) |

(PR phụ 6, chỉ nếu còn chỗ: SUSHI client cho `eresource`; vùng `eresource/sushi-*.ts`, `schema/47-eresource.sql` bảng mới.)

- **Thứ tự:** 1 độc lập, làm trước (rủi ro thấp, đóng ngay lỗ hổng fixity). 2 trước 3 (3 cần dữ liệu của 2). 4 và 5 độc lập với 2, 3; 4 trước 5 vì 5 dùng `catalog/public`. PR 1 và 2 có thể chạy song song vì không chung tệp nào ngoài `package.json`/schema (khác tệp).
- **Tệp dùng chung** (theo `scripts/kiem-tep-dung-chung.mjs`): `package.json` (PR 3, 5); schema `30` không nằm trong danh sách nhưng là tệp của module khác. `README.md` và `docs/12-tien-do.md` **không sửa** (người điều phối). Biến môi trường mới (`BULK_DIR`) ghi trong đặc tả này, người điều phối thêm vào README.
- **Tránh conflict với đợt khác:** *Đợt A* (repository chuẩn) cũng chạm `catalog/` và `integration/` (browse, `citation_*`, OAI): PR 2 chỉ thêm **một dòng** ở `catalog.module.ts:56` và PR 4 chỉ thêm tệp trong `catalog/public/`; yêu cầu Đợt A không định dạng lại `catalog.module.ts`; nếu cả hai cùng sửa, PR sau rebase. Đợt A dự kiến đụng `30-repository.sql`/`20-catalog.sql` (schema `collection`, metadata registry): PR 1 chỉ `ADD COLUMN`, lấy số migration lúc gộp. *Đợt D* (OpenAPI, rate limit, scope máy-máy, header, audit ip): SUSHI dùng giới hạn riêng và khoá riêng, **không** thêm scope vào `machine-token.ts`; khai báo OpenAPI cho `/v1/sushi` do đợt D bổ sung. Hai đợt đều không sửa `access/read-sessions.ts` ngoài chỗ này: **báo đợt D** nếu họ định bọc `grant`. *Đợt E* (pháp lý: "Dữ liệu của tôi", cờ đề tài mật): `usage_event` phải nằm trong danh mục dữ liệu cá nhân và `subject_hash` trong luồng xoá/xuất của người dùng (xoá sau 35 ngày); thỏa thuận với E về `preservation.event` có `agent` là mã người. Cờ đề tài mật của E sẽ **cần chặn** xuất SAF (kiểm bằng `decide.ts` là đủ).
- Mỗi commit một việc, thông điệp tiếng Việt; không gộp migration và mã tính năng khác PR.

## 10. Giả định chờ xác nhận

1. COUNTER không dùng TR và DR cho kho (mục 2): SUSHI chỉ phát IR và PR, TR và DR giữ ở màn hình để xem nội bộ. Muốn bỏ hẳn hay phát cả bốn thì sửa một chỗ.
2. SUSHI xác thực bằng `customer_id`/`requestor_id`/`api_key` trong query (8.2 không nêu tên tham số).
3. Mọi `request` cũng đếm vào `investigation`.
4. `pattern` của danh sách robot là regex không phân biệt hoa thường.
5. Giữ `usage_event` 35 ngày, khoá băm xoay theo ngày; pháp chế trường duyệt.
6. Cửa sổ fixity 22:00–05:00, 8 MB/s, chu kỳ 90 ngày; cảnh báo cho vai trò `preservation`.
7. Chỉ kiểm `original` và `reading`.
8. `analyst` quản khoá SUSHI; vai trò mới duy nhất là `preservation`.
9. Sửa hàng loạt không đụng nhan đề, tác giả, định danh, quyền đọc.
10. Xuất ra thư mục worker, tải qua gateway để sau; gói ≤ 200 mục nhập từ trình duyệt.
11. Web gửi đúng IP và User-Agent của người xem tới API khi gọi `GET /v1/instances/:id` từ phía máy chủ (SSR); **chưa kiểm** (nếu không, mọi lượt xem trang biểu ghi giống một người và bị gộp mất).
12. Nhật ký sự kiện bảo quản dùng tên PREMIS nhưng chưa xuất XML PREMIS.

## 11. Rủi ro

- **Lỗi đọc kho báo thành hỏng tệp** (báo động giả): chặn bằng kiểm lại sau 1 giờ và phân biệt `error`/`mismatch`. Ngược lại, kho hỏng hàng loạt: ngưỡng "kho không đọc được".
- **Fixity đè băng thông đọc của bạn đọc** trên cụm HDD: cửa sổ đêm + trần MB/s; nhưng **chưa đo** (docs/07 mục 7.7).
- **Vòng phụ thuộc DI** giữa `analytics` ↔ `access` (analytics đã nhập `today` từ access: `analytics.module.ts:4`): `UsageSink` ở một module nhỏ riêng không nhập access, hoặc truyền `today` vào; nếu Nest báo vòng thì tách `analytics/public/usage.ts` thành `UsageModule`.
- **Mất sự kiện** khi tiến trình chết (≤ 5 giây) và khi bộ đệm đầy: số COUNTER thấp hơn thực tế một chút; ghi ở báo cáo. Có bộ đếm `usage_dropped`.
- **Dữ liệu lịch sử:** không có `Investigations` và UA trước ngày bật; số cũ lệch so với số mới (so sánh năm cũ gây hiểu nhầm).
- **Số LMS** làm phình `Requests` (mỗi lần LMS kéo lại), nếu UA khớp danh sách robot thì bị loại: cần xem UA thật.
- **Sửa hàng loạt** tạo nhiều `updated_at` → OAI kéo lại cả lô; hoàn tác chỉ khôi phục các trường đã sửa, không phải mọi thứ.
- **SAF không chuẩn:** `dublin_core.xml` của UniLib (≈12 trường cố định, chưa có `dcterms.*`, rà soát) có thể mất thông tin so với DSpace; bù bằng `metadata_unilib.json`. Nhập từ DSpace thật chưa thử.
- **Xuất tệp lớn** đè lên đĩa `BULK_DIR`: trần dung lượng và kiểm chỗ trống trước khi bắt đầu.
- **Thiếu thư viện** zip, XML, JSON Schema trong repo (kiểm `package.json` không thấy): thêm dependency là chỗ dễ conflict `pnpm-lock.yaml`; làm ở PR riêng, rebase lock.
- **Cấp quyền hẹp** cho bảng chỉ-thêm và `usage_event` (xoá bởi worker): chưa đọc kỹ `15-platform.sql`/`99-bao-ve.sql`; có thể phải xin người duyệt như hàm `SECURITY DEFINER`.
- **Không đạt COUNTER:** công cụ kiểm, Registry, kiểm toán độc lập chưa có. Chỉ tuyên bố "theo các quy tắc đã đọc", không dùng nhãn "COUNTER compliant".

## 12. Đã làm và chưa làm

**Đã làm (PR 1, nhánh `claude/bq-fixity`, 29/12/2026): fixity, màn hình Báo cáo toàn vẹn tệp, lệnh khôi phục** (mục 3.1, 3.2, phần fixity của 3.7, mục 4 phần Báo cáo toàn vẹn tệp, mục 5 các tệp `30`, `32`, mục 7, 8, 9 của PR 1).

- Lược đồ: `repository.file.fixity_state`, `fixity_lease_until`, chỉ mục `file_fixity_due` và `file_fixity_urgent` (tệp cần kiểm lại gấp, rất ít dòng); schema `preservation` (`setting`, `fixity_check` chỉ thêm, `event` kiểu PREMIS chỉ thêm) ở `32-preservation.sql`; migration `0012-bao-quan-fixity.sql` (số "kế tiếp lúc gộp"); `verify/32`, `verify/30`, thêm một bài thử ở `verify/75` (hai cột mới không xếp tài liệu vào `index_queue`).
- Module `preservation`: vai trò `preservation`, cờ `preservation` (mặc định tắt), việc nền `Kiểm toàn vẹn tệp` (`fixity.ts`), sự kiện `vn.edu.unilib.file.fixity_failed.v1` ở `packages/contracts` (chỉ mã tệp, mã tài liệu số, vai trò, loại lỗi), thư báo qua `Notifier`, `audit()`.
- Việc nền: nhận tệp bằng lease và `SKIP LOCKED` (lease 15 phút cộng thời gian đọc theo cỡ tệp), không giữ giao dịch lúc đọc kho; đọc luồng có trần MB/s (`throttle.ts`); cửa sổ giờ theo giờ Việt Nam; bản gốc trước bản đọc; tệp chưa kiểm trước tệp đã kiểm. Phân biệt `mismatch`, `missing`, `error`; thấy hỏng lần đầu thì kiểm lại sau 1 giờ mới xác nhận; kiểm lại gấp (thủ thư bấm, hoặc đang chờ xác nhận) không bị cửa sổ giờ chặn; tệp bị gỡ giữa lúc kiểm thì không báo; đọc kho lỗi 5 lần liền thì báo "kho không đọc được" và nghỉ 15 phút.
- API `/v1/preservation`: `fixity`, `fixity/failures`, `fixity/failures/export` (CSV không kèm nhan đề, thêm so với bảng mục 3.7), `fixity/files/:id/recheck`, `fixity/files/:id/resolve`, `settings`. Cờ tắt: `GET` báo `enabled: false`, thao tác ghi trả 409 `feature_off`.
- Màn hình `/bao-quan` (`apps/admin/src/features/bao-quan`, `app/bao-quan`): ô số, tab theo loại lỗi, bảng tệp có vấn đề, Kiểm lại, Ghi cách xử lý, Xuất CSV, cài đặt; đủ trạng thái đang tải, lỗi (Thử lại), rỗng, cờ tắt, kho không đọc được, chưa kiểm tệp nào (ước thời gian vòng đầu).
- Lệnh `ops/bao-quan/khoi-phuc-tep.mjs`, `ops/bao-quan/README.md`, bài thử `node --test ops/bao-quan/khoi-phuc-tep.test.mjs`.
- Bài thử: `apps/api/test/fixity.test.ts` (PostgreSQL, SeaweedFS thật), `apps/admin/test/tinh-nang/bao-quan.mjs` (trình duyệt).
- Có sẵn từ trước và dùng lại: `analytics/counter.ts` (IR TSV), `analytics/readings.ts` (gom lượt đọc), `eresource/counter.ts` (đọc COUNTER 5.1 JSON/TSV), `@BackgroundJob`, `audit()`, `ObjectStorage` (danh tính `worker`), `Notifier`, `outbound/safe-get.ts`.

**Điều làm khác hoặc thêm so với bản viết đặc tả (giả định mới):**

- `preservation.setting` giữ cả trạng thái do worker ghi (`consecutive_errors`, `storage_alert_at`, `last_run_at`, `last_run_files`) cạnh cài đặt; giờ chạy lưu hai cột `window_start_hour`, `window_end_hour` (0 đến 23), hai giờ bằng nhau là chạy cả ngày.
- `fixity_check` có thêm cột `attempt` (1: lần đầu thấy, 2: lần xác nhận hay gỡ nghi) và `detail` (chỉ tên lỗi, không đường dẫn). Ngoài dòng lỗi và dòng khôi phục còn ghi một dòng `ok` khi lần kiểm lại gỡ được một lần nghi hay một lần báo hỏng. `event_type` thêm `fixity_resolve` (thủ thư ghi cách xử lý).
- "Lỗi đọc kho" ở màn hình đếm tệp có dòng `error` trong 24 giờ qua mà không đang hỏng; lỗi đọc không đổi `fixity_state`.
- "Kiểm lại" ở API chỉ xoá `fixity_checked_at` (cột này cùng `fixity_state` khác `unchecked` là dấu "cần kiểm gấp") để worker làm trong vòng một phút, vì API không có khoá đọc kho. Tệp chưa kiểm lần đầu (`unchecked`) thì từ chối, việc kiểm sẽ tự làm tới lượt.
- Ghi cách xử lý `restored`, `reprocessed` chỉ ghi sự kiện và xin kiểm lại; tệp hết báo hỏng khi worker kiểm lại thấy đúng. `accepted_loss` đặt `lost` ngay và tệp `lost` không bị kiểm nữa. `reprocessed` chỉ cho bản đọc.
- `apps/api/dist/reprocess.js` hiện chỉ nhận tài liệu chưa từng xử lý (`processing IS NULL`), không nhặt được bản đọc đã xử lý mà bị hỏng: **chưa có lệnh dựng lại bản đọc hỏng** như mục 3.2 bước 2 mong. README ghi hai cách tạm.
- Đặc tả ghi "tệp chưa nằm trong `pnpm kiem-tra`" cho bài `ops/`; bài thử khôi phục chạy tay.

**Chưa làm:** mục 3.3 đến 3.7 phần ngoài fixity (ghi lượt dùng, TR/IR/DR/PR JSON và TSV, SUSHI, SUSHI client, sửa hàng loạt, SAF/BagIt); bốn màn hình còn lại của mục 4 (Thống kê lượt tải, Cấu hình SUSHI, Nhập/xuất, Sửa metadata hàng loạt); schema `33`, `34`, `81`; lệnh dựng lại bản đọc hỏng; tải gói xuất qua gateway; xuất PREMIS XML, PDF/A, SIP/AIP/DIP; đăng ký COUNTER Registry.

**Chưa kiểm tra được:** ngân sách I/O trên cụm thật (trần 8 MB/giây, cửa sổ đêm chỉ tính trên giấy; bài thử chỉ đo 20 MB ở 10 MB/giây); bản sao lưu `filer.backup` thật; lệnh khôi phục với kho SeaweedFS thật qua dòng lệnh (bài thử dùng kho giả); bài thử trình duyệt `bao-quan.mjs` (chưa chạy do xung đột cổng với `thu-chay.sh`); kiểm schema COUNTER chính thức (chưa tải OpenAPI); công cụ kiểm của COUNTER; mục 8.2 (xác thực), 3.3.7 (bộ lọc), Appendix D (mã lỗi) của COUNTER; trang SAF của DSpace; OAIS, BagIt, PREMIS (bốn thực thể); UA và IP thật của LMS; hành vi web SSR chuyển IP/UA.

**Đã làm, PR 2 (lượt dùng):**
- Schema `81-analytics-usage.sql`, migration `0013-luot-dung-counter.sql`: `usage_key`, `usage_event`, `item_usage_daily`, `usage_excluded_daily`, `setting_counter`. API chỉ ghi thêm lượt thô, không đọc lại được; worker gom và xoá sau 35 ngày.
- `UsageSink.record` đồng bộ, bộ đệm 5.000, ghi mỗi 5 giây ngoài giao dịch của đường đọc; gắn ở mở phiên đọc, tải, tệp mở và trang biểu ghi.
- Danh sách robot của COUNTER-Robots (327 mẫu, đều là regex hợp lệ), cập nhật bằng `node apps/api/src/modules/analytics/robots/cap-nhat.mjs`.
- `GET /v1/analytics/usage` và màn hình Thống kê lượt tải.

**Đã làm, PR 3 (COUNTER 5.1, SUSHI):**
- `analytics/counter51/`: IR, TR, PR, DR dạng JSON và TSV; `GET /v1/analytics/counter51/:report`.
- Migration `0016-sushi.sql` (`sushi_client`), cờ `sushi`, bốn đường `/v1/sushi/r51`, quản khoá và màn hình Cấu hình SUSHI.
- Bài thử: `counter-usage.test.ts`, `counter51-sushi.test.ts`, `verify/81-analytics-usage.sql`, `tinh-nang/luot-tai.mjs`, `tinh-nang/sushi.mjs`.

**Khác thiết kế ban đầu:**
- Khoá băm sinh ngẫu nhiên mỗi trường mỗi ngày, để trong CSDL và xoá sau khi hết ngày; không suy từ biến môi trường.
- Gom từ ngày của lần chạy trước thay cho 7 ngày cố định: máy yếu chỉ đọc một ngày mỗi giờ, worker nghỉ lâu thì tự tính bù tới 35 ngày.
- Cổng bạn đọc và media-gateway chuyển User-Agent, gateway chuyển thêm chuỗi IP, tới API: không có thì mọi lượt bị coi là robot hoặc là một người.
- Gateway không đếm yêu cầu HEAD, dải không bắt đầu từ đầu tệp và `bytes=0-0` (LMS dùng để thử quyền).
- `customer_id` là duy nhất trong một trường, không chỉ duy nhất theo cặp với `requestor_id`.
- SUSHI trả cùng một lỗi 2020 cho sai mã, sai khoá và khoá đã tắt, để không dò được bên nào có khoá.
- SUSHI chỉ trả tháng đã gom trọn. Tài liệu không còn công bố giữ số lượt nhưng để trống nhan đề.
- Giới hạn 30 yêu cầu mỗi phút dùng bộ đếm có sẵn của đợt D.

**Phải làm khi triển khai:**
- Proxy ở tên miền kho hiện chỉ cho `/server/*` và `/.well-known/unilib` tới API (`apps/api/src/van-hanh/proxy-config.ts`, `ops/cai-dat/Caddyfile.mau`). Muốn bên ngoài gọi được SUSHI thì thêm `/v1/sushi/r51/*`. Chưa sửa vì hai tệp này thuộc đợt C và mở thêm một đường ra Internet.
- Khoá SUSHI nằm trong query: nếu bật nhật ký truy cập ở proxy thì phải bỏ phần query.
- API phải coi web và media-gateway là proxy tin cậy (`TRUSTED_PROXIES`) thì mới phân biệt được người theo IP.

**Hạn chế đã biết:**
- Bấm đúp vắt qua nửa đêm tính là hai lượt vì khoá băm đổi theo ngày.
- Lượt xem trang nhận người bằng IP và User-Agent, lượt đọc của người đã đăng nhập nhận bằng tài khoản, nên một người có thể tính thành hai ở `Unique_Item_Investigations`.
- Bản sao cấp theo yêu cầu (`copy-grant`) chưa được đếm. Lượt xem của người đang duyệt bài không đếm.
- Báo cáo chưa có thuộc tính tuỳ chọn (tác giả, YOP, Access_Type, Access_Method) và bộ lọc ngoài Metric_Type, Data_Type; tham số khác bị bỏ qua kèm ghi chú 3050.

**Chưa làm ở hai PR này:** SUSHI client cho `eresource`; đăng ký COUNTER Registry; khai OpenAPI cho `/v1/sushi`. Các phần khác của đợt B (fixity, khôi phục, sửa hàng loạt, SAF/BagIt, PREMIS) theo dõi ở PR tương ứng.

**Chưa kiểm tra được:** **chưa kiểm schema chính thức** của COUNTER_SUSHI (hình dạng `status`, `members`, `reports` và báo cáo JSON viết theo trang tài liệu và hiểu biết chung, kiểm bằng bài thử viết tay); công cụ kiểm của COUNTER; bên thu thập SUSHI thật; tốc độ báo cáo 36 tháng với kho lớn; ngân sách I/O trên cụm thật; bản sao lưu `filer.backup` thật; trang SAF của DSpace; OAIS, BagIt, PREMIS (bốn thực thể); UA thật của LMS trên máy đang chạy (mã nguồn LMS dùng `LMS-DSpace/1.0`, không khớp danh sách robot).

**PR 4, sửa metadata hàng loạt (đã có mã, nhánh `claude/bq-bulk`):**
- **Đã làm:** schema `33-preservation-bulk.sql` (`preservation.bulk_edit`, `bulk_change`; tạo schema `preservation` bằng `IF NOT EXISTS` nên không phụ thuộc tệp 32) kèm `verify/33-*` và migration `0014-sua-hang-loat.sql`; module `modules/bulk-edit/` (cờ `bulk_edit` mặc định tắt, không vai trò mới: dùng `cataloger` toàn trường, người phụ trách một cơ sở nhận 403 `library_wide_only`); cửa `catalog/public/bulk-edit.ts` (ghi qua `CatalogingService.write`, khoá lạc quan theo `updated_at`, ghi lịch sử biên mục); API `/v1/preservation/bulk-edits` (`options`, danh sách, tạo, `preview`, `apply`, `undo`, chi tiết); việc nền `Áp sửa metadata hàng loạt` (lô 200 biểu ghi một giao dịch, mỗi biểu ghi một savepoint, mỗi lô một `audit()`); màn hình `/bien-muc/hang-loat` (`features/sua-hang-loat`); bài thử `apps/api/test/bulk-edit.test.ts` (21 bài) và `apps/admin/test/tinh-nang/sua-hang-loat.mjs`.
- **Danh mục thao tác** (cố định, ở `bulk-edit/operations.ts`): thêm/bỏ đề mục; thêm/bỏ/đặt đúng một bộ sưu tập; đặt ngôn ngữ, nhà xuất bản, năm; thay chữ trong nhà xuất bản và tóm tắt (vi/en); đổi loại theo bảng (`bulk-edit/kinds.ts`: sách ↔ giáo trình/tài liệu khác, học liệu điện tử ↔ khoá học trực tuyến, và chỉ khi MARC của biểu ghi vẫn khớp loại mới). Không có thao tác lên nhan đề, tác giả, định danh, quyền đọc.
- **Hành vi đã chốt khi làm:** xem trước không ghi gì vào biên mục (chỉ ghi số đếm và ngày sửa cuối của các biểu ghi sẽ đổi vào dòng của chính lượt sửa, để dò xung đột); áp dụng cần gõ đúng số biểu ghi sẽ sửa, trên 1.000 biểu ghi cần thêm xác nhận đã biết LMS sẽ kéo lại qua OAI-PMH (API bắt buộc, không chỉ giao diện); hoàn tác trả lại các trường đã sửa cho biểu ghi còn nguyên giá trị `after` và chưa có lượt sửa hàng loạt nào khác áp sau, còn lại liệt kê là "không hoàn tác được"; hạn hoàn tác 30 ngày tính từ lúc lô cuối xong; luận văn đang nộp (`repository.submission` chưa `published`) bị bỏ qua và báo lỗi.
- **Lưu ý:** mọi thay đổi ở bảng con của biểu ghi (đề mục, bộ sưu tập, tác giả, định danh) tự chạm `updated_at` qua trigger `discovery.touch`, nên đổi một đề mục cũng làm OAI báo datestamp mới.

**Chưa làm:** mục 3 và 4 toàn bộ (fixity, khôi phục, ghi lượt dùng, TR/IR/DR/PR JSON và TSV, SUSHI, SUSHI client, SAF/BagIt; sửa hàng loạt đã làm ở PR 4, xem trên); schema `32`, `81` (schema `33` của sửa hàng loạt đã làm), hai cột `repository.file` và các migration; vai trò `preservation`; tải gói xuất qua gateway; xuất PREMIS XML, PDF/A, SIP/AIP/DIP; đăng ký COUNTER Registry.

**Chưa kiểm tra được:** ngân sách I/O trên cụm thật; bản sao lưu `filer.backup` thật; kiểm schema COUNTER chính thức (chưa tải OpenAPI); công cụ kiểm của COUNTER; mục 8.2 (xác thực), 3.3.7 (bộ lọc), Appendix D (mã lỗi) của COUNTER; trang SAF của DSpace; OAIS, BagIt, PREMIS (bốn thực thể); UA và IP thật của LMS; hành vi web SSR chuyển IP/UA; riêng sửa hàng loạt: bài thử trình duyệt `sua-hang-loat.mjs` (cần `scripts/thu-chay.sh`), thời gian áp 5.000 biểu ghi trên dữ liệu thật, và OAI kéo lại thật từ LMS sau một lượt trên 1.000 biểu ghi.

**Chưa kiểm tra được:** ngân sách I/O trên cụm thật; bản sao lưu `filer.backup` thật; kiểm schema COUNTER chính thức (chưa tải OpenAPI); công cụ kiểm của COUNTER; mục 8.2 (xác thực), 3.3.7 (bộ lọc), Appendix D (mã lỗi) của COUNTER; trang SAF của DSpace; OAIS, BagIt, PREMIS (bốn thực thể); UA và IP thật của LMS; hành vi web SSR chuyển IP/UA.

### 12.1. Nhập/xuất hàng loạt kiểu SAF (PR 5)

Phần này thay các ý về SAF/BagIt ở ba đoạn trên (đoạn "Đã làm", "Chưa làm" chưa sửa để khỏi conflict với các PR khác; người điều phối gộp khi cập nhật).

**Đã làm** (mục 3.6, 3.7 dòng `exports`/`imports`, mục 4 màn hình Nhập/xuất, mục 8 phần Nhập/xuất):

- Mã: `apps/api/src/modules/bulk-transfer/` (`manifest.ts` riêng), cổng `catalog/public/saf.ts` và `access/public/exportable.ts` (chỉ thêm tệp), lệnh `apps/api/src/bulk-import.ts`, màn hình `apps/admin/src/features/nhap-xuat/` + `app/bao-quan/nhap-xuat` + cầu nối `app/api/nhap-xuat`. Bài thử `apps/api/test/bulk-transfer.test.ts` (17 ca: khứ hồi xuất → nhập sang trường khác, sai checksum, nhập lại không nhân đôi, XXE và XML nở, `decide.ts` được hỏi lại mỗi lần xuất, kho bị sửa, thiếu/thừa quyền `BULK_DIR`, tách trường).
- Schema `34-preservation-transfer.sql` (`preservation.transfer_job`, `transfer_item`; không tham chiếu tệp 32/33), `verify/34-*`, migration **`0015-nhap-xuat-saf.sql`** (0012 fixity, 0013 lượt dùng, 0014 sửa hàng loạt do nhánh khác giữ).
- Cờ `bulk_transfer` (`declareFeature`, mặc định **tắt**; tắt thì 409 `feature_off`). Không thêm vai trò: giai đoạn này dùng **`cataloger` toàn trường** (người phụ trách một cơ sở bị 403). **Khi nhánh fixity thêm vai trò `preservation` thì chuyển các endpoint và menu `nhap-xuat` sang vai trò đó** (đổi `@Access` ở `bulk-transfer.module.ts`, `wholeSchool` ở `support.ts`, `roles` ở `features/nhap-xuat/feature.ts`).
- **Biến môi trường `BULK_DIR`** (người điều phối thêm vào README): thư mục tuyệt đối trên máy chạy **worker**, chứa gói xuất ở `<BULK_DIR>/<mã trường>/<mã việc>/<tên gói>/`. Phải do chủ tiến trình sở hữu, quyền **0700** (mã từ chối nếu nhóm hay người khác có quyền), nằm ngoài thư mục web, đủ chỗ trống (kiểm bằng `statfs`: tổng byte tệp sẽ ghi + 64 MB). Không đặt thì việc xuất gói báo lỗi rõ; xuất chỉ metadata vẫn chạy.
- **Xuất gói**: API chỉ tạo yêu cầu (`POST /v1/bulk-transfer/exports`); việc nền `Xuất hàng loạt` ở worker nhận việc có lease (như ingest), đọc `originals` bằng khoá `worker`, băm lại SHA-256 khi ghi và so với `file.sha256` và `byte_size`; sai thì xoá tệp vừa ghi, bỏ tệp khỏi gói, ghi `audit` (`bulk.export.file_sha256_mismatch` hoặc `_missing`) và liệt kê ở `failed` trong `data/manifest.json`. Chỉ bản gốc (`original`, phiên bản mới nhất, đã quét sạch) và chỉ khi `decide.ts` cho **người yêu cầu tải về** (`action = 'download'`, qua `downloadableBy`, luôn coi như ở ngoài thư viện, tài liệu chưa công bố không bao giờ vào); hỏi lại mỗi lần chạy, không dùng kết quả lúc tạo yêu cầu. Tệp bị bỏ ghi ở `excluded`. Chỉ biểu ghi `public` trong bộ sưu tập (và bộ con nếu chọn). Một gói tối đa 10.000 mục. Việc chạy trong lúc worker tắt thì hết lease và làm lại từ đầu (xoá thư mục dở).
- **Bố cục gói** (BagIt tối thiểu + SAF): đúng mục 3.6, thêm `data/manifest.json` (`format: "unilib-saf/1"`, từng mục: `files`, `excluded`, `failed`) và `checksums.sha256` mỗi mục (`<sha256>  <tên tệp>`, gồm cả `dublin_core.xml`, `contents`, `metadata_unilib.json`, `handle`). `contents`: `<tên>\tbundle:ORIGINAL\tdescription:<nhãn>`. `bagit.txt`, `manifest-sha256.txt` (mọi tệp dưới `data/`), `bag-info.txt` (`Payload-Oxum`, `UniLib-Tenant`). `sha256sum -c manifest-sha256.txt` kiểm được gói mà không cần UniLib. `dublin_core.xml` ≈ 12 trường (`dcvalue element/qualifier/language`); `metadata_unilib.json` đủ mọi trường biên mục, khoa, bộ sưu tập, handle cũ (chỉ để tra cứu). Chưa xuất bản đọc (`bundle:READING`).
- **Xuất chỉ metadata** `GET /v1/bulk-transfer/metadata?collection=&children=&format=csv|json|xml`: CSV cùng cột với tệp mẫu nhập bảng tính (thêm `ma_nguon`, `handle`), có BOM UTF-8, ô bắt đầu bằng `= + - @` được chặn bằng dấu nháy; tối đa 10.000 biểu ghi; vai trò dịch giả/cộng tác viên chỉ có ở JSON và gói SAF.
- **Nhập** — (a) lệnh `node dist/bulk-import.js --truong <mã> --nguoi <mã người> --goi <thư mục> [--chi-kiem]` (gói tới 10.000 mục; `--nguoi` phải giữ vai trò `cataloger` toàn trường), (b) màn hình cho ≤ 200 mục. Cả hai đi qua `BulkImport`: mỗi mục thành **biểu ghi nháp** (`visibility = 'staff'`, không công bố, không tạo bản in), **không nhập handle**, khoa/bộ sưu tập không có ở trường đích thì bỏ qua và cảnh báo. Tệp PDF vào qua `Uploads` rồi `Ingestion` (quét virus, kiểm PDF, OCR/làm sạch như tải thường), quyền đọc **`closed`**. Lệnh kiểm cả gói bằng manifest BagIt trước (sai một byte là từ chối cả gói), rồi từng mục so `checksums.sha256` với tệp thật (sai thì loại mục đó). Màn hình (trình duyệt đọc **thư mục** bằng `webkitdirectory`, không cần ZIP) băm SHA-256 từng tệp bản gốc và so `checksums.sha256` trước khi gửi, rồi gửi từng PDF qua đường tải sẵn có; sau khi tệp vào kho **API so lại SHA-256 của bản gốc với SHA-256 trong gói** (`GET /v1/bulk-transfer/imports/:id` trả `verified` / `checksum_mismatch` / `processing` / `failed` / `waiting` cho từng tệp, tính lại từ CSDL mỗi lần).
- **Idempotency**: khoá = SHA-256(`dublin_core.xml` + byte NUL + `contents`), lưu ở `catalog.instance.import_key` (đã có ràng buộc duy nhất theo trường) và `transfer_item.import_key`; nhập lại cùng gói thì mục được nhận ra (`duplicate`), không tạo biểu ghi, không tải lại tệp đã có. `transfer_item` chính là mapfile (tên mục → biểu ghi).
- **Hoàn tác nhập** (`POST .../imports/:id/undo`): xoá bản nháp do lần nhập tạo mà chưa ai sửa (`version = 1`), chưa công bố, chưa có bản in, **chưa có tệp số hay lượt tải**; biểu ghi đã gắn tệp được **giữ** và đếm vào "giữ lại" (giống nhập MARC/bảng tính; xoá tệp đã vào kho là việc riêng, chưa làm). Đặc tả mục 3.6 viết "xoá đúng các biểu ghi đã tạo nếu chưa công bố": bản này hẹp hơn cho an toàn.
- **XML**: `dublin_core.xml` đọc bằng `saxes` (đã có trong `package.json`, **không thêm dependency nào**). **Từ chối mọi khai báo DOCTYPE** (nên không có thực thể ngoài/XXE và không có thực thể nở), chỉ nhận phần tử `dublin_core` và `dcvalue`, tối đa 1 MB và 1.000 giá trị; `contents` và `metadata_unilib.json` cũng ≤ 1 MB; tên tệp trong `contents` chỉ là một đoạn đường dẫn (không `/`, `\`, `..`, không bắt đầu bằng dấu chấm), tối đa 50 tệp mỗi mục. Qua API, thân yêu cầu của một mục ≤ 1 MB (giới hạn của máy chủ).
- **Zip**: không dùng. Gói là **thư mục** BagIt (xuất ra thư mục; nhập từ thư mục bằng lệnh hay `webkitdirectory`). Không có `jszip`/`fflate`/`yauzl` và không tự viết tar/zip; muốn chuyển gói giữa máy thì dùng `tar` của hệ điều hành rồi giải ra thư mục. `package.json` và `pnpm-lock.yaml` không đổi.
- Nhật ký (`audit`): `bulk.export.request/done/failed/metadata/file_*`, `bulk.import.begin/item/finish/undo`.

**Chưa làm / chưa kiểm tra được:**

- Tải gói xuất qua gateway (cần grant mới ở `media.controller.ts`); hiện chỉ hiện đường dẫn thư mục và SHA-256 của manifest.
- Ghi `preservation.fixity_check` khi xuất phát hiện tệp sai SHA-256 (bảng ở tệp 32 do nhánh fixity làm): hiện chỉ ghi `audit` và `manifest.json`. Nối lại khi nhánh đó vào `develop`.
- Bản đọc (`bundle:READING`), các phiên bản cũ của tệp, bản ghi chưa công bố: không xuất.
- Cờ đề tài mật của Đợt E chưa có nên chưa thử; khi có, xuất đã dựa vào `decide.ts` nên chỉ cần đảm bảo `downloadableBy` phản ánh cờ đó.
- Chưa nhập thử từ DSpace thật (trang SAF bị chặn robots, bố cục chỉ là hiểu biết chung); `dublin_core.xml` của UniLib chưa có `dcterms.*`.
- Lệnh `bulk-import` chưa chạy thử đầu cuối qua dòng lệnh (tài khoản CSDL thử không thuộc `unilib_app`); hàm `importPackage` mà lệnh dùng đã có bài thử đầy đủ.
- Bài thử trình duyệt `apps/admin/test/tinh-nang/nhap-xuat.mjs` chưa viết (cần chạy cả bộ `thu-chay.sh`); logic đọc gói và so SHA-256 ở trình duyệt đã thử riêng bằng Node, màn hình mới chỉ qua `typecheck` và `next build`, **chưa bấm thử** bằng trình duyệt thật, chưa chạy axe.
- Không đo hiệu năng với gói lớn (nghìn mục, tệp lớn hơn 2 GB); trình duyệt băm cả tệp trong bộ nhớ (tệp tới 200 MB).
