# Repository chuẩn: duyệt kho, SEO học thuật, giấy phép, OAI giàu, yêu cầu bản sao

Đặc tả **Đợt A** trong [rà soát 28/12/2026](../ke-hoach/chia-thread.md) (báo cáo rà soát: `/tmp/ra-soat.md`, không nằm trong kho). Mục tiêu: lớp "repository" của UniLib đạt mức một kho DSpace thông thường cho người đọc, máy tìm kiếm học thuật và bên thu thập, **không làm LMS hỏng**. Viết ngày 28/12/2026; **chưa có mã**. Chỗ ghi **Giả định** là mặc định do nhóm phát triển chọn, đổi được mà không sửa thiết kế. Không thiết kế hình ảnh: phần giao diện chỉ mô tả nội dung, trạng thái, hành vi; thread thiết kế lo phần nhìn ([phong cách A](../09-nhieu-truong.md)).

## 1. Phạm vi và điều không hứa

Làm: (1) Duyệt kho theo tác giả, nhan đề, ngày, chủ đề, bộ sưu tập (cây), phân trang bằng cursor; (2) facets tác giả, chủ đề, bộ sưu tập ở Tìm kiếm; (3) `sitemap.xml` nhiều tệp, `robots.txt`, RSS 2.0 và Atom, Highwire đủ; (4) khối Giấy phép, `dc:rights`, trạng thái embargo ở trang tài liệu và OAI; (5) OAI-PMH `oai_openaire` kèm COAR Access Rights và Resource Types, kiểm XSD; (6) Yêu cầu bản sao (request-a-copy); (7) `GET /server/api/core/collections` tối thiểu (mục 3.8).

Không hứa:

- **Không đổi** bốn địa chỉ DSpace LMS gọi, không đổi nội dung `oai_dc` đã có (chỉ **thêm** một phần tử `dc:rights` ở cuối, mục 6). `core/communities` **không làm** (mục 3.8).
- Không cấp DOI, không tra ORCID/ROR, không SWORD, IIIF, SAF, sửa hàng loạt (Đợt B, F). Không đếm lượt tải (Đợt B): sitemap và feed không kèm số liệu.
- Không đổi quyền đọc: mọi quyết định vẫn ở `access/decide.ts`. Duyệt kho và SEO chỉ thấy **siêu dữ liệu** của tài liệu `visibility = 'public'`, giống tìm kiếm hiện nay.
- Không bảo đảm Google Scholar lập chỉ mục; chỉ bảo đảm trang đạt điều kiện đã công bố (mục 2). Không thử được với Scholar, OpenAIRE, CORE thật trong môi trường phát triển.
- Facets tác giả không gộp tên viết khác nhau (không có authority thật, Đợt F): "Nguyễn Văn A" và "Nguyen Van A" là hai mục nếu `name_key` khác.

## 2. Nguồn ngoài

Đọc ngày 27–28/12/2026 bằng WebFetch; "chưa xác minh" là không đọc được trang hoặc trang không nêu.

