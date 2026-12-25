# 8. Tương thích DSpace cho LMS

LMS của trường đã viết phần liên thông thư viện theo giao diện của DSpace. UniLib cung cấp đúng các giao diện đó, nên **LMS chỉ cần đổi địa chỉ trong cấu hình**, không phải viết bộ đọc riêng.

Nguồn: tài liệu [Cách LMS liên thông thư viện số](https://claude.ai/artifact/FM4aNoc3Rbwc5pDauebJDF) của nhóm LMS, bản ngày 22/12/2026. Tài liệu này là hợp đồng giữa hai bên; đổi bên nào cũng phải báo bên kia.

**Trạng thái:** UniLib đã làm xong cả hai cách, mã ở [`modules/integration`](../apps/api/src/modules/integration). Đã thử bằng [một bộ gọi đóng vai LMS](../apps/web/test/lms.mjs), **chưa thử với LMS thật**.

## 8.1. Chọn cách nào

LMS hỗ trợ hai cách. UniLib làm cả hai; **LMS kết nối bằng cách 1**.

| | Cách 1: REST kiểu DSpace 7+ | Cách 2: OAI-PMH 2.0 |
|---|---|---|
| Tìm kiếm | Dùng thẳng bộ tìm kiếm của UniLib: không dấu, toàn văn, luôn mới | Trên bản sao ở LMS: chỉ nhan đề, tác giả, chủ đề |
| Biết tệp nào mở công khai | Có | Không |
| Độ trễ khi có tài liệu mới | Không | Tới 24 giờ |
| UniLib ngừng hoạt động | Giảng viên không tìm được | Vẫn tìm được trên bản sao |
| Vai trò | **Chính, cho LMS** | Phục vụ thư viện khác và các bên thu thập. LMS dùng được làm dự phòng ([mục 8.6](#86-oai-pmh)) |

Phạm vi REST chỉ gồm bốn địa chỉ LMS gọi. UniLib **không** mô phỏng toàn bộ DSpace: không có đăng nhập, ghi, quản trị qua giao diện này.

## 8.2. Địa chỉ và cấu hình

| Biến phía LMS | Giá trị | Do phần nào phục vụ |
|---|---|---|
| `LIBRARY_DSPACE_URL` | `https://kho.truong.edu.vn/server` | Module `integration` trong lõi |
| `LIBRARY_DSPACE_PUBLIC_URL` | như trên | Nội dung tệp do Media Gateway phát |
| `LIBRARY_DSPACE_UI_URL` | `https://lib.truong.edu.vn` | Cổng bạn đọc Next.js |
| `LIBRARY_OAI_URL` (nếu dùng cách 2) | `https://kho.truong.edu.vn/server/oai/request` | Module `integration` |

Tên miền kho khai ở `tenancy.domain` với `app = 'repo'`; trường chưa khai thì mọi địa chỉ dưới `/server` trả 404. Proxy đứng trước tên miền này chia đường như sau, giữ nguyên header `Host`:

| Đường dẫn ở tên miền kho | Chuyển tới |
|---|---|
| `/server/api/core/bitstreams/{uuid}/content` | `apps/media-gateway` |
| Phần còn lại của `/server/`, và `/.well-known/unilib` | `apps/api` |
| Mọi đường dẫn khác | Chặn, trả 404 |

Kho nằm trên tên miền khác với cổng bạn đọc để tệp tải lên không chạy được trong ngữ cảnh của cổng ([mục 5.4](05-bao-mat.md#54-xử-lý-tệp-nộp)).

LMS không đi theo chuyển hướng và chỉ chờ 10 giây, nên các địa chỉ dưới `/server` phải trả lời thẳng: không chuyển `http` sang `https`, không thêm hay bớt dấu `/` cuối. Mục tiêu p95 dưới 1 giây.

## 8.3. Bốn địa chỉ REST

Tất cả là GET, ẩn danh, chỉ thấy tài liệu có `visibility = 'public'`.

| Địa chỉ | UniLib trả |
|---|---|
| `/api` | Luôn là một đối tượng JSON, mã 200. `dspaceName` là tên thư viện LMS hiển thị; `dspaceVersion` là `UniLib 1.0`; `dspaceUI`, `dspaceServer` dùng dựng liên kết khi LMS không đặt địa chỉ riêng |
| `/api/discover/search/objects` | Kết quả của module `discovery`, đóng gói theo HAL |
| `/api/core/items/{uuid}?embed=bundles/bitstreams` | Siêu dữ liệu và một bundle `ORIGINAL` |
| `/api/authz/authorizations/search/object` | `page.totalElements` bằng 1 nếu người ẩn danh tải được, ngược lại 0 |

Kèm theo `/api/core/bitstreams/{uuid}/content`: phát tệp mở, hỗ trợ `Range` (trả 206); tệp hạn chế trả 401. `/api/core/bitstreams/{uuid}` trả thông tin một tệp.

Ví dụ một kết quả tìm kiếm, chỉ gồm các trường LMS đọc:

```json
{
  "_embedded": {
    "searchResult": {
      "page": { "number": 0, "size": 10, "totalPages": 1, "totalElements": 1 },
      "_embedded": {
        "objects": [{
          "_embedded": {
            "indexableObject": {
              "uuid": "019b45c2-7f10-7c3e-9a51-2f6f0f4f8a11",
              "handle": "20.500.99999/1024",
              "name": "Tối ưu hoá mạng cảm biến không dây",
              "type": "item",
              "withdrawn": false,
              "metadata": {
                "dc.title": [{ "value": "Tối ưu hoá mạng cảm biến không dây", "language": "vi", "place": 0 }],
                "dc.contributor.author": [{ "value": "Nguyễn Văn A", "language": null, "place": 0 }],
                "dc.date.issued": [{ "value": "2025", "language": null, "place": 0 }]
              }
            }
          }
        }]
      }
    }
  }
}
```

Các chi tiết phải làm đúng:

- **Từ khoá đã được thoát ký tự Solr.** LMS gửi `C\+\+` khi người dùng gõ `C++`. UniLib bỏ dấu `\` rồi coi toàn bộ là văn bản thường, không diễn giải cú pháp Solr.
- **Không có tham số `query`** nghĩa là giảng viên bấm Tìm với ô trống: trả mọi tài liệu công khai, mới công bố trước, theo `page` đếm từ 0 và `size=10` (tối đa 100). Không được trả lỗi 400 vì thiếu tham số.
- **Thứ tự phải ổn định** giữa các trang: luôn thêm `id` làm tiêu chí cuối, nếu không tài liệu bị lặp hoặc sót khi sang trang.
- **Tìm có từ khoá chỉ đi tới kết quả thứ 10.000**, giới hạn của OpenSearch: `totalElements` vẫn đúng, trang xa hơn trả danh sách rỗng. Ô trống đọc thẳng PostgreSQL nên không có giới hạn này.
- **`scope`** là UUID của bộ sưu tập (`catalog.collection`), không tính bộ con. LMS không gọi Community, nên không cần tạo cấp này. Chưa có màn hình quản lý bộ sưu tập.
- **`f.has_content_in_original_bundle=true,equals`** lọc tài liệu có bản số. Không có bộ lọc này thì kết quả gồm cả sách in: giảng viên gắn được, sinh viên thấy thông tin và vị trí kệ trên trang tài liệu.
- **`uri`** ở địa chỉ hỏi quyền là dữ liệu từ bên ngoài. UniLib chỉ tách UUID khi địa chỉ khớp đúng mẫu của chính mình, **không bao giờ gọi tới** địa chỉ đó.
- **Không công khai** thì trả 404, giống hệt không tồn tại.

## 8.4. Ánh xạ dữ liệu

| DSpace | UniLib | Ghi chú |
|---|---|---|
| Item `uuid` | `catalog.instance.id` | |
| `handle` | `catalog.identifier`, `scheme = 'handle'` | Cấp khi công bố, không đổi, không dùng lại. `null` khi trường chưa có tiền tố; có tiền tố rồi thì worker cấp bù trong vòng 10 phút |
| Bitstream `uuid` | `repository.digital_object.id` | **Không dùng `file.id`**: mã tệp đổi theo phiên bản, dùng nó thì bài học cũ hỏng liên kết khi thư viện thay tệp |
| Bitstream `name` | Nhan đề rút gọn, nhãn của tệp, phần mở rộng | LMS suy ra định dạng từ phần mở rộng, nên bắt buộc có |
| `sizeBytes`, nội dung | Tệp `role = 'reading'` phiên bản mới nhất, đã quét sạch | |
| `withdrawn` | Không cần: tài liệu đã gỡ trả 404 | LMS coi 404 là không công khai |

| Dublin Core (REST / oai_dc) | Nguồn |
|---|---|
| `dc.title` / `dc:title` | `title` và `subtitle` |
| `dc.contributor.author` / `dc:creator` | `contribution` có `role = 'author'`. Người hướng dẫn, dịch giả **không** đưa vào `dc:contributor`, vì LMS hiển thị trường đó như tác giả |
| `dc.date.issued` / `dc:date` | `published_year`, chỉ gồm năm |
| `dc.type`, `dc.publisher`, `dc.language.iso` | `kind`, `publisher`, `language` |
| `dc.description.abstract` / `dc:description` | `abstract`, ưu tiên tiếng Việt |
| `dc.subject` / `dc:subject` | `instance_subject` |
| `dc:format` | Kiểu tệp của bản đọc |
| `dc:identifier` | Địa chỉ `https://lib.truong.edu.vn/handle/{handle}` đặt **đầu tiên** (`/items/{uuid}` khi chưa có handle), rồi DOI, ISBN, ISSN |

## 8.5. Quyền đọc

LMS gọi ẩn danh nên chỉ biết tệp "mở" hay "hạn chế". Việc xét quyền thật diễn ra ở UniLib khi sinh viên mở liên kết.

| Mức trong UniLib | `canDownload` | Sinh viên bấm trong LMS |
|---|---|---|
| `open`, giấy phép còn hạn, hết embargo, không giới hạn nhóm hay nơi đọc | 1 | Nhận tệp ngay |
| `authenticated`, `read_online`, `controlled_loan`, hoặc `open` còn vướng điều kiện | 0 | Tới `/bitstreams/{uuid}/download`, đăng nhập qua WSO2, vào **trình đọc** của UniLib |
| `closed` | Không liệt kê tệp | Chỉ thấy trang thông tin |

Mức `open` luôn cho tải. Quyền luôn xét như khách ở ngoài thư viện, kể cả khi máy chủ LMS nằm trong mạng thư viện.

```mermaid
sequenceDiagram
  actor S as Sinh viên
  participant L as LMS
  participant U as Cổng UniLib
  participant I as WSO2
  S->>L: Bấm tài liệu trong bài học
  L->>L: Kiểm quyền học bài, ghi xAPI
  L-->>S: Chuyển tới /bitstreams/{uuid}/download
  S->>U: Mở liên kết
  U->>I: Đăng nhập OIDC
  I-->>U: Đã có phiên từ LMS, không hỏi lại
  U->>U: Xét nhóm, học phần, số bản
  U-->>S: Trình đọc, hoặc lý do và cách tiếp cận
```

- **Quyền theo học phần** hoạt động mà không cần LMS gửi gì thêm: UniLib biết sinh viên là ai từ WSO2 và học lớp nào từ Quản lý đào tạo.
- **Đăng nhập một lần** nhờ LMS và UniLib dùng chung WSO2. LMS không chuyển thông tin đăng nhập sang thư viện, nên sinh viên vào LMS bằng tài khoản riêng của LMS thì vẫn phải đăng nhập WSO2 khi mở tài liệu hạn chế.
- Tệp mở gửi kiểu `attachment`: trình duyệt tải về chứ không mở trong thẻ. Muốn đọc ngay thì dùng trình đọc ở trang tài liệu.
- Tên đường dẫn là `download` nhưng kết quả có thể là trình đọc. LMS nên ghi nút là "Mở tài liệu", không phải "Tải về".

Cổng Next.js phục vụ ba đường dẫn tương thích và chuyển tới trang chính tắc: `/handle/{tiền tố}/{hậu tố}`, `/items/{uuid}`, `/bitstreams/{uuid}/download`. Hai đường dẫn đầu trả 301; đường dẫn cuối xét quyền mỗi lần nên không được cache.

## 8.6. OAI-PMH

Cài đủ sáu động từ của chuẩn, vì ngoài LMS còn có các bên khác thu thập.

| Điểm | Cách làm |
|---|---|
| Tài liệu nào | Chỉ tài liệu đã có handle, vì định danh phải cố định. **Trường chưa có tiền tố handle thì OAI-PMH trống** |
| Định danh | `oai:lib.truong.edu.vn:{tiền tố}/{hậu tố}`. Cách dựng `/handle/…` dự phòng của LMS cũng ra đúng trang |
| Thời gian | Granularity `YYYY-MM-DDThh:mm:ssZ`, `from`/`until` tính theo `updated_at` |
| Thứ tự | Tăng dần theo `(updated_at, id)` |
| `resumptionToken` | Chứa vị trí cuối cùng, không lưu trạng thái ở máy chủ, không hết hạn |
| Tài liệu gỡ | `status="deleted"`, giữ vĩnh viễn; chỉ cho tài liệu **từng công bố** (`first_public_at`), bản nháp không bao giờ xuất hiện |
| Set | Mỗi bộ sưu tập một set `col_{uuid}`, thêm set `digital` chỉ gồm tài liệu có bản số |
| Cập nhật | Sửa tác giả, chủ đề, tệp hay quyền đều phải cập nhật `instance.updated_at`, nếu không bên thu thập không thấy thay đổi. CSDL tự làm bằng trigger, `docs/database/verify/` kiểm từng bảng |

**LMS đọc được kho lớn.** Bản đầu của LMS chỉ đọc 50 trang mỗi lần rồi bỏ phần còn lại. Theo tài liệu mới của nhóm LMS, LMS đã lưu `resumptionToken` và lần sau đọc tiếp chỗ dở; số trang mỗi lần chỉnh ở `LIBRARY_OAI_MAX_PAGES`, mỗi trang không quá 20 MB.
Token của UniLib không hết hạn nên cách này chạy được. Cách 1 vẫn là cách chính.

- UniLib dùng trang 1.000 bản ghi, dừng sớm ở 10 MB, để giảm số trang cho mọi bên thu thập.

## 8.7. Vận hành và an toàn

- Mọi yêu cầu của LMS đến từ một vài IP và không đăng nhập, trông giống bot. WAF phải có **hạn mức riêng** cho IP của LMS, đặt trong cấu hình hạ tầng khi có IP. IP này chỉ được gọi nhiều hơn, **không** được thấy nhiều hơn người ẩn danh.
- Kết quả tìm kiếm và thông tin tài liệu cho phép cache 60 giây. Kết quả hỏi quyền và OAI-PMH không cache.
- Yêu cầu từ LMS không chứa thông tin sinh viên. Nhật ký xAPI ở LMS chỉ ghi "đã mở"; UniLib không gửi lịch sử đọc ngược lại.
- Đã đo với 100.000 tài liệu, 30.000 có bản số: đếm và lấy trang cho ô trống dưới 0,2 giây mỗi câu truy vấn, một trang OAI-PMH 1.000 bản ghi khoảng 0,15 giây ở CSDL.
- **Chưa làm:** hạn mức riêng cho IP của LMS; kiểm XML theo XSD của chuẩn; kiểm thử hợp đồng trong CI, tức là chạy bộ đọc `library` của LMS với UniLib bản `staging`, và so cấu trúc trả về với một máy chủ DSpace thật.

## 8.8. Trả lời các câu hỏi của nhóm LMS

| # | Câu hỏi | Trả lời |
|---|---|---|
| 1 | Sản phẩm, phiên bản | UniLib, hệ thống tự xây, đang phát triển. Tương thích phần REST của DSpace 7+ mà LMS dùng |
| 2 | OAI-PMH 2.0 | Có, `oai_dc`, tại `/server/oai/request` |
| 3 | Định danh, `dc:identifier` | `oai:lib…:{tiền tố}/{hậu tố}`; `dc:identifier` đầu tiên là trang tài liệu trên cùng máy với giao diện |
| 4 | `from` theo ngày hay giây | Theo giây, nhận cả dạng ngày |
| 5 | `resumptionToken`, bản ghi đã xoá | Có cả hai |
| 6 | Đăng nhập, IP | Không cần đăng nhập. Cần IP của LMS để cấp hạn mức |
| 7 | Mở từ Internet | Có, cả trang tài liệu và trình đọc |
| 8 | Cách đăng nhập | WSO2 của trường, qua OpenID Connect |
| 9 | API khác | Có REST kiểu DSpace (cách 1) và API riêng `/v1` |

## 8.9. Kết quả xác nhận với nhóm LMS

Nhóm LMS trả lời ngày 22/12/2026, trong bình luận của [tài liệu liên thông](https://claude.ai/artifact/FM4aNoc3Rbwc5pDauebJDF).

| Điểm | Trả lời | Trạng thái |
|---|---|---|
| UUID phiên bản 7 | Được nhận: LMS chỉ kiểm dạng 8-4-4-4-12 hex. LMS cũng dùng UUIDv7 | Đã chốt |
| `dspaceVersion` | Chỉ hiển thị ở trang quản trị, chuỗi bất kỳ | Đã chốt: `UniLib 1.0` |
| Tìm với ô trống | Vẫn gọi, **không gửi** tham số `query` | Đã chốt: trả mọi tài liệu theo trang |
| `resumptionToken` | Lúc đó chưa lưu giữa các lần chạy; tài liệu mới ghi là đã lưu | Đã chốt: LMS dùng cách 1, cách 2 dự phòng |
| WSO2 | LMS đã hỗ trợ OpenID Connect, thử với WSO2 Identity Server 7.1 | Đã chốt: nhà trường dùng WSO2 khi chạy thật |
| IP máy chủ LMS | LMS chưa chạy thật nên chưa có IP | **Chờ nhà trường**, gửi riêng, không ghi vào tài liệu |

Chỉ còn IP máy chủ LMS, cần có trước khi mở kết nối ở môi trường chạy thật; không chặn việc phát triển.
