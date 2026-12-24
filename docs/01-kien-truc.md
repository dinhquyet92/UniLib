# 1. Kiến trúc tổng thể

## 1.1. Tóm tắt quyết định

| Câu hỏi | Quyết định | Lý do ngắn gọn |
|---|---|---|
| Microservices? | **Không, ở lõi.** Modular monolith NestJS, tách riêng 3 thành phần có lý do kỹ thuật rõ ràng | Tải dự kiến không cần; một nhóm nhỏ vận hành được |
| Nhiều trường? | **Có.** Chung ứng dụng và **chung một CSDL**, tách bằng `tenant_id` và RLS, nhận ra trường theo tên miền ([tài liệu 9](09-nhieu-truong.md)) | Vận hành và nâng cấp một lần cho mọi trường; mỗi trường tự đặt nhận diện |
| Front-end | **Next.js 16** cho toàn bộ giao diện: cổng bạn đọc và ứng dụng thủ thư | Một công nghệ, một bộ giao diện chung; SSR/ISR tốt cho SEO |
| Cơ sở dữ liệu | **PostgreSQL 18**, một CSDL cho mọi trường, mỗi module một schema | Giao dịch ACID cho mượn trả; ranh giới dữ liệu rõ để tách sau |
| Tìm kiếm | **OpenSearch**, đứng sau một interface | Facet, toàn văn, tìm kiếm lai từ khoá + ngữ nghĩa |
| Định danh | OpenID Connect, mỗi trường một nhà cung cấp; trường đầu tiên dùng **WSO2 Identity Server** ([mục 4.2](04-tich-hop.md#42-đăng-nhập-một-lần-với-wso2)) | Dùng chung với LMS, đăng nhập một lần; không vận hành thêm máy chủ định danh |
| Kết nối LMS | **Giao diện tương thích DSpace** mà LMS đã viết ([tài liệu 8](08-tuong-thich-dspace.md)) | LMS chỉ đổi cấu hình, không viết lại |
| Hàng đợi | **Outbox trong PostgreSQL + BullMQ trên Valkey** | Không mất sự kiện, chưa cần Kafka |
| Lưu tệp | **SeaweedFS**, truy cập qua S3 API ([tài liệu 7](07-luu-tru-seaweedfs.md)) | Apache 2.0, nhẹ, tự vận hành được; ứng dụng chỉ biết S3 nên vẫn đổi được. MinIO bản cộng đồng đã ngừng phát triển |

## 1.2. Giả định quy mô

Nhà trường chưa cung cấp số liệu, nên các số dưới đây là của **một** đại học cỡ lớn; thêm trường thì cộng dồn. **Hãy thay bằng số thật
trước khi mua hạ tầng**; kiến trúc không đổi trong khoảng ±5 lần các số này.

| Chỉ số | Giả định | Suy ra |
|---|---|---|
| Người dùng | 30.000, cao điểm 3.000 đồng thời | 1 thao tác/10 giây → **~300 yêu cầu/giây** |
| Biểu ghi thư mục | 500.000 | Vừa một node PostgreSQL |
| Lượt mượn/trả | 10.000/ngày, dồn trong 8 giờ | Trung bình **0,35 giao dịch/giây**, đỉnh gấp 20 lần là 7 |
| Tài liệu số | 200.000 × 50 MB | 10 TB bản gốc, khoảng 15 TB kèm bản dẫn xuất, trước khi nhân bản |
| Trang toàn văn | 200.000 × 150 trang | 30 triệu trang, quyết định cách thiết kế chỉ mục (mục 1.7) |

Để kiểm chứng, tôi chạy giao dịch mượn + trả + ghi outbox + ghi nhật ký trên lược đồ ở
[`database/schema/`](database/schema): **khoảng 1.500 giao dịch/giây** trên máy 4 vCPU,
16 GB RAM (PostgreSQL 18.7, `fsync` bật, 16 kết nối, 25 giây), với dữ liệu 20 trường và RLS bật. Đây là phép đo ngắn,
không thay cho kiểm thử tải thật, nhưng cao hơn đỉnh giả định hơn 100 lần. Cơ sở dữ liệu không phải lý do để
chọn microservices ở đây.

## 1.3. Vì sao modular monolith

Bài học từ các hệ thống lớn, và cách áp dụng:

| Hệ thống | Điều họ làm | Áp dụng cho UniLib |
|---|---|---|
| **Shopify** | Giữ một khối triển khai duy nhất nhưng chia thành component có ranh giới [1] | Module NestJS có API công khai, CI chặn import xuyên ranh giới |
| **Shopify, nhìn lại Packwerk** | Sau này bỏ kiểm tra "privacy" khỏi công cụ [2] | Chỉ tự động hoá luật đơn giản, dễ hiểu; ranh giới dữ liệu do schema và quyền CSDL giữ |
| **Amazon Prime Video** | Gộp dịch vụ giám sát chất lượng luồng từ nhiều thành phần phân tán về một tiến trình, giảm khoảng 90% chi phí [3] | Không để dữ liệu lớn đi vòng giữa các dịch vụ: xử lý một PDF trọn vẹn trong một worker |
| **FOLIO** (nền tảng thư viện mã nguồn mở, microservices) | Phải thay gateway tự viết Okapi bằng Kong + Keycloak + sidecar [4] | Không tự viết gateway hay máy chủ định danh |
| **Stripe** | Khoá idempotency, phiên bản API, webhook có chữ ký | Chuẩn cho mọi API ghi và webhook ([tài liệu 4](04-tich-hop.md)) |
| **Google** | SLO và error budget quyết định tốc độ phát hành | [Tài liệu 6](06-van-hanh-lo-trinh.md) |

FOLIO hợp lý khi nhiều nhà cung cấp cùng phát triển cho hàng trăm thư viện. Một trường tự xây với 6–8 người mà chọn
cùng mô hình sẽ trả toàn bộ chi phí phân tán nhưng không nhận được lợi ích.

**Quy tắc tách dịch vụ.** Chỉ tách module khỏi lõi khi có ít nhất một điều sau, kèm số liệu:

1. Cần cách ly bảo mật (chạy trên dữ liệu không tin cậy).
2. Đặc tính tài nguyên khác hẳn (CPU/GPU nặng, băng thông lớn).
3. Cần ngôn ngữ hoặc runtime khác.
4. Có nhóm riêng cần chu kỳ phát hành riêng.

Hiện chỉ có ba thành phần thoả điều kiện, và chúng được tách ngay từ đầu.

## 1.4. Sơ đồ hệ thống

```mermaid
flowchart TB
  reader[Bạn đọc, thủ thư,<br/>công cụ tìm kiếm] --> edge[CDN + WAF]
  kiosk[Trạm tự mượn trả, RFID] --> sip[Cầu nối SIP2]

  edge --> web[Cổng công khai<br/>Next.js, kiêm BFF]
  edge --> admin[Ứng dụng thủ thư<br/>Next.js, kiêm BFF]
  edge --> media[Media Gateway<br/>phát nội dung số]

  web --> api[Lõi nghiệp vụ<br/>NestJS modular monolith]
  admin --> api
  sip --> api
  media -- hỏi quyền --> api

  api <--> school[WSO2, LMS,<br/>đào tạo, tài chính]
  api --> state[(PostgreSQL, Valkey,<br/>OpenSearch)]
  state -- hàng đợi --> worker[Worker<br/>cùng mã nguồn với lõi]
  worker -- từng tệp --> ingest[Xử lý tệp cách ly<br/>quét virus, OCR]
  worker --> s3[(SeaweedFS)]
  media -- chỉ đọc --> s3
```

| Thành phần tách riêng | Điều kiện | Ghi chú |
|---|---|---|
| **Xử lý tệp** (Python: OCRmyPDF, ClamAV, FFmpeg) | 1, 2, 3 | Tệp do người ngoài nộp là đầu vào nguy hiểm nhất. Container không có mạng, giới hạn CPU/RAM, dùng một lần cho mỗi tệp. Worker lấy tệp từ kho, đưa vào thư mục tạm và nhận kết quả ra |
| **Media Gateway** (Fastify) | 1, 2 | Luồng tải dài và băng thông lớn, không được làm nghẽn API. Chỉ có quyền đọc bucket phục vụ |
| **Cầu nối SIP2** (Node.js) | 1 | SIP2 là giao thức TCP không mã hoá, chỉ được sống trong mạng nội bộ của thiết bị |

`worker` không phải dịch vụ riêng: cùng mã nguồn và cùng ảnh container với `api`, chỉ khác lệnh khởi động.

## 1.5. Các module trong lõi

```mermaid
flowchart LR
  subgraph core[Nghiệp vụ lõi]
    catalog[catalog<br/>biên mục]
    repository[repository<br/>kho số]
    access[access<br/>quyền đọc]
    circulation[circulation<br/>mượn trả]
    course[course<br/>học liệu]
  end
  subgraph support[Nghiệp vụ hỗ trợ]
    discovery[discovery<br/>tìm kiếm]
    acquisition[acquisition<br/>bổ sung, CSDL mua]
    space[space<br/>phòng, chỗ]
    engagement[engagement<br/>ghi chú, tủ sách]
    assistant[assistant<br/>trợ lý AI]
    analytics[analytics<br/>thống kê]
  end
  subgraph base[Nền tảng]
    iam[iam]
    integration[integration]
    notification[notification]
    platform[platform<br/>outbox, audit]
  end

  access --> repository
  access --> course
  repository --> catalog
  circulation --> catalog
  course --> catalog
  acquisition --> catalog
  assistant --> discovery
  assistant --> access
  engagement --> access
  core -. sự kiện .-> discovery
  core -. sự kiện .-> analytics
  core -. sự kiện .-> notification
  core -. sự kiện .-> integration
  core --> base
  support --> base
```

Luật ranh giới, được CI kiểm tra bằng `dependency-cruiser`:

- Module khác chỉ được import từ `modules/<tên>/public.ts` hoặc `modules/<tên>/public/<chủ đề>.ts`. Không import repository, entity hay service nội bộ.
- Đồ thị phụ thuộc không có vòng. Cần gọi ngược thì phát sự kiện.
- Mỗi module chỉ ghi vào schema của mình. Đọc dữ liệu module khác qua API công khai của nó, không `JOIN` xuyên schema.
  Ngoại lệ duy nhất là module `analytics`, đọc từ bản sao chỉ đọc.
- Phần cần kết quả ngay và nhất quán (kiểm tra quyền, mượn sách) gọi hàm trực tiếp. Phần còn lại (chỉ mục, thông báo,
  thống kê, webhook) đi qua sự kiện.

### Cấu trúc mã nguồn

Đích đến như dưới đây. Phần đã có liệt kê ở [README](../README.md#chạy-thử); phần truy cập CSDL dùng thẳng `pg`, vì ORM còn chờ quy ước của Quản lý đào tạo.

```text
apps/
  web/            Next.js: cổng công khai, trang cá nhân, trình đọc
  admin/          Next.js: thủ thư, quản trị
  api/            NestJS: main.ts (HTTP) và worker.ts (việc nền, tự tìm phương thức có @BackgroundJob)
    src/modules/<tên>/
      manifest.ts       tự đăng ký module và vai trò (docs/quy-trinh-song-song.md)
      public.ts         API công khai của module
      domain/           quy tắc nghiệp vụ thuần, không phụ thuộc NestJS
      application/      use case, giao dịch
      infrastructure/   ORM, S3, OpenSearch
      http/             controller, DTO
  media-gateway/
  sip-bridge/
  file-processor/ Python, đóng container riêng
packages/
  contracts/      kiểu sự kiện, OpenAPI client sinh tự động
  ui/             design system dùng chung cho web và admin
  config/         tsconfig, eslint
```

## 1.6. Công nghệ

Phiên bản được tra trên npm registry ngày 22/12/2026.

| Lớp | Lựa chọn | Ghi chú |
|---|---|---|
| Backend | NestJS **12.7**, Node.js bản LTS, adapter Fastify | NestJS 12 yêu cầu Node ≥ 20.19 và đã chuyển gói lõi sang ESM; nếu phần mềm Quản lý đào tạo còn ở v11, thống nhất kế hoạch nâng cấp chung |
| Front-end | Next.js **16.5**, TypeScript, Tailwind CSS 4 | Dòng 16 đang ở giai đoạn Active LTS |
| ORM | ORM mà Quản lý đào tạo đang dùng. Nếu chưa có quy ước: **TypeORM 1.x** | Tích hợp NestJS chính thức, hỗ trợ khoá dòng và nhiều schema. Prisma 8 hiện còn là bản RC |
| CSDL | PostgreSQL **18** | Có sẵn `uuidv7()`. PostgreSQL 19 vừa phát hành cuối 2026; nâng cấp sau vài bản vá |
| Monorepo | pnpm + Turborepo | Đủ dùng, ít cấu hình |
| Trình đọc | PDF.js; Readium cho EPUB | Không dùng `epub.js`: bản npm gần nhất từ 2022 |
| IIIF (ảnh, bản thảo, sách cổ) | Mirador 4 | Chuẩn chung của thư viện lớn trên thế giới |

### Hai ứng dụng Next.js

Toàn bộ giao diện dùng **Next.js**, không có ứng dụng React/Vite riêng. Chia thành hai ứng dụng trong cùng monorepo, dùng chung `packages/ui`:

| | `web`: cổng bạn đọc | `admin`: thủ thư, quản trị |
|---|---|---|
| Tên miền (mỗi trường một bộ) | `lib.truong.edu.vn` | `admin.lib.truong.edu.vn`, chỉ mở trong mạng trường hoặc VPN |
| Cách dựng trang | SSR + ISR cho SEO | Khung trang từ máy chủ, màn hình nghiệp vụ là Client Component |
| Lập chỉ mục | Có | `noindex`, bắt buộc đăng nhập |
| Mất mạng | Trang đã xem | Service worker + IndexedDB giữ hàng đợi mượn trả tại quầy |
| Phát hành | Thường xuyên | Ngoài giờ mở quầy |

Tách làm hai vì lý do an toàn: mã và quyền của phần quản trị không nằm trong gói gửi cho bạn đọc, và lỗi ở cổng công khai không làm dừng quầy mượn trả. Mỗi ứng dụng tự làm BFF
cho mình theo cùng một thư viện đăng nhập dùng chung.

Nghiệp vụ luôn nằm ở NestJS. Next.js chỉ lo giao diện, phiên đăng nhập và gọi API; không truy cập thẳng PostgreSQL, SeaweedFS, và không đặt luật mượn trả trong Server Action.

### Thiết kế SEO

Mục tiêu là luận văn và tài liệu nội sinh của trường xuất hiện trên Google và Google Scholar.

- **URL ổn định**: `/vi/tai-lieu/{id}/{slug}`. Đổi nhan đề thì slug đổi, id giữ nguyên, slug cũ trả 301. Mọi tài liệu công bố có handle; tài liệu nội sinh có thêm DOI.
- **Trang chi tiết** dựng sẵn bằng ISR và làm mới theo sự kiện `instance.updated`, không theo chu kỳ cố định.
- **Google Scholar**: thẻ `citation_title`, `citation_author`, `citation_publication_date`, `citation_pdf_url`. Tóm tắt hiển thị công khai
  kể cả khi toàn văn bị giới hạn.
- **Schema.org** JSON-LD: `Book`, `Thesis`, `ScholarlyArticle`, `Dataset`. Dùng `hreflang` cho bản vi/en.
- **Sitemap** chia tệp, tối đa 50.000 URL mỗi tệp, chỉ gồm bản ghi `visibility = 'public'`.
- **Trang kết quả lọc** đặt `noindex, follow`: tổ hợp facet sinh ra hàng triệu URL trùng nội dung.
- **Ngân sách hiệu năng** kiểm tra trong CI: LCP < 2,5 s, INP < 200 ms, CLS < 0,1.

## 1.7. Tìm kiếm

Một ô tìm kiếm duy nhất cho sách in, luận văn, tài liệu số và nguồn mua ngoài.

**Tiếng Việt.** Mỗi trường văn bản được chỉ mục theo ba cách và cộng điểm:

1. Có dấu, giữ nguyên: khớp chính xác được điểm cao nhất.
2. Bỏ dấu (`asciifolding`, xử lý cả "đ"): "giai tich" tìm ra "Giải tích".
3. Cụm 2 âm tiết (shingle): "cơ sở dữ liệu" không bị khớp rời từng tiếng.

Tách từ bằng plugin chỉ thêm nếu bộ đánh giá bên dưới chứng minh có cải thiện, vì plugin làm chậm việc nâng cấp OpenSearch.

**Ba tầng chỉ mục**, vì nhúng vector toàn bộ 30 triệu trang là lãng phí: riêng vector 1.024 chiều kiểu float32 đã chiếm khoảng 120 GB.

| Chỉ mục | Nội dung | Vector |
|---|---|---|
| `instances` | 500.000 biểu ghi | Có: nhan đề + tóm tắt, chỉ khoảng 2 GB |
| `pages` | Toàn văn theo trang | Không, chỉ BM25 |
| `course_chunks` | Học liệu thuộc học phần đang mở, giấy phép cho phép AI | Có, đoạn ngắn; phục vụ trợ lý AI |

Kết quả từ khoá và ngữ nghĩa được trộn bằng Reciprocal Rank Fusion.

**Đo chất lượng.** Trước khi chỉnh thuật toán, thủ thư gán nhãn khoảng 200 truy vấn thật. Mọi thay đổi xếp hạng
phải giữ hoặc tăng nDCG@10 trên bộ này. OpenSearch là dữ liệu dẫn xuất, dựng lại được hoàn toàn từ PostgreSQL và kho tệp;
việc đổi mapping làm bằng chỉ mục mới và chuyển alias, không gián đoạn.

**Đã có trong mã** (`apps/api/src/modules/discovery/`), cho chỉ mục `instances`, chưa có vector:

- **Chỉ mục chỉ trả về mã tài liệu.** Mọi chữ hiện ra được đọc lại từ PostgreSQL, qua RLS và chỉ lấy tài liệu đang công bố. Chỉ mục còn cũ hay bị trỏ nhầm sang trường khác thì nội dung cũng không lộ. Tài liệu vừa gỡ biến mất ngay; riêng tổng số kết quả có thể lệch cho tới khi chỉ mục cập nhật.
- **Đồng bộ bằng trigger.** Mọi thay đổi ảnh hưởng tới tìm kiếm ghi một dòng vào `discovery.index_queue` ngay trong giao dịch đó, nên không đường ghi nào quên được. `node dist/worker.js` lấy dần từng trường. Dựng lại cả chỉ mục: `node dist/worker.js --reindex <mã trường>`; bạn đọc vẫn tìm được trong lúc dựng.
- **Số bản trên kệ** luôn lấy từ PostgreSQL, không nằm trong chỉ mục.
- **"Đọc được ngay"** gồm tài liệu mở và tài liệu chỉ cần đăng nhập, đã trừ embargo và giấy phép hết hạn tính theo ngày Việt Nam.
- **OpenSearch hỏng:** chuyển sang tìm nhan đề, tác giả, ISBN trên PostgreSQL và nói rõ trên trang. Chế độ này chậm (1–2 giây với 500.000 biểu ghi) nên chỉ nhận 4 câu cùng lúc, còn lại trả 503 để không kéo sập CSDL chung.

**Đo thử** trên 500.000 biểu ghi sinh ngẫu nhiên, mọi thành phần chung một máy 4 vCPU, qua API: 4 người tìm liên tục p95 133 ms, 16 người p95 390 ms. Dựng lại toàn bộ chỉ mục mất 81 giây. Dữ liệu sinh ra có vốn từ hẹp nên con số này chỉ để tham khảo, phải đo lại với danh mục thật.

**Toàn văn theo trang** (chỉ mục `pages`, chưa có vector) đã có: [tài liệu 16](16-ocr-toan-van.md).

**Chưa có:** tìm theo nghĩa, gợi ý khi gõ, lọc theo khoa, sắp theo lượt mượn, nhật ký tìm kiếm, sitemap. Bộ 200 truy vấn cần thủ thư gán nhãn; hiện chỉ có 14 câu mẫu trong [bài thử](../apps/api/test/search.test.ts).

**Nguồn mua ngoài** (ScienceDirect, IEEE...): giai đoạn đầu liên kết sâu bằng OpenURL và danh mục KBART. Tìm kiếm hợp nhất
bài báo cần chỉ mục trung tâm của nhà cung cấp (EBSCO, Ex Libris) hoặc nguồn mở như OpenAlex, Crossref; không tự cào dữ liệu.

## 1.8. Ba luồng quan trọng

### Đọc một tài liệu số

```mermaid
sequenceDiagram
  actor U as Bạn đọc
  participant W as Next.js (BFF)
  participant A as Lõi / access
  participant M as Media Gateway
  participant S as SeaweedFS
  U->>W: Mở tài liệu
  W->>A: Xin phiên đọc
  A->>A: Giấy phép, nhóm, học phần, embargo, số bản
  alt Không đủ quyền
    A-->>W: Từ chối kèm lý do và cách tiếp cận
  else Được phép
    A-->>W: Vé đọc 5 phút, gắn người + tài liệu + phiên
    W-->>U: Trình đọc
    loop Từng dải trang
      U->>M: Yêu cầu trang kèm vé
      M->>M: Kiểm vé, giới hạn tốc độ
      M->>S: Đọc tệp
      M-->>U: Nội dung + watermark theo người đọc
    end
  end
```

Trình duyệt không bao giờ nhận địa chỉ của SeaweedFS. Lời từ chối phải hữu ích: "Đang có 5/5 người đọc, bạn đứng thứ 2 trong hàng đợi",
không phải "403".

### Phát sự kiện không mất mát

```mermaid
sequenceDiagram
  participant C as circulation
  participant P as PostgreSQL
  participant R as Worker relay
  participant Q as BullMQ
  participant H as Bên nhận
  C->>P: Một giao dịch: ghi loan + ghi outbox
  R->>P: Lấy lô chưa phát (FOR UPDATE SKIP LOCKED)
  R->>Q: Đẩy sự kiện
  R->>P: Đánh dấu published_at
  Q->>H: Giao ít nhất một lần
  H->>P: Ghi inbox cùng giao dịch xử lý, trùng thì bỏ qua
```

Nếu Valkey mất toàn bộ dữ liệu, phát lại từ outbox. Khi có nhiều hệ thống ngoài cần đọc luồng sự kiện khối lượng lớn,
thay BullMQ bằng Kafka hoặc NATS ở đúng một chỗ là relay.

### Nộp khoá luận, luận văn

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> submitted: Đồng ý thoả thuận bản quyền
  submitted --> advisor_review: Tệp sạch virus, đọc được
  advisor_review --> library_review: GVHD duyệt
  advisor_review --> changes_requested
  library_review --> changes_requested
  changes_requested --> submitted: Nộp lại
  library_review --> approved: Đủ siêu dữ liệu
  library_review --> rejected
  approved --> published: Hết embargo hoặc công bố ngay
  published --> [*]
  rejected --> [*]
```

## 1.9. Phạm vi: xây mới hoàn toàn

Nhà trường **chưa có phần mềm thư viện nào**. UniLib là hệ thống thư viện duy nhất, phụ trách cả tài liệu số lẫn sách in. "Hệ sinh thái hiện có" là các phần mềm quản lý như
Quản lý đào tạo; UniLib theo cùng nền tảng (NestJS, PostgreSQL) và kết nối qua API.

| Hệ quả | Ảnh hưởng |
|---|---|
| Không phải chạy song song hay đồng bộ với hệ thống cũ | Bớt một lớp phức tạp; mô hình dữ liệu tự do thiết kế |
| Không có dữ liệu biên mục sẵn sàng để chuyển | Tạo dữ liệu ban đầu là một hạng mục thật, bắt đầu từ giai đoạn 0 ([mục 3.5](03-du-lieu.md#35-tạo-dữ-liệu-ban-đầu)) |
| Thủ thư chưa quen phần mềm | Giao diện biên mục đơn giản trước, MARC là chế độ nâng cao; đào tạo nằm trong lộ trình |
| Quy trình có thể chưa được viết ra | Chốt quy chế mượn trả bằng văn bản trước khi cấu hình luật |

Các sản phẩm có sẵn (Koha, DSpace, FOLIO, Alma) là nguồn tham khảo nghiệp vụ. Không dùng làm nền vì khác công nghệ với Quản lý đào tạo và khó tích hợp sâu như yêu cầu. Đổi lại, nhóm phải tự gánh
nghiệp vụ mượn trả và biên mục, nên phần này được xếp sau thư viện số để có thời gian làm kỹ.

## Nguồn

1. [InfoQ: Shopify's modular monolith](https://www.infoq.com/news/2019/07/shopify-modular-monolith), [Shopify Engineering](https://shopify.engineering/shopify-monolith)
2. [Shopify: A Packwerk Retrospective](https://shopify.engineering/a-packwerk-retrospective)
3. Bài viết của Prime Video Tech, 2023. Tôi chỉ đối chiếu được qua các bài thuật lại, chưa mở được bản gốc. Con số 90% là của một dịch vụ giám sát, không phải toàn bộ Prime Video.
4. [FOLIO: Overview of Okapi vs Eureka](https://folio-org.atlassian.net/wiki/spaces/FOLIJET/pages/757792931/Overview+of+Okapi+vs+Eureka)
5. SeaweedFS: [kho mã nguồn](https://github.com/seaweedfs/seaweedfs). MinIO: [kho mã nguồn](https://github.com/minio/minio), [InfoQ về các lựa chọn thay thế](https://www.infoq.com/news/2025/12/minio-s3-api-alternatives)
6. [Chính sách hỗ trợ Next.js](https://nextjs.org/support-policy), [PostgreSQL 19](https://postgresql.org/about/news/postgresql-19-released-3449), [Hướng dẫn chuyển đổi NestJS](https://docs.nestjs.com/migration-guide)

Các dòng về Stripe và Google dựa trên thực hành công khai phổ biến của họ, không trích từ một nguồn cụ thể.