| Nguồn | Lấy gì | Trạng thái |
|---|---|---|
| [OAI-PMH 2.0](https://www.openarchives.org/OAI/openarchivesprotocol.html) | `metadataFormat` bắt buộc đủ `metadataPrefix`, `schema`, `metadataNamespace`; `deletedRecord=persistent` thì bản xoá có `status="deleted"`, không có `metadata`; token rỗng ở trang cuối; `about` tuỳ chọn | Đã đọc (phần cuối trang ~20.000 ký tự chưa đọc) |
| [OpenAIRE Guidelines for Literature Repositories 4.1](https://openaire-guidelines-for-literature-repository-managers.readthedocs.io/en/4.1/) | Tiền tố khuyến nghị `oai_openaire`; bắt buộc: Title, Creator, Publication Date, Resource Type, Resource Identifier, Access Rights; `oaire:licenseCondition` khuyến nghị (`uri`, `startDate`); namespace `http://namespace.openaire.eu/schema/oaire/`, schema `https://www.openaire.eu/schema/repo-lit/4.0/openaire.xsd` (từ bản 4.0.0) | Đã đọc. **Chưa xác minh:** URL XSD của 4.1, danh sách `<set>` bắt buộc, đường dẫn cuối của XSD (phải tải về vendoring khi làm) |
| [OpenAIRE: Access Rights](https://openaire-guidelines-for-literature-repository-managers.readthedocs.io/en/4.1/field_accessrights.html) | `<datacite:rights rightsURI="http://purl.org/coar/access_right/c_abf2">open access</datacite:rights>` | Đã đọc |
| [OpenAIRE: Embargo](https://openaire-guidelines-for-literature-repository-managers.readthedocs.io/en/4.1/field_embargoenddate.html) | Embargo: hai `datacite:date`, `dateType="Accepted"` (bắt đầu) và `dateType="Available"` (kết thúc), dạng `YYYY-MM-DD`, khi Access Rights là embargoed | Đã đọc |
| [OpenAIRE: Resource Type](https://openaire-guidelines-for-literature-repository-managers.readthedocs.io/en/4.1/field_publicationtype.html) | `oaire:resourceType` có `resourceTypeGeneral` (`literature`, `dataset`, `software`, `other research product`) và `uri` COAR | Đã đọc. Trang không nói cặp `resourceTypeGeneral` cho từng URI: **chưa xác minh**, mặc định `literature` trừ `dataset` |
| [COAR Access Rights](http://vocabularies.coar-repositories.org/access_rights/) | Trang chính trả 302 lặp, không đọc được; URI lấy qua trang OpenAIRE ở trên: `c_abf2` open, `c_f1cf` embargoed, `c_16ec` restricted, `c_14cb` metadata only | Đọc gián tiếp |
| [COAR Resource Types](http://vocabularies.coar-repositories.org/resource_types/) | Như trên; URI qua OpenAIRE: master thesis `c_bdcc`, doctoral thesis `c_db06`, bachelor thesis `c_7a1f`, book `c_2f33`, journal article `c_6501`, dataset `c_ddb1`, learning object `c_e059`, other `c_1843`, text `c_18cf` | Đọc gián tiếp. Kết quả tìm kiếm cho thấy OpenAIRE còn dùng mã COAR 3.x dạng `ACF7-8YT9`: **chưa xác minh** bản nào OpenAIRE hiện chấp nhận |
| [Google Scholar: inclusion](https://scholar.google.com/intl/en/scholar/inclusion.html) | Tối thiểu `citation_title`, tác giả đầu (đủ tên), năm; thiếu một thì như không có thẻ. `citation_pdf_url` phải là URL tuyệt đối **cùng thư mục con** với trang tóm tắt. Toàn văn hoặc tóm tắt đầy đủ phải đọc tự do, không đăng nhập. `robots.txt` không chặn Googlebot, có trang duyệt theo ngày liên kết HTML tới bài trong ≤10 bước; 5xx cho lỗi tạm, 301 cho bài đã chuyển | Đã đọc. Trang **không** nhắc `citation_doi`, `citation_keywords`, `citation_abstract_html_url`, thẻ luận văn tên chính xác, sitemap: các thẻ đó là **chưa xác minh** (theo quy ước Highwire/Zotero chung) |
| [sitemaps.org](https://www.sitemaps.org/protocol.html) | Mỗi tệp ≤50.000 URL và ≤50 MB chưa nén; index ≤50.000 tệp; chỉ cùng một host và giao thức; dòng `Sitemap:` trong `robots.txt` | Đã đọc |
| [RSS 2.0](https://www.rssboard.org/rss-specification), [Atom RFC 4287](https://datatracker.ietf.org/doc/html/rfc4287) | RSS: `channel` bắt buộc `title`, `link`, `description`. Atom: chưa đọc nội dung | RSS đã đọc; Atom **chưa xác minh** (dùng hiểu biết chung: `id`, `title`, `updated` bắt buộc) |
| [DSpace 8: Request a Copy](https://wiki.lyrasis.org/display/DSDOC8x/Request+a+Copy) | Trang bị chặn robots, **không đọc được**. Cách làm DSpace (người đọc nhập tên, email, thông điệp; người duyệt gửi tệp hoặc từ chối) lấy từ hiểu biết chung | Chưa xác minh |

## 3. Thiết kế

Nhánh việc thêm **hai module mới** (`modules/repo-public`, `modules/copy-request`, mỗi module có `manifest.ts`), không sửa `public.ts` của module khác; việc cần module khác thì thêm `public/<chủ đề>.ts` ([quy trình, mục 2](../quy-trinh-song-song.md#2-thêm-một-phần-thì-đặt-tệp-ở-đâu)). Mọi endpoint mới khai `@Access`, trường suy ra từ tên miền.

```mermaid
flowchart LR
  subgraph Web[apps/web, tên miền cổng bạn đọc]
    B[Duyệt kho, Bộ sưu tập] --- S[sitemap, robots, feed]
    D[Trang tài liệu: Giấy phép, Yêu cầu bản sao]
  end
  subgraph API[apps/api]
    RP[modules/repo-public: browse, seo, rights] --> PR[(catalog.public-records)]
    RP --> AC[access/public/rights.ts: gọi decide]
    CR[modules/copy-request] --> AC
    INT[modules/integration: oai_dc, oai_openaire, dspace] --> AC
  end
  Web --> RP
  Web --> CR
  GW[media-gateway: copy/download] --> CR
  LMS[LMS] -->|bốn địa chỉ + oai_dc, không đổi| INT
  H[OpenAIRE, CORE, Scholar] --> INT
  H --> S
```

### 3.1. Trạng thái truy cập và giấy phép (nền của mục 4, 5, 6)

Hàm mới `AccessStatus.of(instanceIds)` ở `modules/access/public/rights.ts`, **chỉ gọi** `decide(ANONYMOUS, 'download', …)` qua `loadObjects` như `PublicFiles.load` (`access/public-files.ts:181-205`), không viết lại luật. Với mỗi tài liệu trả `{ status, embargoUntil, licence, files }`:

| Kết quả `decide` cho khách | `status` | COAR |
|---|---|---|
| `ok` | `open` | `c_abf2` |
| `embargo` | `embargoed`, kèm `embargoUntil` | `c_f1cf` |
| `sign_in`, `not_member`, `affiliation`, `course`, `offsite`, `no_copies`, `no_download`, `licence_expired`, `licence_not_started` | `restricted` | `c_16ec` |
| `closed`, không có tệp, chưa có chính sách | `metadata_only` | `c_14cb` |

Tài liệu nhiều tệp: lấy trạng thái **mở nhất** làm trạng thái tài liệu (dùng cho OAI, Highwire), và liệt kê từng tệp ở khối Giấy phép. `embargoUntil` lấy từ `access.policy.embargo_until` (`access-facts.ts:35`), không tính lại.

Giấy phép: bảng `access.licence_rights` (mục 5) gắn `rights_uri` (URL giấy phép, ví dụ Creative Commons hoặc RightsStatements.org), `statement` song ngữ (câu bản quyền tự do), `holder`. Không có dòng thì khối Giấy phép chỉ hiện `licence.name` và `basis`, **không** phát `dc:rights` URI. Nhập ở form quyền của thủ thư kho số (mục 4.7).

### 3.2. Duyệt kho: API `/v1/browse`, `/v1/collections` (công khai, `@Access('public')`)

Mọi danh sách dùng **keyset cursor** `[khoá sắp xếp, id]` mã hoá base64url, kiểm kỹ như `readToken` (`integration/oai.ts:228-238`), không `OFFSET` (khác `newest()` ở `catalog/public-records.ts:94`) và không đi qua OpenSearch (tìm kiếm cắt ở trang 50 × 20, `discovery/query.ts:35`, `search.controller.ts:272`; duyệt phải đi hết kho). Chỉ tài liệu `visibility = 'public'`.

| Địa chỉ | Trả |
|---|---|
| `GET /v1/browse/authors?from=<chữ đầu>&cursor=&limit=` | Mục tác giả: `{key, label, count}`, xếp theo `name_key` rồi id. `key` = `authority_id` hoặc `name_key` |
| `GET /v1/browse/subjects?…` | Mục chủ đề: `{authorityId, label, count}` |
| `GET /v1/browse/authors/{key}/items`, `…/subjects/{id}/items` | Thẻ tài liệu (`InstanceCard` của `catalog-reader.ts`), mới nhất trước |
| `GET /v1/browse/titles?from=&cursor=` | Thẻ tài liệu theo `title_key` (đã có chỉ mục `(tenant_id, title_key)`, `20-catalog.sql:49`) |
| `GET /v1/browse/years` và `GET /v1/browse/dates?year=&cursor=` | Danh sách năm kèm số lượng; tài liệu theo `published_year`, mới trước; mục "không rõ năm" cuối cùng |
| `GET /v1/collections` | Cây bộ sưu tập `{id, parentId, code, name, count, countTotal}`; `countTotal` gồm bộ con. Hiện chỉ có đường quản trị (`catalog/collections.ts:217-222`, vai trò `cataloger`), **chưa có đường công khai** |
| `GET /v1/collections/{id}?cursor=` | Đường dẫn tổ tiên, bộ con, thẻ tài liệu **gồm bộ con** (đệ quy CTE trên `parent_id`; khác `scope` của REST DSpace là không gồm bộ con, `docs/08` mục 8.3) |

`limit` mặc định 50, tối đa 100. Trả `Cache-Control: public, max-age=60` và `ETag`. Số đếm tính khi gọi (CSDL 100.000 tài liệu đo ở `docs/08` mục 8.7 chưa gồm các truy vấn này: **phải đo** trong PR 2). Nếu chậm: bảng tổng hợp làm tươi bằng việc nền `@BackgroundJob` (Giả định: chưa cần).

### 3.3. Facets và lọc ở Tìm kiếm

Thêm tham số `author`, `subject`, `collection` (lặp lại được, tối đa 10, như `unit` ở `search.controller.ts:255`). Chỉ mục thêm ba trường keyword vào `INDEX_BODY` (`discovery/instance-index.ts:326-354`, tăng `INDEX_SCHEMA` 3 → 4 để worker tự dựng lại): `authorKeys`, `subjectKeys`, `collectionPath` (gồm cả tổ tiên; trường `collections` hiện có **giữ nguyên** vì `scope` của LMS dựa vào nó, `query.ts:99`). `buildQuery` thêm bộ lọc và ba `aggs` cùng kiểu `facet()` (`query.ts:103-106`: đếm theo các bộ lọc KHÁC). `terms` cỡ 20 mỗi facet; nhãn đọc lại từ PostgreSQL như `unitLabels` (`search.service.ts:146-159`): chỉ mục chỉ trả khoá. Facet không có số đếm thì bỏ. Khi OpenSearch hỏng (`facets: null`, chế độ `simple`) thì ô facet ẩn và hiện thông báo, giống bộ lọc hiện nay.

### 3.4. SEO: sitemap, robots, feed

Phục vụ ở **tên miền cổng bạn đọc** (sitemaps.org bắt buộc cùng host), bằng Route Handler của Next.js; dữ liệu do `GET /v1/seo/*` (công khai, JSON) trả, web dựng XML để dùng `documentPath()` (`web/src/lib/labels.ts`) cho URL chính tắc có slug.

- `/sitemap.xml` là **index**; `/sitemaps/{n}.xml` mỗi tệp **10.000 URL** (Giả định; chuẩn cho tới 50.000), sắp theo `id` (UUIDv7 nên ổn định: tài liệu mới vào tệp cuối). Tệp 0 thêm các trang tĩnh: trang chủ, `/vi/duyet-kho/*`, mỗi bộ sưu tập. `<lastmod>` = `updated_at`. Chỉ tài liệu `public`, mọi loại; tài liệu đã gỡ **không** có mặt (Scholar: 404/410, không đưa về trang chủ, `docs/08` mục 8.6 giữ tombstone riêng cho OAI).
- `/robots.txt` theo trường: `Allow: /`; `Disallow` cho `/api/`, `/tai-khoan/`, `/vi/doc/` (trình đọc), `/vi/tim-kiem` (đã `noindex`, `tim-kiem/page.tsx:25`), `/bitstreams/`; dòng `Sitemap: https://<host>/sitemap.xml` tuyệt đối. Không chặn Googlebot khỏi trang duyệt hay trang tài liệu.
- Feed: `GET /feeds/moi-nhat.xml|.atom` và `/feeds/bo-suu-tap/{id}.xml|.atom`: 50 mục mới công bố nhất (`first_public_at`), mỗi mục có nhan đề, liên kết trang tài liệu, tác giả, tóm tắt ≤500 ký tự, ngày. **Không** có liên kết tệp. `ETag`, `If-None-Match`, `Cache-Control: public, max-age=300`. Trang duyệt có `<link rel="alternate">` tới feed.
- Trang tài liệu (`vi/tai-lieu/[id]/[[...slug]]/page.tsx:28-45`) đã có `citation_title`, `citation_author`, `citation_publication_date`, `citation_publisher`, `citation_language`. Thêm: `citation_abstract_html_url` (URL chính tắc), `citation_doi` (khi có định danh `doi`), `citation_keywords` (chủ đề), `citation_isbn`/`citation_issn`, `citation_dissertation_institution` (luận văn, tên trường), `citation_pdf_url` **chỉ khi** `status = 'open'` (3.1). Tài liệu `embargoed`, `restricted`, `metadata_only`, hoặc có nghĩa vụ `no_download` (trang ảnh mã hoá của `bao-ve-noi-dung`, không phát PDF) thì **không** có `citation_pdf_url`; trang vẫn có tóm tắt để Scholar nhận bản ghi. Không bao giờ phát địa chỉ hay khoá SeaweedFS; `citation_pdf_url` là địa chỉ bitstream ở tên miền kho (`/server/api/core/bitstreams/{objectId}/content`), phát bởi gateway.
- Hai điểm vướng, xem rủi ro: (a) Scholar đòi `citation_pdf_url` cùng thư mục con với trang tóm tắt; tên miền kho khác tên miền cổng (R1). (b) Gateway đặt `x-robots-tag: noindex` cho **mọi** phản hồi (`media-gateway/src/app.ts:70`), kể cả tệp mở (route ở dòng 218): phải miễn cho route tệp mở (R2).

### 3.5. Giấy phép, bản quyền, embargo ở trang tài liệu và OAI

- API: `GET /v1/instances/{id}/rights` (công khai, mã 404 khi không `public`) → `{ status, embargoUntil, files: [{label, status, embargoUntil, licence: {name, basis, rightsUri, statement, holder, allowDownload, allowPrint}}], requestable }`. Thuộc `repo-public`, không sửa `InstanceController` (`catalog/catalog.module.ts:22`).
- OAI `oai_dc`: **thêm** `dc:rights` ở **cuối** bản ghi: một dòng cho `rights_uri` (nếu có), một cho `statement`, một cho `info:eu-repo/semantics/{openAccess|embargoedAccess|restrictedAccess|closedAccess}` (đúng mục đề xuất ở `docs/10` mục 10.7). Mục 6 lý giải vì sao an toàn cho LMS.
- OAI `oai_openaire`: mục 3.6.
- Embargo hết hạn tự đổi trạng thái vì tính bằng `access.today()` lúc đọc (như `decide`), nhưng `instance.updated_at` **không** đổi lúc đó nên bên thu thập không thấy: việc nền `@BackgroundJob` mỗi giờ chạm `updated_at` cho tài liệu có `embargo_until` vừa qua (đã có trigger `touch` ở `75-discovery.sql` cho `access.policy`; việc nền chỉ cần UPDATE `access.policy` hoặc gọi `discovery.enqueue`, chọn lúc làm; ghi ở bài thử).

### 3.6. OAI-PMH `oai_openaire`

Thêm vào `integration` (tệp mới `oai-openaire.ts`, `coar.ts`; sửa `oai.controller.ts` ở `format()` (dòng 127-129) và `ListMetadataFormats` (dòng 64-69), cùng `oai.ts` cho namespace). `ListMetadataFormats` trả `oai_dc` **trước**, `oai_openaire` sau (`schema` và `metadataNamespace` đủ). Metadata gồm: `datacite:titles`, `datacite:creators`, `datacite:identifier` (handle, `identifierType="Handle"`; DOI nếu có thêm `alternateIdentifier`), `datacite:dates` (`Issued`; khi embargo thêm `Accepted` = ngày bắt đầu, `Available` = `embargoUntil`), `datacite:rights` với `rightsURI` COAR, `oaire:resourceType` (bảng cố định `InstanceKind` → COAR, tệp `coar.ts`: `thesis` mặc định `c_bdcc` master thesis, cấp bậc chưa có dữ liệu nên khoá luận cử nhân/tiến sĩ **chưa phân biệt**; `book/textbook` → `c_2f33`; `article` → `c_6501`; `dataset` → `c_ddb1`; `learning_object` → `c_e059`; còn lại `c_1843`), `oaire:licenseCondition` (`uri` = `rights_uri`), `dc:language`, `dc:description`, `dc:subject`, `dc:publisher`, `oaire:file` **chỉ** khi `status = 'open'` (`accessRightsURI`, `mimeType`, URL bitstream). Không bao giờ có URL tệp hạn chế (`docs/10` mục 10.7, hàng cuối). Tài liệu đã gỡ: `status="deleted"` như hiện nay (dùng chung `header()`, dòng 131-134). `GetRecord`, `ListRecords`, `ListIdentifiers` nhận cả hai tiền tố; `resumptionToken` **không đổi định dạng**, nhưng phải thêm tiền tố vào token (`Listing` và `tokenOf`/`readToken`, `oai.ts:188-238`) để trang sau cùng định dạng; token cũ không có trường này vẫn đọc được và mặc định `oai_dc` (bài thử).

### 3.7. Yêu cầu bản sao (request-a-copy)

**Khi nào có nút:** tài liệu `public`, có tệp, và với người đang xem `decide(subject,'download')` từ chối vì **một trong** `embargo`, `affiliation`, `course`, `offsite`, **và** `licence.allow_download = true`. Không có nút khi: được đọc rồi (vào trình đọc), cần đăng nhập (hiện "Đăng nhập để yêu cầu"), giấy phép cấm tải (`no_download`, hợp đồng nhà xuất bản), giấy phép hết hạn, `closed`. Cờ tính năng `request_copy` theo trường, **mặc định tắt**.

```mermaid
sequenceDiagram
  actor R as Bạn đọc (đã đăng nhập)
  participant W as Web
  participant A as API (copy-request)
  actor L as Thủ thư kho số
  participant G as media-gateway
  R->>W: Nút "Yêu cầu bản sao" + lý do
  W->>A: POST /v1/copy-requests
  A->>A: kiểm requestable, giới hạn, trùng yêu cầu
  A-->>L: thông báo (Notifier, không có nhan đề)
  L->>A: Duyệt (hạn, số lần) hoặc Từ chối (lý do)
  A-->>R: thông báo
  R->>W: Mở "Yêu cầu của tôi", bấm Tải
  W->>A: POST /v1/copy-requests/{id}/start
  A->>A: kiểm lại grant còn hạn, decide có ngoại lệ
  A-->>W: vé 120 giây dùng một lần
  W->>G: POST /v1/copy/download (vé)
  G->>A: POST /v1/media/copy-grant (vé)
  A-->>G: Grant (khoá nội bộ)
  G-->>R: tệp (attachment), không lộ khoá SeaweedFS
```

- Người duyệt: vai trò `repository_manager` (đã có, `repository/manifest.ts`). **Giả định:** tác giả cùng duyệt được khi `authority.person_id` của tác giả có và trường bật `request_copy_author` (mặc định tắt); ai quyết trước thì thắng. Đợt A chỉ làm thủ thư; tác giả để PR 5 nếu còn chỗ.
- Quyền vẫn ở `decide.ts`: thêm **một** trường `exception: boolean` vào `Resource` (người này có `copy_request` đã duyệt, còn hạn, còn lượt cho tệp này), theo tiền lệ `reviewing` (`decide.ts:84`): chỉ cho `action = 'download'`, vẫn đòi `published`, `hasFile`, giấy phép trong hạn, `level` khác `closed` và `allow_download`; bỏ qua `embargo`, `affiliation`, `course`, `offsite`. `decide.test.ts` thêm các tổ hợp. Đây là **sửa duy nhất vào `decide.ts`** và cần người điều phối duyệt (chia-thread ghi "không ai sửa trong giai đoạn này").
- Vé: gắn `person_id` (không phải bearer): chép liên kết cho người khác vô dụng. Hạn duyệt mặc định 14 ngày, tối đa 3 lần tải (Giả định, thủ thư chỉnh được khi duyệt). Bấm Tải tạo vé 120 giây dùng một lần (`ticket_hash`, như `read_session`), gateway đổi vé lấy `Grant` qua `POST /v1/media/copy-grant` (`@Access('gateway')`, tệp mới `access/copy-grant.controller.ts`). Gateway thêm route trong tệp mới `media-gateway/src/copy.ts`, đăng ký bằng **một dòng** ở `app.ts`. Phát tệp `reading` (bản PDF đã quét sạch) với `Content-Disposition: attachment`; gateway dùng lại hàm `send()` hiện có.
- Tài liệu có nghĩa vụ `no_download` vì giấy phép (không `allow_download`) thì không có nút: ngoại lệ **không** mở được hợp đồng cấm tải.
- Dữ liệu cá nhân tối thiểu: chỉ `person_id`, lý do ≤1.000 ký tự; email không lưu thêm (thông báo đi qua hồ sơ). Xoá lý do 12 tháng sau quyết định (Giả định). Mọi duyệt, từ chối, tải ghi `audit`. Thông báo **không** chứa nhan đề tài liệu ([mục 4.6 docs/04](../04-tich-hop.md)): chỉ "có yêu cầu mới" kèm liên kết; mẫu thư khai bằng `declareTemplate` (`copy_request.received`, `.approved`, `.declined`).
- Khách chưa đăng nhập: **không** gửi được (Giả định; chống lạm dụng và không phải xử lý email chưa xác minh). Người nghiên cứu ngoài trường vào bằng WSO2 khách (`not_member` vẫn gửi được vì chỉ cần `signed_in`).

### 3.8. DSpace REST tối thiểu cho client khác

Quyết định: **làm** `GET /server/api/core/collections` và `/core/collections/{id}` (phẳng, mỗi `catalog.collection` là một Collection DSpace; `uuid`, `name`, `handle: null`, `archivedItemsCount`, `_links.self`), vì UUID dùng làm `scope` của tìm kiếm đã có sẵn và chỉ thêm đường đọc; **không làm** `core/communities`: DSpace có hai cấp (Community chứa Collection), UniLib một cây, ánh xạ mơ hồ (bộ sưu tập vừa có bộ con vừa có tài liệu); không client nào đã biết cần (LMS không gọi, `docs/08` mục 8.3); client DSpace Angular cần hàng chục địa chỉ khác nên "tối thiểu" không đủ cho chúng. `discover/search/objects?dsoType=collection` **vẫn trả rỗng** (`dspace.controller.ts:91`), `/api` root thêm `_links.collections` (thêm khoá, không đổi khoá cũ). Địa chỉ mới nằm ở `dspace.controller.ts` hoặc tệp mới `dspace-collections.controller.ts` (ưu tiên tệp mới để không đụng bốn handler LMS dùng).

## 4. Màn hình mới và đổi

Chỉ nội dung, trạng thái, hành vi. Mọi trang công khai render phía máy chủ, liên kết HTML thuần (Scholar cần đi được ≤10 bước từ trang chủ). Ngôn ngữ tiếng Việt (giao diện tiếng Anh ngoài phạm vi).

**4.1. Duyệt kho** (`/vi/duyet-kho`, `/vi/duyet-kho/{tac-gia|nhan-de|ngay|chu-de}`): trang gốc có năm lối vào (Bộ sưu tập, Tác giả, Nhan đề, Ngày, Chủ đề) với số tài liệu. Mỗi trang con có dải chữ cái (A–Z, "0–9", "Khác") hoặc danh sách năm, danh sách mục kèm số lượng, "Trang sau" theo cursor (không có số trang cuối, chỉ "Trước/Sau"). Bấm một mục: danh sách thẻ tài liệu cùng thẻ ở Tìm kiếm. *Rỗng:* "Chưa có tài liệu công khai trong mục này." *Lỗi:* cursor hỏng quay về đầu danh sách kèm thông báo một dòng; API lỗi hiện "Duyệt kho tạm gián đoạn, thử lại sau".

**4.2. Bộ sưu tập** (`/vi/bo-suu-tap`, `/vi/bo-suu-tap/{id}/{slug}`): cây bộ sưu tập (mở/đóng), mỗi nút kèm tổng số gồm bộ con. Trang một bộ sưu tập: đường dẫn tổ tiên, bộ con, danh sách tài liệu (mới trước, cursor), liên kết RSS và Atom. *Rỗng:* bộ sưu tập chưa có tài liệu vẫn hiện, ghi "Chưa có tài liệu". id lạ hoặc bộ sưu tập không còn: 404 (không chuyển về trang chủ).

**4.3. Facets ở Tìm kiếm** (đổi `vi/tim-kiem`): thêm ba nhóm lọc Tác giả, Chủ đề, Bộ sưu tập (20 mục đầu theo số lượng, "Xem thêm" mở danh sách đủ ở trang Duyệt kho tương ứng); chọn nhiều mục; mục đang chọn luôn hiện kể cả số 0, bỏ chọn được (như Khoa). Chế độ `simple` (OpenSearch hỏng): ẩn facets, nói rõ.

**4.4. Khối Giấy phép** (trang tài liệu): trạng thái truy cập bằng chữ ("Mở", "Mở từ ngày dd/mm/yyyy" cho embargo, "Hạn chế", "Chỉ có thông tin mô tả"), giấy phép (tên, liên kết `rights_uri` nếu có, câu bản quyền, chủ sở hữu), cho từng tệp nếu khác nhau. Không có dữ liệu giấy phép: "Chưa khai báo giấy phép" (không đoán). Embargo: đếm ngày còn lại không dùng đồng hồ phía trình duyệt (tính ở máy chủ).

**4.5. Nút Yêu cầu bản sao** (trang tài liệu, cạnh khối Giấy phép): hiện theo điều kiện 3.7; bấm mở hộp nhập lý do (bắt buộc, ≤1.000 ký tự). Trạng thái: chưa đăng nhập ("Đăng nhập để yêu cầu"), đã gửi ("Đã gửi ngày …, đang chờ"), đã duyệt (nút Tải, hạn, số lần còn), bị từ chối (lý do), hết hạn (cho gửi lại). Lỗi: 409 đã có yêu cầu đang chờ; 429 quá giới hạn ("Bạn đã gửi nhiều yêu cầu, thử lại ngày mai"); cờ tắt thì nút không hiện. Mục "Yêu cầu bản sao của tôi" thêm vào trang tài khoản qua `features/copy-request/account-section.tsx`.

**4.6. Hộp thư yêu cầu bản sao** (admin, `/yeu-cau-ban-sao`, vai trò `repository_manager`, `features/yeu-cau-ban-sao/feature.ts`): danh sách theo trạng thái (Chờ, Đã duyệt, Từ chối, Hết hạn), cũ nhất trước; mỗi dòng: người yêu cầu, tài liệu, tệp, lý do, ngày gửi, ngày embargo kết thúc. Thao tác: Duyệt (đặt hạn và số lần, mặc định 14 ngày / 3 lần), Từ chối (lý do bắt buộc), Thu hồi. Hai người cùng duyệt: người sau nhận 409 "đã được xử lý". *Rỗng:* "Không có yêu cầu đang chờ." Có đếm số chờ ở menu.

**4.7. Nhập giấy phép** (đổi nhỏ ở form quyền của thủ thư): thêm hai ô "Địa chỉ giấy phép (Creative Commons…)" và "Câu bản quyền", tuỳ chọn; `rights-fields.tsx` mới, `policy-fields.tsx` chỉ import một dòng.

## 5. Schema và migration

Lược đồ đã đóng băng: mọi thay đổi `schema/` kèm migration; không sửa `baseline.sql`. Không sửa tệp lược đồ có sẵn (`20-catalog.sql`, `35-access.sql`), thêm tệp mới để tránh conflict với đợt B, E:

| Tệp (dự kiến) | Nội dung |
|---|---|
| `schema/21-browse.sql` (tầng 21: sau catalog, trước repository) | `ALTER TABLE catalog.contribution ADD COLUMN name_key text`; trigger `BEFORE INSERT OR UPDATE OF display_name` ghi `name_key = catalog.title_key(display_name)` (như `20-catalog.sql:54-64`); `CREATE INDEX contribution_browse ON catalog.contribution (tenant_id, role, name_key, instance_id)`; `CREATE INDEX instance_year ON catalog.instance (tenant_id, published_year DESC, id DESC) WHERE visibility = 'public'`; `CREATE INDEX instance_subject_browse ON catalog.instance_subject (tenant_id, authority_id, instance_id)` nếu thiếu |
| `schema/36-repo-chuan.sql` (tầng 36, sau access) | `access.licence_rights(tenant_id, licence_id, rights_uri text CHECK (rights_uri ~ '^https?://'), statement jsonb, holder text, PK (tenant_id, licence_id), FK → access.licence)`; `access.copy_request(tenant_id, id uuidv7, instance_id, digital_object_id, person_id, reason text CHECK (length ≤ 1000), status CHECK IN ('pending','approved','declined','revoked','expired'), decided_by uuid, decided_at, decline_reason, valid_until timestamptz, downloads_left int, created_at, reason_purged_at)` với **unique một yêu cầu `pending` mỗi (person, object)**; `access.copy_download(tenant_id, id, request_id, ticket_hash bytea CHECK (octet_length = 32), expires_at, used_at)` |
| `verify/21-browse.sql`, `verify/36-repo-chuan.sql` | Bắt buộc có đúng số (`scripts/db.mjs:31`): trigger ghi `name_key`; `rights_uri` sai dạng bị chặn; hai yêu cầu `pending` cùng người cùng tệp bị chặn; `valid_until`/`downloads_left` bắt buộc khi `approved`; ranh giới hai trường (`99-ranh-gioi.sql` tự kiểm khi có dữ liệu hai trường) |

RLS và quyền: do `99-bao-ve.sql` và `tenancy.protect_all()` tự bật; `copy_request` chứa lý do của bạn đọc nên **chỉ** chủ yêu cầu và `repository_manager` đọc được, kiểm trong mã **và** thêm chính sách hẹp theo mẫu `65-engagement.sql` (xác nhận lúc làm). Mọi bảng có `tenant_id` mặc định `tenancy.current_tenant()`.

Migration (mỗi PR dùng schema nào thì có migration đó; số **"kế tiếp lúc gộp"**: hiện đã có `0001`, `0002`, nhánh khác có thể lấy số trước; nhánh gộp sau đổi số, công cụ báo trùng):

- `00NN-duyet-kho.sql` (mở rộng): `ADD COLUMN name_key` (nullable, không `NOT NULL`), trigger, chỉ mục. Bản cũ chạy được. Chỉ mục tạo thường (không `CONCURRENTLY`, hạn chế đã ghi ở migrations/README); bảng `contribution` của một trường thử vài trăm nghìn dòng nên chặn ghi vài giây: **đo** trên bản sao.
- `00NN+1-chep-name-key.sql` (`-- phase: contract`): `UPDATE catalog.contribution SET name_key = catalog.title_key(display_name) WHERE name_key IS NULL`, chạy sau khi mọi máy đã lên bản mới; bảng lớn thì làm bằng việc nền thay vì một câu UPDATE (README đã dặn). Mã duyệt tác giả phải chịu `name_key IS NULL` (coi như `title_key(display_name)`) cho tới lúc đó.
- `00NN+2-repo-chuan.sql` (mở rộng): ba `CREATE TABLE` mới + chỉ mục; không đụng bảng cũ.

`pnpm kiem-tra` chạy `migrate check` để bảo đảm `baseline.sql` cộng migration ra đúng `schema/`. Tên ràng buộc đặt đúng tên PostgreSQL tự sinh.

## 6. Tác động tới LMS và DSpace, cách bảo đảm không vỡ

LMS (repo `dinhquyet92/lms`) đọc: REST `dc.title`/`name`, `dc.contributor.author`, `dc.creator`, `dc.contributor` (**coi như tác giả**), `dc.date.issued`, `dc.type` (**giá trị đầu**), `dc.publisher`, `dc.description.abstract`, `dc.subject`, `dc.language.iso` (`lms/apps/api/src/modules/library/dspace.ts:148-162`); OAI `dc.identifier`, `title`, `creator`, `contributor`, `date`, `type` (phần tử đầu), `publisher`, `description`, `subject`, `language`, `format` (`dspace.ts:271-287`), luôn `metadataPrefix=oai_dc` (`dspace.ts:301`).

Quy tắc bất biến cho Đợt A:

1. **Không sửa thứ tự hay giá trị** các phần tử `oai_dc` và khoá `metadata` REST hiện có. `dc:type` giữ chữ "Thesis", "Book"… (`integration/dublin-core.ts:291-294`); COAR Resource Type **chỉ** ở `oai_openaire`. Không thêm `dc:contributor`, `dc:creator`, `dc:type`, `dc:date` thứ hai.
2. Chỉ **thêm cuối** `dc:rights`. REST `metadata` được thêm khoá `dc.rights` (cùng hàm `dublinCore`, dùng chung hai nơi, `dublin-core.ts:305-323`); LMS không đọc khoá này nên vô hại, nhưng bài thử khẳng định tập khoá cũ giữ nguyên.
3. `ListMetadataFormats`: `oai_dc` luôn là phần tử đầu. `resumptionToken` cũ (không có tiền tố) vẫn hợp lệ.
4. Không đổi mã trạng thái, cache (`max-age=60`), `/api`, `core/items`, `core/bitstreams/{id}/content` (Range, 206/401), `authz` (`dspace.controller.ts`, `media-gateway/src/app.ts:218`).
5. Miễn `x-robots-tag` ở route tệp mở **chỉ** thêm header, không đổi thân hay mã.
6. Thêm tham số tìm kiếm (`author`…) không ảnh hưởng `/server/api/discover/search/objects` (không đọc chúng); `INDEX_SCHEMA` 3 → 4 làm dựng lại chỉ mục: trong lúc dựng, tìm kiếm rơi về `simple` đã có (`search.service.ts:162-216`). Bài thử xác nhận LMS vẫn thấy kết quả.

Bài thử hợp đồng phải giữ (tất cả chạy ở UniLib, không cần LMS): `apps/api/test/dspace.test.ts` (REST kiểu DSpace, tìm kiếm cho LMS, OAI-PMH, handle, `/.well-known`) và `integration.test.ts` **chạy nguyên văn, không sửa**; `apps/web/test/lms.mjs` đạt; mới: `apps/api/test/hop-dong-lms.test.ts` ghi **golden file** cho bốn địa chỉ REST và một `ListRecords oai_dc` (so cấu trúc theo danh sách khoá LMS đọc ở trên, kể cả thứ tự `dc:identifier` đầu tiên là trang tài liệu); chép bài đối ứng `lms/.../unilib.contract.spec.ts` (ví dụ JSON ở `docs/08` mục 8.3) làm dữ liệu so sánh. Chưa chạy LMS thật qua HTTPS (đã ghi ở `docs/08` mục 8.9); đề nghị chạy bộ đọc `library` của LMS với UniLib `staging` sau PR 3.

## 7. Bảo mật, quyền, dữ liệu cá nhân, chống lạm dụng

- Mọi API mới: `@Access` bắt buộc; công khai chỉ trả siêu dữ liệu `visibility='public'` (404 giống hệt "không tồn tại" cho tài liệu không công khai, như `dspace.controller.ts`). Duyệt kho, sitemap, feed không bao giờ phát tên tệp, khoá, địa chỉ SeaweedFS; OAI `oaire:file` và `citation_pdf_url` chỉ khi `status = 'open'`, tức `decide(ANONYMOUS,'download')` cho phép, **không** tự lặp lại luật.
- Chỉ mục OpenSearch chỉ trả khoá/mã; nhãn facet, tên bộ sưu tập đọc lại từ PostgreSQL.
- Nhãn xuất ra XML qua `xml()` (`oai.ts:251`), ra HTML qua React; JSON-LD giữ `replaceAll('<','\u003c')` (đã có). Tên bộ sưu tập/tác giả trong feed đi qua cùng hàm thoát.
- Request-a-copy: người xin phải `signed_in`; một yêu cầu `pending` mỗi (người, tệp); tối đa **5 yêu cầu mỗi người mỗi 24 giờ** (Giả định), đếm bằng CSDL (bảng `copy_request`), **không** cần bộ giới hạn toàn API; vé tải: 120 giây, một lần, tối đa 3 lượt tải tổng, gắn người. Thủ thư xem lý do của bạn đọc: dữ liệu cá nhân, chỉ vai trò `repository_manager` thấy, xoá lý do sau 12 tháng.
- Rate limit công khai: **API chưa có bộ giới hạn chung** (rà soát: `requests_per_s` có trong CSDL nhưng không mã nào dùng; `search.service.ts` chỉ có hàng chờ riêng). Đợt D sẽ làm. Đợt A chỉ dựa vào: `Cache-Control` + `ETag` + trả `304`, `limit` ≤100, sitemap mỗi tệp 10.000 dòng truy vấn bằng keyset, feed 50 mục, và bộ nhớ đệm trong tiến trình 60 giây (sitemap/feed) để một bot không sinh truy vấn mới mỗi lần. Khi Đợt D gộp, gắn bộ giới hạn đó vào `/v1/seo`, `/feeds`, `/sitemap*` ở PR riêng, **không** tự viết bộ thứ hai.
- OAI `oai_openaire` dùng lại giới hạn trang (1.000 bản ghi, 10 MB, `oai.controller.ts:12-13`).
- Gateway `copy/download`: dùng cùng tiêu đề an toàn của gateway (`app.ts:61-72`) trừ `x-robots-tag` vẫn `noindex` (chỉ tệp mở được miễn).
- Không ghi vào kho mã: tên trường thật, IP, bí mật.

## 8. Kiểm thử tự kiểm (không dựa CI)

Chạy `pnpm kiem-tra --nhanh` khi làm và `pnpm kiem-tra` đủ trước mỗi PR; `pnpm db:verify 21` và `36` cho lược đồ.

- **API** (`apps/api/test/`, tệp mới): `browse.test.ts` (cursor không lặp/sót khi chèn trong lúc duyệt, tổ tiên/bộ con, chỉ `public`, hai trường không lẫn); `search-facets.test.ts` (facet đếm theo bộ lọc khác, nhãn từ PG, chế độ `simple`); `seo.test.ts` (sitemap tách tệp ở 10.000, chỉ `public`, tài liệu gỡ biến mất, URL cùng host; feed hợp lệ); `rights.test.ts` (bảng 3.1 với mọi lý do của `decide`; `embargoUntil`; tệp mở vs hạn chế); `oai-openaire.test.ts`; `copy-request.test.ts` (điều kiện có nút, một `pending`, duyệt/từ chối/thu hồi, hết hạn, hết lượt, vé dùng hai lần bị từ chối, người khác dùng vé bị từ chối, `no_download` bị từ chối, trường khác 404, giới hạn 5/24 giờ); `decide.test.ts` thêm tổ hợp `exception`.
- **XSD:** vendoring `OAI-PMH.xsd`, `oai_dc.xsd`, `openaire.xsd` (kèm XSD datacite, xml.xsd mà nó import) vào `apps/api/test/xsd/` (không tải mạng khi chạy); bài thử gọi `xmllint --noout --schema …` (máy phát triển có `/usr/bin/xmllint`) trên mọi phản hồi: `Identify`, `ListMetadataFormats`, `ListSets`, `ListIdentifiers`, `ListRecords` hai định dạng (có bản đã gỡ, có embargo, có tệp mở, không tệp), `GetRecord`, từng mã lỗi. Thiếu `xmllint` thì bài **hỏng rõ ràng** chứ không bỏ qua. Sitemap kiểm bằng XSD sitemaps.org (cùng cách); Atom/RSS kiểm cấu trúc bằng bài thử vì chưa có XSD tải về (chưa xác minh).
- **Hợp đồng LMS:** mục 6.
- **Trình duyệt** (`apps/web/test/`, tệp mới `repo-chuan.mjs`, thêm vào `scripts/thu-chay.sh` chỉ khi người điều phối đồng ý): duyệt tác giả → chữ cái → mục → tài liệu; cây bộ sưu tập và RSS; chọn facet và quay lại; trang tài liệu có đủ thẻ `citation_*` (và **không** có `citation_pdf_url` cho embargo/hạn chế/`no_download`); khối Giấy phép đúng 4 trạng thái; luồng yêu cầu bản sao từ gửi → thủ thư duyệt (admin, `apps/admin/test/tinh-nang/yeu-cau-ban-sao.mjs`) → tải; kiểm **không có phản hồi `%PDF`** ở các đường chưa duyệt.
- **Axe** cho trang duyệt, bộ sưu tập, hộp thư (như 48 trang hiện có, `docs/12`).
- Không thử được: Scholar, OpenAIRE, CORE thật; XSD `oai_openaire` bản chính thức khi mạng bị chặn thì phải tải tay.

## 9. Kế hoạch PR và commit

Mỗi PR dưới ~800 dòng mã không tính test, vào `develop`, hỏi người dùng trước khi mở/gộp. Thứ tự vì phụ thuộc: **1 → (2, 3 song song) → 4 → 5**.

| PR | Nội dung | Vùng sở hữu (tệp mới trừ ghi chú) |
|---|---|---|
| 1. Nền giấy phép và trạng thái | `36` (chỉ `licence_rights`) + migration; `access/public/rights.ts`; `GET /v1/instances/{id}/rights`; khối Giấy phép; nhập giấy phép (4.7); `dc:rights` ở `oai_dc` + `dc.rights` REST; **bài hợp đồng LMS golden** | `modules/repo-public/**`, `access/public/rights.ts`; sửa `integration/dublin-core.ts`, `oai.controller.ts`, `oai.ts` |
| 2. Duyệt kho và Bộ sưu tập | `21` + 2 migration; `/v1/browse`, `/v1/collections`; trang duyệt, bộ sưu tập; chỉ mục sâu | `modules/repo-public/browse*`, `apps/web/src/app/vi/duyet-kho/**`, `.../bo-suu-tap/**` |
| 3. OAI openaire + SEO | `oai_openaire`, `coar.ts`, XSD; sitemap, robots, feed; Highwire; việc nền embargo; miễn `x-robots-tag`; (`core/collections`) | `integration/oai-openaire.ts`, `coar.ts`, `apps/web/src/app/{sitemap.xml,sitemaps,robots.txt,feeds}/**`, `.../tai-lieu/.../page.tsx` (thêm thẻ), `media-gateway/src/app.ts` (**1 dòng/header**) |
| 4. Facets | Chỉ mục 3 trường, `INDEX_SCHEMA` 4, `query.ts`, `search.service.ts`, `search.controller.ts`, UI facets | sửa `modules/discovery/*`, `apps/web/src/app/vi/tim-kiem/page.tsx`, `lib/catalog.ts` |
| 5. Yêu cầu bản sao | Phần còn lại của `36` + migration; `modules/copy-request`; `decide.ts` thêm `exception`; gateway `copy.ts`; hộp thư admin; mẫu thư; tài khoản | `modules/copy-request/**`, `apps/admin/src/features/yeu-cau-ban-sao/**`, `apps/web/src/features/copy-request/**`, `media-gateway/src/copy.ts` |

**Tệp dùng chung phải đụng** (theo `scripts/kiem-tep-dung-chung.mjs`; ghi vào "Tệp dùng chung đã sửa" của PR, chạy `node scripts/kiem-tep-dung-chung.mjs origin/develop`):

- `apps/api/src/modules/*/public.ts`: **tránh**; dùng `catalog/public/browse.ts`, `access/public/rights.ts`, `discovery/public/facets.ts` mới. Nếu `integration/public.ts` chưa có thì không cần.
- `apps/api/src/app.ts`, `manifest.ts`: **không sửa**; hai module mới tự đăng ký bằng `manifest.ts` riêng (`.generated.ts` do `gen-registry` sinh).
- `apps/admin/src/components/shell.tsx`, `app/page.tsx`: không sửa, dùng `features/yeu-cau-ban-sao/feature.ts`. `apps/web/src/app/tai-khoan/page.tsx`: không sửa, dùng `account-section.tsx`.
- `docs/database/schema/{00,99}-*`: không đụng; `21-`, `36-` và `verify/21-`, `verify/36-` mới. Cần người điều phối **giữ chỗ số 21 và 36** trong bảng giữ chỗ ([chia thread mục 3](../ke-hoach/chia-thread.md#3-giữ-chỗ-tên-để-không-trùng)).
- `scripts/thu-chay.sh`, `package.json`, `.github/`: không sửa, trừ khi người điều phối duyệt thêm bài trình duyệt mới.
- `README.md`, `docs/12-tien-do.md`, `AGENTS.md`: không sửa (người điều phối; cần ghi `request_copy`, `INDEX_SCHEMA` 4 khi gộp `main`).
- Không thuộc danh sách chung nhưng **dễ conflict**: `apps/media-gateway/src/app.ts` (Đợt B đếm lượt tải sẽ đụng route tệp mở, dòng 218-239, và `/v1/download` dòng 203; Đợt A chỉ thêm 1 dòng đăng ký + 1 tập header), `modules/access/decide.ts` (`exception`; Đợt E có thể thêm cờ đề tài mật), `integration/oai.controller.ts` và `dublin-core.ts` (Đợt D: OpenAPI, tiêu đề an toàn), `modules/discovery/query.ts` (Đợt F). Cách tránh: PR 3 và PR 5 nhỏ, gộp sớm; gateway tách `copy.ts`; hỏi người điều phối thứ tự gộp với B, D, E trước khi mở PR 3 và 5; gặp conflict lần thứ hai thì báo ([quy trình mục 5](../quy-trinh-song-song.md#5-khi-vẫn-conflict)).

Commit trong mỗi PR: (1) lược đồ + migration + `verify`; (2) mã API + bài thử; (3) web/admin + bài thử trình duyệt; (4) cập nhật "Đã làm" ở tệp này.

## 10. Giả định chờ xác nhận

1. Sitemap 10.000 URL/tệp, gồm cả sách in có biểu ghi `public` (không chỉ tài liệu có bản số).
2. Request-a-copy chỉ cho người đã đăng nhập; thủ thư duyệt; tác giả đồng duyệt để sau; hạn 14 ngày, 3 lần tải; 5 yêu cầu/người/24 giờ; lý do xoá sau 12 tháng.
3. Thủ thư nhập `rights_uri` bằng tay, không có danh sách Creative Commons dựng sẵn.
4. `thesis` ánh xạ `c_bdcc` (master thesis) vì chưa lưu cấp bậc ([docs/12](../12-tien-do.md)); sửa khi có cột cấp bậc.
5. Không thêm tập `openaire` vào `ListSets` (đổi `ListSets` là đổi hành vi LMS có thể thấy); chờ xác nhận OpenAIRE có đòi không (chưa xác minh).
6. Không làm `core/communities`; làm `core/collections` phẳng.
7. Số đếm duyệt kho tính trực tiếp; chỉ làm bảng tổng hợp nếu đo vượt 1 giây p95 ở 100.000 tài liệu.
8. Tên đường dẫn web: `/vi/duyet-kho`, `/vi/bo-suu-tap`, `/feeds`, `/sitemaps`; thread thiết kế có thể đổi tên nhưng giữ cấu trúc.
9. Số lược đồ 21 và 36, tên module `repo-public`, `copy-request`.

## 11. Rủi ro

- **R1.** Scholar đòi `citation_pdf_url` cùng thư mục con với trang tóm tắt; tệp ở tên miền kho (`docs/08` mục 8.2 cố ý tách vì bảo mật tệp tải lên). Chưa kiểm cách Scholar xử lý khác host. Phương án dự phòng: route trên cổng (`/vi/tai-lieu/{id}/{slug}/tep`) chuyển 302 sang kho; cần thử với Scholar thật sau khi có tên miền chạy thật.
- **R2.** `x-robots-tag: noindex` toàn cục ở gateway có thể khiến Scholar bỏ PDF; miễn ở route tệp mở và kiểm bằng bài thử (`curl -I`).
- **R3.** Thêm `dc:rights` hay khoá `dc.rights` có thể làm hỏng một client lạ đọc thứ tự cứng; LMS đã kiểm theo mã (mục 6) nhưng chưa thử LMS thật.
- **R4.** `INDEX_SCHEMA` 4 dựng lại chỉ mục mọi trường: ngắn hạn tìm kiếm rơi về chế độ đơn giản; kiểm thời gian dựng với 100.000 tài liệu.
- **R5.** Sửa `decide.ts` (`exception`) là điểm nhạy cảm nhất: làm sai thì mở quyền đọc. Chỉ cho `download`, chỉ khi có bản ghi duyệt còn hạn của chính người đó; bài thử so cả bảng tổ hợp; cần người duyệt `decide.ts`.
- **R6.** Bản PDF gửi qua request-a-copy không có dấu mờ theo người nhận (khác trình đọc); chỉ có nhật ký tải và băm tệp. Thủ thư biết đây là chấp nhận rủi ro rò rỉ có kiểm soát; có thể thêm dấu mờ ở Đợt sau.
- **R7.** Chưa có rate limit toàn API (Đợt D); sitemap/feed công khai có thể bị cào; giảm bằng cache, `ETag` và giới hạn kích thước, chưa chặn theo IP.
- **R8.** `name_key` gộp tên theo `title_key` chỉ bỏ dấu và viết hoa/thường; "Nguyễn V. A" và "Nguyễn Văn A" vẫn là hai tác giả; cần authority thật (Đợt F).
- **R9.** Số COAR của OpenAIRE 4.x có thể đã đổi sang mã mới (kết quả tìm kiếm cho thấy dạng `ACF7-8YT9`); phải đối chiếu với trình kiểm của OpenAIRE khi có tên miền thật.
- **R10.** Chưa có tiền tố handle thật thì OAI trống ([docs/08 mục 8.6](../08-tuong-thich-dspace.md#86-oai-pmh)): `oai_openaire` cũng trống cho tới lúc đó, nên không thể thử với bên thu thập thật.

## 12. Đã làm / Chưa làm

**Đã làm (PR 1, nền giấy phép và trạng thái):**

- Lược đồ `36-repo-chuan.sql` chỉ có `access.licence_rights`, kèm `verify/36-repo-chuan.sql` và migration `0003-giay-phep-cong-bo.sql` (mở rộng, chỉ thêm bảng). Số migration là "kế tiếp lúc gộp": nhánh gộp sau đổi số nếu trùng.
- `access/public/rights.ts`: `AccessStatus.of(instanceIds)` chỉ gọi `decide(ANONYMOUS, 'download')` qua `loadObjects` (thêm biến thể `instanceIds` để hỏi nhiều tài liệu một lần), `stateOf` theo bảng 3.1, `COAR_ACCESS` và `EU_REPO_ACCESS`. `AccessStatus` khai ở `AccessModule` và xuất ra cho module khác.
- Module mới `modules/repo-public` (`manifest.ts` tự đăng ký): `GET /v1/instances/{id}/rights` (`@Access('public')`, `Cache-Control: no-store`, 404 giống hệt "không tồn tại" cho tài liệu không công khai). Trả thêm `today` (ngày theo máy chủ) để trang tính số ngày embargo còn lại; `requestable` luôn `false` cho tới PR 5. Không trả mã tài liệu số hay khoá lưu trữ.
- `dc:rights` thêm cuối `oai_dc` và khoá `dc.rights` ở REST DSpace: một dòng địa chỉ giấy phép (nếu có), một dòng câu bản quyền (nếu có; ưu tiên ngôn ngữ của tài liệu rồi `vi`), một dòng `info:eu-repo/semantics/...`. **Dòng `info:eu-repo` chỉ có khi tài liệu có bản số**: sách chỉ có bản in không có quyền truy cập nào để khai, và nhờ vậy `dspace.test.ts` chạy nguyên văn.
- API khai giấy phép cho thủ thư: `GET` và `PUT /v1/cataloging/digital-objects/{id}/licence-rights` (vai trò `cataloger` toàn trường, có audit `access.licence_rights.update`, kiểm địa chỉ `http(s)`, câu bản quyền ≤2.000 ký tự). Lưu vào `licence_rights.statement.vi`, giữ nguyên ngôn ngữ khác và `holder` đã có. `Policies` khi tách giấy phép dùng chung thì chép luôn dòng `licence_rights`.
- Web: khối "Giấy phép" ở trang tài liệu (bốn trạng thái; số ngày embargo do máy chủ tính). Admin: `rights-fields.tsx`, hiện trong hộp "Quyền đọc" của bản đọc online, lưu riêng bằng nút của mục này.
- Bài thử: `rights.test.ts` (mọi lý do của `decide` ra trạng thái; embargo; nhiều tệp; giấy phép; 404; khai giấy phép và phân quyền), `hop-dong-lms.test.ts` (bản ghi mẫu ở `apps/api/test/golden/hop-dong-lms/` chụp từ mã **trước** khi thêm `dc:rights`; bài thử bỏ phần `dc.rights` rồi so từng byte, và kiểm `dc.rights` nằm cuối). `dspace.test.ts`, `integration.test.ts` không sửa.

**Đã làm (PR 3, OAI `oai_openaire` và SEO):**

- `oai_openaire` ở `integration/oai-openaire.ts` và `coar.ts`: `datacite:titles`, `creators`, `identifier` (Handle, hoặc URL khi chưa có handle), `alternateIdentifiers` (DOI, ISBN, ISSN), `dates` (`Issued`; embargo thêm `Accepted` = ngày công bố đầu tiên và `Available` = `embargoUntil`), `datacite:rights` với URI COAR, `oaire:resourceType` (bảng `InstanceKind` → COAR như mục 3.6), `oaire:licenseCondition` (khi có `rights_uri`; embargo thêm `startDate`), `dc:language` (ISO 639-3), `dc:description`, `dc:publisher`, `oaire:file` **chỉ khi** tệp ở trạng thái `open` và là bản đọc đã quét sạch. Chủ đề dùng `datacite:subjects` (đúng hướng dẫn OpenAIRE) thay cho `dc:subject` ghi ở mục 3.6. Tài liệu không có tác giả dùng nhà xuất bản, rồi "Không rõ tác giả", để đủ trường bắt buộc; không có năm thì `Issued` lấy ngày công bố đầu tiên. `ListMetadataFormats` trả `oai_dc` trước; `GetRecord`, `ListIdentifiers`, `ListRecords` nhận cả hai tiền tố. `resumptionToken` của `oai_dc` **giữ nguyên dạng cũ**; token của `oai_openaire` có thêm phần tử thứ bảy là tiền tố, token cũ đọc là `oai_dc`, tiền tố lạ bị từ chối `badResumptionToken`. `/.well-known/unilib` liệt kê thêm `oai_openaire` sau `oai_dc`.
- **XSD:** mạng của môi trường làm việc chặn `openarchives.org` và `openaire.eu`, nên **không tải được XSD chính thức**. Ở `apps/api/test/xsd/` là các bản **tự viết, chưa kiểm với XSD chính thức** (OAI-PMH, `oai_dc`, Dublin Core, DataCite 4 phần dùng đến, `openaire.xsd`, sitemap, siteindex), ghi rõ ở đầu từng tệp. `openaire.xsd` tự viết chặt hơn bản chính thức ở chỗ thứ tự phần tử cố định và các trường bắt buộc (Title, Creator, Identifier, Access Rights, Resource Type) phải có. Bài thử gọi `xmllint --nonet --schema` (thiếu `xmllint` thì hỏng rõ ràng). Khi có bản chính thức thì thay tệp và chạy lại.
- `oai-openaire.test.ts`: mọi phản hồi (Identify, ListMetadataFormats, ListSets, ListIdentifiers, ListRecords hai định dạng, GetRecord, từng mã lỗi) đúng XSD; bản có tệp mở, embargo, hạn chế, đóng, chỉ bản in, đã gỡ, không tác giả; không bao giờ có địa chỉ tệp hạn chế; token cũ và token mới; trường khác không thấy. `dspace.test.ts`, `integration.test.ts`, `hop-dong-lms.test.ts` không sửa và vẫn đạt.
- Module `modules/repo-seo` (manifest riêng) và `catalog/public/seo.ts`: `GET /v1/seo/sitemap` (số tệp), `/v1/seo/sitemap/{n}` (10.000 tài liệu mỗi tệp, theo `id`), `/v1/seo/feed[?collection=]` (50 mục mới công bố nhất, bộ sưu tập gồm bộ con, tóm tắt ≤500 ký tự), `/v1/seo/instances/{id}` (địa chỉ PDF mở cho `citation_pdf_url`). Công khai, chỉ tài liệu `public`, bộ nhớ đệm trong tiến trình 60 giây theo trường, `ETag` và `304`. Chưa có rate limit chung (Đợt D).
- Web (Route Handler, cùng host với cổng bạn đọc): `/sitemap.xml` (chỉ mục), `/sitemaps/{n}.xml` (tệp 0 có thêm trang chủ, các trang duyệt, mọi bộ sưu tập), `/robots.txt` (mục 3.4), `/feeds/moi-nhat.xml|.atom`, `/feeds/bo-suu-tap/{mã}.xml|.atom` (`Cache-Control: public, max-age=300`, `ETag`). API lỗi thì trả 503. Dựng XML ở `features/seo/xml.ts` (thuần chữ, thoát ký tự qua `esc`). Trang bộ sưu tập có liên kết RSS, Atom và `<link rel="alternate">`; trang Duyệt kho và Bộ sưu tập có `<link rel="alternate">` tới feed mới nhất. Bài thử `apps/web/test/seo-xml.test.mjs` (đã thêm vào `pnpm test` của web) và `apps/api/test/seo.test.ts`.
- Highwire ở trang tài liệu: thêm `citation_abstract_html_url`, `citation_doi`, `citation_keywords`, `citation_isbn`, `citation_issn`, `citation_dissertation_institution` (luận văn, tên trường), `citation_pdf_url` chỉ khi `/v1/seo/instances/{id}` trả địa chỉ: trạng thái `open` và là PDF; embargo, hạn chế, đóng, chỉ đọc trên cổng (`no_download`), chỉ bản in thì không có thẻ. Địa chỉ là bitstream ở tên miền kho do gateway phát.
- Việc nền `Báo hết embargo cho OAI và chỉ mục` (`repo-seo/embargo-release.ts`, mỗi giờ theo từng trường): chạm `catalog.instance.updated_at` của tài liệu vừa qua ngày hết embargo (giờ Việt Nam) để `datestamp` OAI đổi và trigger xếp hàng lập chỉ mục. Mỗi lần hết hạn chạm một lần. Lần chạy đầu cũng chạm một lần các tài liệu đã hết embargo từ trước mà chưa sửa gì sau đó. Bài thử `embargo-release.test.ts`.
- `media-gateway/src/app.ts`: một dòng gỡ `x-robots-tag` khi phát thành công tệp mở (`/server/api/core/bitstreams/{id}/content`, GET và HEAD, kể cả dải); từ chối 401/404 và mọi đường khác vẫn `noindex`. Thân và mã của route không đổi. Bài thử thêm ở `media.test.ts`.
- `GET /server/api/core/collections` và `/{id}` (`integration/dspace-collections.controller.ts`, tệp mới): phẳng, xếp theo tên, `page`/`size`, `archivedItemsCount` đếm tài liệu nằm thẳng trong bộ sưu tập; `core/communities` không làm. Bài thử `dspace-collections.test.ts`.
- Sửa nhỏ ở mã đã có: `PublicRecord.publicSince` (ngày công bố đầu tiên), `FileRights.mediaType` (không trả ra ở `GET /v1/instances/{id}/rights`), `collectionPath` tách ra `features/duyet-kho/paths.ts` để sitemap và trang dùng chung một hàm.

**Chưa làm:** PR 4 và PR 5 (facets; `copy_request`, `copy_download`, yêu cầu bản sao); `discover/search/objects?dsoType=collection` vẫn trả rỗng; **không thêm `_links.collections` vào `/server/api`** (bản ghi mẫu `hop-dong-lms` so từng byte, đổi thân `/api` là đổi hợp đồng LMS, nên để người điều phối quyết định); XSD `oai_openaire` và OAI-PMH **chính thức** (đang dùng bản tự viết, xem trên); thêm tập `openaire` vào `ListSets` (giả định 5, chưa xác minh); `citation_pdf_url` khác thư mục con với trang tóm tắt (R1: tệp ở tên miền kho, chưa thử với Scholar thật, phương án dự phòng là route chuyển hướng `/vi/tai-lieu/{id}/{slug}/tep`); mã COAR chưa đối chiếu với bản COAR mới (R9); `thesis` luôn là `c_bdcc` vì chưa có cấp bậc; bài thử trình duyệt, axe cho các trang mới, (đã thử tay bằng `curl` trên API và Next thật: `robots.txt`, sitemap, feed RSS và Atom, 304, 404, thẻ `citation_*`, `<link rel="alternate">` đều đúng; chưa có bài thử tự động, cần người điều phối đồng ý nếu thêm vào `scripts/thu-chay.sh`); gắn bộ giới hạn tần suất chung vào `/v1/seo`, `/feeds`, `/sitemap*` khi Đợt D gộp; đo thời gian `/v1/seo/sitemap/{n}` ở 100.000 tài liệu (bài thử chỉ kiểm đúng sai ở 10.005 tài liệu, chưa đo tốc độ); OpenAIRE, CORE, Scholar thật; các mục còn lại của PR 1 (bài thử trình duyệt cho khối Giấy phép và ô khai giấy phép, ô nhập `holder`); giao diện tiếng Anh; DOI/ORCID/ROR; đếm lượt tải (Đợt B); rate limit chung (Đợt D); `core/communities`; các mục ở mục 10 vẫn là giả định chờ xác nhận.
