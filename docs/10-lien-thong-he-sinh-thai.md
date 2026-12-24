# 10. Liên thông hệ sinh thái LMS, thư viện số và hệ thống khác

Tài liệu này là **tư vấn thiết kế liên thông** khi nối UniLib với LMS và các hệ thống quanh nó. Nó dựa trên tài liệu 1 đến 9 của UniLib và trên mã, tài liệu của repo `lms` (đọc ngày 23/12/2026). Chưa chạy thử đầu-cuối giữa hai hệ thống thật; những chỗ chưa kiểm chứng được ghi rõ.

Tài liệu phía LMS tương ứng: [`lms/docs/LIEN-THONG-UNILIB.md`](https://github.com/dinhquyet92/lms/blob/main/docs/LIEN-THONG-UNILIB.md).

## 10.1. Hiện trạng: cái gì đã nối, cái gì còn hở

| Chủ đề | UniLib | LMS | Kết luận |
|---|---|---|---|
| SSO | OIDC với WSO2, nối tài khoản theo **mã sinh viên** | OIDC với WSO2, nối tài khoản theo **email đã xác minh** | Cùng `sub` nhưng hai quy tắc nối khác nhau: cần một hợp đồng claim chung ([10.3](#103-sso)) |
| Đồng bộ người dùng | Kéo từ Quản lý đào tạo, có cầu dao 5% | Chỉ tự tạo khi đăng nhập (JIT), chưa đồng bộ vai trò từ WSO2 | Chưa có đường đồng bộ chung ([10.4](#104-đồng-bộ-người-dùng-và-lớp-học)) |
| Tra cứu chéo | LMS tìm và gắn tài liệu UniLib: làm xong, chưa thử với LMS thật ([tài liệu 8](08-tuong-thich-dspace.md)) | Làm xong | Chiều ngược lại (UniLib thấy khoá học LMS) chưa có ([10.5](#105-tra-cứu-chéo-hai-chiều)) |
| LTI 1.3 | Để giai đoạn 4 | LMS làm **công cụ** (tool) cho Moodle, Canvas; không làm nền tảng (platform) | Chưa cần ở giai đoạn 1; xem điều kiện ở [10.6](#106-lti-13) |
| OAI-PMH | Cung cấp 6 động từ, `oai_dc` | Bộ thu thập đã sửa lưu `resumptionToken` | Dùng được; nên thêm định dạng giàu hơn ([10.7](#107-oai-pmh)) |
| SCORM, cmi5, Common Cartridge | Chưa có | LMS chạy SCORM 1.2/2004, cmi5; nhập xuất CC 1.3 | UniLib chỉ nên **lưu và phân phối** gói, không chạy ([10.8](#108-scorm-cmi5-common-cartridge)) |
| xAPI | Không gửi lịch sử đọc cho LMS | LRS 1.0.3 trong LMS | Giữ nguyên nguyên tắc; thêm đường tổng hợp tuỳ chọn ([10.9](#109-xapi)) |

## 10.2. Nguyên tắc nối

1. **Mỗi loại dữ liệu có đúng một nguồn chuẩn.** Tài khoản: WSO2. Người học, lớp, đăng ký học: Quản lý đào tạo. Biểu ghi thư mục và tệp số: UniLib. Khoá học, bài học, điểm: LMS. Bên khác chỉ giữ bản sao có thể dựng lại.
2. **Chuẩn ở biên, mô hình riêng ở trong.** Mỗi đường nối là một adapter trong module `integration`; đổi bên kia không đụng lõi.
3. **Không nối tài khoản theo thông tin người dùng tự sửa được** (email, tên đăng nhập). Chỉ `sub` và mã định danh do nhà trường cấp.
4. **Quyền do bên giữ tài nguyên quyết định.** LMS không quyết ai đọc được tài liệu; UniLib không quyết ai học được bài.
5. **Không gửi dữ liệu cá nhân khi không cần.** Bên nhận lấy chi tiết bằng quyền của chính mình.
6. **Mọi đường nối có kiểm thử hợp đồng trong CI** và có lối thoát khi bên kia hỏng ([tài liệu 4, mục 4.7](04-tich-hop.md#47-khi-hệ-thống-ngoài-hỏng)).

```mermaid
flowchart LR
  sis[Quản lý đào tạo] -- người, lớp, đăng ký --> wso2[WSO2]
  sis -- API, webhook --> unilib[UniLib]
  wso2 -- OIDC --> unilib
  wso2 -- OIDC --> lms[LMS]
  lms -- REST kiểu DSpace --> unilib
  unilib -- webhook readinglist --> lms
  lms -. OAI-PMH danh mục khoá học .-> unilib
  unilib -- OAI-PMH --> ext[Thư viện khác, OpenAIRE, CORE]
```

## 10.3. SSO

Đã có: cả hai dùng OIDC Authorization Code + PKCE với WSO2, back-channel logout, xác thực hai lớp qua `acr`/`amr` cho phần quản trị.

**Việc cần chốt: hợp đồng claim chung.** Hai hệ thống nên đọc cùng một bộ claim từ WSO2, ghi vào một trang cấu hình duy nhất.

| Claim | Dùng cho | Quy tắc |
|---|---|---|
| `sub` | Khoá nối tài khoản ở cả hai bên | Giữ mặc định là user ID của WSO2; không đổi |
| `student_code` (tên claim do nhà trường đặt) | UniLib nối với hồ sơ đào tạo; LMS hiển thị và đối chiếu | Người dùng không được tự sửa; thiếu thì vào quyền khách |
| `email`, `email_verified` | Hiển thị, thông báo | Không dùng để nối tài khoản trong UniLib |
| `amr`, `acr` | Hai lớp cho quản trị | Mỗi bên tự kiểm; không tin cấu hình phía WSO2 |

Điểm cần xử lý ở phía LMS: LMS hiện gắn tài khoản có sẵn theo **email đã xác minh** ở lần đăng nhập SSO đầu tiên. Trong môi trường mà quản trị WSO2 tạo người dùng và khoá email, cách này an toàn; nhưng nên thêm tuỳ chọn gắn theo `student_code` để hai bên cùng một cách định danh. Kiến nghị này ghi ở tài liệu phía LMS.

**Máy với máy.** LMS gọi UniLib ẩn danh (bốn địa chỉ DSpace), nên chưa cần token. Khi có API cần quyền (ví dụ nhận webhook `readinglist.updated`, hoặc UniLib hỏi danh mục khoá học riêng tư), dùng OAuth 2.0 client credentials với `private_key_jwt` đã nêu ở [mục 4.5](04-tich-hop.md#45-api-công-khai), scope hẹp. Không chia sẻ `client_secret` của ứng dụng đăng nhập cho việc này.

**Thử ở giai đoạn 0** (ngoài hai điểm đã nêu ở mục 4.2): khi khoá tài khoản trên WSO2, back-channel logout có đến cả UniLib lẫn LMS không và trong bao lâu; token của hai ứng dụng có cùng thời hạn không.

## 10.4. Đồng bộ người dùng và lớp học

Phân tầng nguồn:

```text
Quản lý đào tạo ──► WSO2 (tài khoản, nhóm)         ← hai bên SSO đọc ở lúc đăng nhập
        │
        └────────► UniLib (người, lớp học phần, đăng ký, API + webhook)
                   LMS: chưa nhận trực tiếp; vai trò do LMS tự cấp
```

| Việc | Đề xuất | Giai đoạn |
|---|---|---|
| Tài khoản học viên trong LMS | Tiếp tục tự tạo khi đăng nhập SSO (`OIDC_JIT=on`). Không cần đồng bộ trước | Có sẵn |
| Vai trò giảng viên, quản trị trong LMS | Ánh xạ **nhóm WSO2** sang vai trò LMS qua claim `groups`. LMS hiện cấp tay | LMS làm sau |
| Gỡ quyền khi nghỉ học, nghỉ việc | WSO2 khoá tài khoản, back-channel logout kết thúc phiên; LMS đặt cờ ngừng khi lần đăng nhập sau bị từ chối | Có sẵn một phần |
| Danh sách lớp trong LMS | Nếu cần, chọn một: (a) LTI NRPS khi LMS chạy dưới Moodle/Canvas; (b) SCIM 2.0 do WSO2 đẩy; (c) OneRoster 1.2 do Quản lý đào tạo cung cấp. **Chưa chọn vội**: tới khi LMS có nhu cầu thật | 3 |
| UniLib biết sinh viên học lớp nào | Đã có: kéo từ Quản lý đào tạo, không từ LMS | 1–2 |

Lý do không để UniLib kéo danh sách lớp từ LMS: hai nguồn cùng nói về đăng ký học thì sớm muộn sẽ lệch nhau. Nếu LMS cần biết ai đã vào lớp, cho LMS đọc từ nguồn chuẩn.

**Cầu dao.** Quy tắc "dừng nếu một lần đồng bộ định khoá quá 5%" ([mục 4.4](04-tich-hop.md#44-quản-lý-đào-tạo)) áp dụng cho mọi đường đồng bộ, kể cả SCIM hay OneRoster sau này.

**Đối soát.** Mỗi tuần chạy một báo cáo: số người có `sub` trong UniLib nhưng không có tài khoản LMS, và ngược lại. Chỉ để phát hiện lệch, không tự sửa.

## 10.5. Tra cứu chéo hai chiều

**LMS tìm tài liệu UniLib: đã chốt**, qua giao diện tương thích DSpace ([tài liệu 8](08-tuong-thich-dspace.md)). Thêm hai đề xuất:

1. **Tài liệu khám phá được** `GET /.well-known/unilib` trả JSON: tên thư viện, phiên bản API, địa chỉ từng giao diện (`dspace`, `oai`, `api`, `ui`), các định dạng OAI hỗ trợ. LMS và hệ thống khác tự cấu hình từ một địa chỉ, giảm lỗi gõ sai tên miền hay thiếu `/server` (lỗi thường gặp đã ghi ở hướng dẫn LMS).
2. **Danh mục bài đọc theo khoá học đẩy sang LMS** bằng webhook `readinglist.updated` (đã có trong [mục 4.6](04-tich-hop.md#46-sự-kiện-và-webhook)). Payload chỉ chứa mã học phần và mã tài liệu; LMS lấy chi tiết qua giao diện DSpace. LMS có thể gợi ý "thư viện đề xuất tài liệu cho khoá này" cho giảng viên duyệt, không tự gắn.

**UniLib thấy khoá học LMS: chiều chưa có.** Mục tiêu: sinh viên tìm "Python" trên UniLib thấy cả sách, luận văn **và** khoá học mở của LMS. Làm theo cách sau, vì UniLib vốn đã thu thập được:

- LMS mở một điểm OAI-PMH chỉ cho **khoá công khai** (`oai_dc`, set theo lĩnh vực). LMS đã có JSON-LD `Course` và sitemap, nên dữ liệu có sẵn.
- UniLib thu thập về như một bộ sưu tập ngoài `lms-courses`, loại `learning_resource`, đánh dấu rõ là nội dung ngoài, bấm vào mở trang khoá học trên LMS.
- Khoá riêng tư, khoá trả phí không đưa vào. Khoá trả phí chỉ hiện khi nhà trường cho phép.
- Không hợp nhất vào mô hình mượn trả: đây là bản ghi thư mục không có `item`.

Cần thêm vào UniLib: giá trị `learning_resource` trong ràng buộc `catalog.instance.kind` và cờ `source` (`local`, `harvested`). Bản ghi thu thập **không** vào OAI-PMH đầu ra của UniLib, tránh vòng lặp thu thập lẫn nhau.

## 10.6. LTI 1.3

Hiện trạng: LMS đóng vai **công cụ** (nhúng khoá học vào Moodle, Canvas). Không có vai trò nền tảng, nên UniLib không thể gắn vào LMS qua LTI, và cũng không cần: đường DSpace đã đủ.

Khi nào UniLib cần là **công cụ LTI**: khi nhà trường dùng thêm Moodle/Canvas/Blackboard và muốn giảng viên chọn tài liệu thư viện ngay trong đó (Deep Linking 2.0) và ghi nhận đã đọc (AGS). Khi đó:

| Việc | Chỉ định |
|---|---|
| Khoá nối tài khoản | `(iss, sub)` của nền tảng, **không** theo email. LMS đã làm đúng như vậy: người học LTI có tài khoản riêng theo (nền tảng, sub) |
| Khoá lớp học | `course.section.lti_context` = `{iss}|{deployment_id}|{context_id}` đã có sẵn trong lược đồ |
| Kiểm tra token | JWKS của nền tảng, `iss`, `aud`, `nonce`, `deployment_id`; `state` và `nonce` dùng một lần, lưu Valkey |
| Cookie bên thứ ba | Trình duyệt chặn cookie trong iframe. Dùng LTI Platform Storage hoặc mở cửa sổ mới; không giả định cookie |
| Deep Linking trả về | `ltiResourceLink` trỏ tới `/bitstreams/{uuid}/download` hoặc `/items/{uuid}`, **không** tới `file.id` |

Làm ở giai đoạn 4 như [tài liệu 4](04-tich-hop.md#43-lms) đã nêu; không đưa lên sớm hơn.

## 10.7. OAI-PMH

Đã đúng: sáu động từ, `resumptionToken` không lưu trạng thái, tài liệu gỡ giữ `deleted`, set theo bộ sưu tập, sắp theo `(updated_at, id)`.

Đề xuất bổ sung, ưu tiên cho kho nội sinh (luận văn, bài báo) để vào OpenAIRE và CORE:

| Việc | Lý do |
|---|---|
| **Đã làm.** `Identify`: `deletedRecord=persistent`, `granularity=YYYY-MM-DDThh:mm:ssZ`, `earliestDatestamp` thật | Bên thu thập dựa vào để thu thập gia tăng |
| Thêm định dạng `oai_datacite` hoặc `oai_openaire` cho luận văn, bài báo, dữ liệu | `oai_dc` không mang ORCID, DOI, giấy phép, tình trạng embargo; OpenAIRE khuyến nghị hướng dẫn riêng cho kho văn liệu |
| Trường `dc:rights` bằng URI chuẩn: giấy phép Creative Commons hoặc RightsStatements.org; tình trạng truy cập theo từ vựng `info:eu-repo/semantics/openAccess`, `embargoedAccess`, `restrictedAccess`, `closedAccess` | Máy đọc được, và khớp cột `access.licence` |
| `dc:type` theo từ vựng COAR Resource Types (ví dụ `master thesis`, `journal article`) | Khớp nhau giữa các kho; ánh xạ từ `instance.kind` bằng một bảng cố định |
| `dc:identifier` đầu tiên là liên kết tới trang tài liệu (đã làm) | LMS dùng để dựng liên kết |
| Chỉ phát hành `public`; **không** đưa tệp hạn chế vào `dc:identifier` | Tránh lộ URL tệp |

Sao chép nhật ký: kiểm thử hợp đồng trong CI chạy bộ thu thập của LMS (có sửa `resumptionToken`) với UniLib `staging`, nhập hàng loạt quá 50 trang để chứng minh phần sửa.

## 10.8. SCORM, cmi5, Common Cartridge

Phân vai: **LMS chạy** gói học tập; **UniLib lưu và phân phối** chúng như tài liệu số. UniLib không phát SCORM trong trình đọc, vì gói SCORM là mã chạy được, mà [tài liệu 5](05-bao-mat.md) coi tệp người ngoài nộp là đầu vào nguy hiểm.

| Mục | Đề xuất |
|---|---|
| Loại tài liệu | `learning_object` (đã có trong `instance.kind`). Tệp gói có `role = 'package'`, không có `reading` |
| Nộp vào kho | Quy trình nộp có bước kiểm tra như tệp thường: quét virus, chặn zip-slip, giới hạn số tệp và tỉ lệ nén. Xử lý trong container cách ly như [mục 1.4](01-kien-truc.md#14-sơ-đồ-hệ-thống) |
| Siêu dữ liệu gói | Đọc `imsmanifest.xml` (SCORM, CC) hoặc `cmi5.xml`; điền loại gói và phiên bản vào `extra` |
| Cách LMS lấy | Giao diện DSpace trả bitstream `.zip` với quyền như mọi tệp. Thêm nút trong LMS: "Nhập gói từ thư viện" gọi `bitstreams/{uuid}/content` rồi dùng đường nhập gói sẵn có. LMS cần thêm phần này |
| Common Cartridge | LMS xuất CC 1.3 nhưng **chưa mang tài liệu thư viện**. Đề xuất: ghi mỗi tài liệu thành `webLink` tới `/handle/{tiền tố}/{hậu tố}`, không chép tệp, để quyền vẫn do UniLib giữ |
| Quyền | Gói trả phí hay có bản quyền: đặt `access.policy` thông thường. Nhập vào LMS chép nội dung ra khỏi UniLib; cần ghi trong giấy phép (`access.licence`) việc có cho phép chép hay không |

Chưa kiểm chứng: UniLib mới có loại tài liệu `learning_object`, **chưa có mã nhận, kiểm tra và phát gói học tập**, nên chưa thử luồng này. LMS cũng chưa thử với bộ gói thật từ Moodle hay Articulate.

## 10.9. xAPI

Nguyên tắc giữ: UniLib **không** gửi lịch sử đọc của từng sinh viên về LMS ([mục 8.7](08-tuong-thich-dspace.md#87-vận-hành-và-an-toàn)). LMS đã ghi `experienced` khi sinh viên bấm mở tài liệu; thế là đủ cho bài học.

Tuỳ chọn cho giai đoạn sau, nếu nhà trường muốn phân tích học tập: UniLib gửi statement tổng hợp (không theo cá nhân) hoặc theo cá nhân **chỉ khi người học đồng ý**, tới LRS chung bằng khoá riêng của UniLib, với activity ID là handle. Không dùng cho xếp hạng sinh viên.

## 10.10. Đề xuất cho UniLib riêng phần liên thông

Kiến trúc trong của UniLib (cấu trúc dự án, mô hình dữ liệu, chuẩn metadata) được tư vấn ở thread riêng. Ở đây chỉ giữ những điểm **liên thông đòi hỏi** từ UniLib:

| Điểm | Đòi hỏi |
|---|---|
| Tài liệu khám phá | `GET /.well-known/unilib` ([mục 10.5](#105-tra-cứu-chéo-hai-chiều)). **Đã làm**: liệt kê giao diện đã cài, gồm `dspace` và `oai` kèm địa chỉ đầy đủ khi trường đã khai tên miền kho |
| Kiểm thử hợp đồng | Bộ ví dụ yêu cầu và phản hồi cho bốn địa chỉ DSpace đặt trong `packages/contracts`, chạy ở CI của cả hai bên; hợp đồng ở tài liệu 8 hiện chỉ là văn bản |
| `catalog.instance.kind` | **Đã thêm** `learning_object` ("Học liệu điện tử", [10.8](#108-scorm-cmi5-common-cartridge)) và `learning_resource` ("Khoá học trực tuyến", [10.5](#105-tra-cứu-chéo-hai-chiều)): có trong biểu mẫu biên mục, MARC và nhóm lọc riêng `kind=learning`. MARC ghi cả hai là tệp máy tính, nên xuất rồi nhập lại sẽ thành "Dữ liệu". Còn cần cờ nguồn `local`/`harvested` |
| `instance.updated_at` | Mọi thay đổi ảnh hưởng đầu ra OAI hay REST phải chạm cột này, nếu không bên thu thập không thấy thay đổi. **Đã làm** bằng trigger |
| Sự kiện | JSON Schema cho từng sự kiện, `dataschema` trong CloudEvents, đổi phá vỡ thì tăng `.v2` |
| Nhiều trường | Tài liệu khám phá và webhook mang `tenant` rõ ràng; kiểm thử: LMS trường A không nhận tài liệu của trường B |
| Định danh bền | Tiền tố handle trong ví dụ là giả; cần tiền tố hoặc DOI thật trước khi công bố địa chỉ nào ra ngoài. Chưa kiểm chứng thủ tục, phí |

## 10.11. Lộ trình đề xuất

| Giai đoạn | Việc liên thông | Điều kiện qua |
|---|---|---|
| 0 | Chốt hợp đồng claim; thử khoá tài khoản trên WSO2 và `prompt=login`; có IP LMS; dựng `packages/metadata` và bộ biểu ghi mẫu; tài liệu khám phá | Bộ kiểm thử hợp đồng chạy được với LMS ở `staging` |
| 1 | SSO, giao diện DSpace, OAI-PMH `oai_dc`, webhook `readinglist.updated` | LMS mở tài liệu UniLib, đăng nhập một lần, quyền đúng |
| 2 | Định dạng OAI-PMH giàu (DataCite/OpenAIRE); danh mục khoá học LMS vào UniLib; nhập xuất gói học tập | Thu thập hàng loạt hơn 50 trang không sót; khoá công khai tìm được trên UniLib |
| 3 | Đồng bộ vai trò từ nhóm WSO2 sang LMS; SCIM hoặc OneRoster nếu LMS cần | Báo cáo đối soát tuần không lệch quá ngưỡng |
| 4 | UniLib làm công cụ LTI 1.3; xAPI tổng hợp | Có nền tảng LMS thứ hai thật sự dùng |

## 10.12. Câu hỏi cần nhà trường trả lời

1. Tên claim mã sinh viên/cán bộ trong WSO2 là gì, và ai có quyền sửa nó?
2. Quản lý đào tạo có sẵn API (mục 4.4) hay phải dùng CSV/SFTP tạm?
3. Nhà trường có dùng Moodle, Canvas hay LMS thương mại nào khác ngoài LMS này không? Nếu không, LTI giữ ở giai đoạn 4.
4. Khoá học LMS nào được phép hiện trên tìm kiếm của thư viện (chỉ khoá miễn phí, hay cả khoá trả phí)?
5. Tiền tố handle hay DOI thật: ai đứng tên đăng ký?
6. Gói SCORM có bản quyền: nhà trường có cho phép nhập từ thư viện vào LMS và chép tệp ra không?

## Nguồn

Các chuẩn nêu trên là tài liệu công khai: OpenID Connect Core 1.0 và Back-Channel Logout 1.0; IMS LTI 1.3 và LTI Advantage (Deep Linking 2.0, AGS, NRPS); OAI-PMH 2.0; DataCite Metadata Schema; OpenAIRE Guidelines for Literature Repositories; COAR Resource Types; IFLA LRM; SCORM, cmi5, IMS Common Cartridge 1.3; xAPI 1.0.3; SCIM 2.0 (RFC 7643, 7644); OneRoster 1.2; CloudEvents 1.0; RFC 9457. Phiên bản chính xác và quy định hiện hành cần đối chiếu với văn bản gốc trước khi triển khai; tôi không tra lại từng chuẩn trong lần soạn này.
