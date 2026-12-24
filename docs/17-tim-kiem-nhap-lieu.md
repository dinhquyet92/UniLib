# 17. Tiện ích tìm kiếm và nhập liệu

Đặc tả cho việc 4 của [mục 12.2](12-tien-do.md#122-chưa-làm-theo-thứ-tự-đề-xuất): gợi ý khi gõ, lọc theo khoa, trích dẫn, nhập hàng loạt
Excel/CSV kèm ZIP, màn hình chỉnh nhận diện; thêm màn hình bộ sưu tập và sửa bảng bản in trên điện thoại.
Giao diện theo phong cách A ([mục 9.4](09-nhieu-truong.md#94-nhận-diện-thương-hiệu)). Các chỗ ghi **Giả định** là mặc định tự chọn khi
chưa có câu trả lời của nhà trường; đổi được mà không phải sửa lược đồ.

| Phần | Ai dùng | Vai trò cần | Ở đâu |
|---|---|---|---|
| Gợi ý khi gõ | Mọi người | Không | Ô tìm của cổng bạn đọc |
| Lọc theo khoa | Mọi người | Không | Trang kết quả tìm |
| Trích dẫn | Mọi người | Không | Trang tài liệu |
| Danh mục khoa | Quản trị trường | `tenant_admin` | Ứng dụng thủ thư > Cấu hình > Khoa |
| Nhận diện | Quản trị trường | `tenant_admin` | Ứng dụng thủ thư > Cấu hình > Nhận diện |
| Khoa, bộ sưu tập của một biểu ghi | Biên mục viên | `cataloger` | Trang sửa biểu ghi |
| Bộ sưu tập | Biên mục viên toàn trường | `cataloger` không gắn cơ sở | Ứng dụng thủ thư > Bộ sưu tập |
| Nhập hàng loạt | Biên mục viên toàn trường | `cataloger` không gắn cơ sở | Ứng dụng thủ thư > Nhập bảng tính |

`tenant_admin` không kèm quyền xem biểu ghi hay bạn đọc ([mục 9.5](09-nhieu-truong.md#95-ai-quản-lý)); `cataloger` không sửa được nhận diện.
Mọi endpoint dưới đây khai `@Access`; trường luôn suy ra từ tên miền.

## 17.1. Gợi ý khi gõ

**Quy trình.** Bạn đọc gõ từ hai ký tự trở lên vào ô tìm. Sau 150 ms không gõ thêm, cổng hỏi gợi ý; câu cũ chưa về thì huỷ. Danh sách hiện
dưới ô, tối đa 6 tài liệu: nhan đề, tác giả đầu, năm. Chọn một dòng là mở trang tài liệu; Enter khi chưa chọn dòng nào là tìm như cũ.

- Khớp tiền tố của từ cuối và đủ các từ trước, có và không dấu: `giao tr` ra "Giáo trình …". Gõ đúng ISBN, DOI thì tài liệu đó lên đầu.
- Chỉ tài liệu đã công bố. Chỉ mục trả mã, nội dung đọc lại từ PostgreSQL như tìm kiếm thường.
- Khi OpenSearch hỏng: tìm theo đầu nhan đề trong PostgreSQL (`title_key LIKE 'giao trinh%'`, dùng chỉ mục sẵn có), thời hạn 1 giây.

**Bàn phím và trình đọc màn hình** (mẫu combobox của WAI-ARIA): ô có `role="combobox"`, `aria-expanded`, `aria-controls`;
mũi tên lên xuống chọn dòng (`aria-activedescendant`), Esc đóng, Tab rời ô thì đóng. Số gợi ý được đọc qua vùng `aria-live="polite"`.
Không có JavaScript thì ô tìm chạy như trước.

**API.** `GET /v1/search/suggest?q=giao+tr` (`public`) → `{ "suggestions": [{ "id", "title", "authors": [..≤2], "year", "kind" }] }`.
`q` dưới 2 hoặc trên 100 ký tự: trả danh sách rỗng, không báo lỗi. Cổng web gọi qua `GET /api/goi-y?q=`, cache riêng 60 giây.

**Lỗi.** Quá tải hay hỏng: cổng ẩn danh sách, ô tìm vẫn dùng được.

**Nghiệm thu.** `giao tr` ra "Giáo trình …" đầu danh sách; gõ không dấu ra tài liệu có dấu; ISBN đúng lên đầu; tài liệu nháp, đã gỡ và của
trường khác không bao giờ hiện; OpenSearch tắt vẫn có gợi ý theo đầu nhan đề; chọn bằng bàn phím mở đúng trang.

## 17.2. Lọc theo khoa

**Dữ liệu.** Bảng mới `iam.org_unit (tenant_id, code, name, active, position)`: danh mục khoa, viện của trường. `iam.affiliation.org_unit`
và `course.course.org_unit` vốn đã là mã khoa dạng chữ, nên dùng chung mã này. Biểu ghi có cột mới `catalog.instance.org_unit`, khoá ngoại
`(tenant_id, org_unit)` tới danh mục.

**Giả định.** Mỗi tài liệu thuộc **tối đa một** khoa: khoa của khoá luận, luận văn, hoặc khoa biên soạn giáo trình. Sách mua về thường để
trống. Danh mục khoa do quản trị trường nhập tay; khi có API của Quản lý đào tạo thì đồng bộ vào cùng bảng theo mã.

**Quy trình.**

1. Quản trị trường thêm khoa (mã, tên tiếng Việt, tên tiếng Anh nếu có, thứ tự). Mã không đổi được sau khi tạo, vì nơi khác đã dùng.
   Khoa không còn dùng thì bấm "Ngừng dùng": tài liệu cũ vẫn giữ khoa và vẫn lọc được, nhưng không chọn được cho biểu ghi mới.
2. Biên mục viên chọn khoa trong trang sửa biểu ghi, hoặc ghi cột `khoa` khi nhập bảng tính.
3. Bạn đọc thấy nhóm "Khoa" trong bộ lọc, có số tài liệu bên cạnh mỗi khoa; chọn nhiều khoa là lấy hợp. Trang tài liệu hiện tên khoa.

**API.**

| Endpoint | Quyền | Ghi chú |
|---|---|---|
| `GET /v1/search?unit=CNTT&unit=KT` | `public` | Lặp lại được, tối đa 10. Kết quả có `facets.units: [{ key, label, count }]` |
| `GET /v1/settings/org-units` | `tenant_admin` | Cả khoa đã ngừng dùng |
| `POST /v1/settings/org-units` | `tenant_admin` | `{ code, name: { vi, en }, position }` |
| `PUT /v1/settings/org-units/:code` | `tenant_admin` | `{ name, position, active }` |
| `GET /v1/cataloging/org-units` | `cataloger` | Chỉ khoa đang dùng, để chọn |

Mã khoa: 1 đến 30 ký tự chữ không dấu, số, `.`, `_`, `-`. Trùng mã: 409 kèm lời báo. Mọi thay đổi ghi nhật ký `iam.org_unit.*`.

**Chỉ mục.** Thêm trường `orgUnit` (keyword) và tăng `INDEX_SCHEMA` lên 3: worker tự dựng lại chỉ mục bên cạnh rồi chuyển alias, bạn đọc
không bị gián đoạn. Đổi tên khoa không cần lập chỉ mục lại, vì chỉ mục chỉ giữ mã.

**Nghiệm thu.** Lọc một khoa chỉ ra tài liệu của khoa đó; số đếm theo khoa tính theo các bộ lọc khác; trường B không thấy khoa hay tài liệu
của trường A dù cùng mã; khoa ngừng dùng không chọn được nhưng vẫn lọc được.

## 17.3. Trích dẫn

**Quy trình.** Trang tài liệu có khung "Trích dẫn": câu trích dẫn APA 7 hiện sẵn, nút "Chép", và hai nút "Tải BibTeX", "Tải RIS".
Tệp RIS mở thẳng bằng Zotero, EndNote, Mendeley. Zotero còn tự đọc các thẻ `citation_*` sẵn có trong trang.

**API.** `GET /v1/instances/:id/cite` (`public`, chỉ tài liệu đã công bố) →
`{ "apa": [{ "text", "italic" }], "bibtex": "…", "ris": "…" }`. Cổng web phát tệp qua `GET /api/trich-dan/:id?dinh-dang=bibtex|ris`
với `content-disposition: attachment`.

**Cách dựng.**

| | APA 7 | BibTeX | RIS |
|---|---|---|---|
| Sách, giáo trình | Tác giả. (Năm). *Nhan đề: Phụ đề*. NXB. DOI hoặc liên kết | `@book` | `TY  - BOOK` |
| Luận văn, khoá luận | Tác giả. (Năm). *Nhan đề* [Luận văn, Tên trường]. Liên kết | `@thesis`, `type`, `school` | `TY  - THES` |
| Bài báo | Tác giả. (Năm). Nhan đề. NXB. DOI | `@article` | `TY  - JOUR` |
| Còn lại | Như sách | `@misc` | `GEN`, `DATA`, `MAP`, `SOUND`, `VIDEO` |

- **Tên người.** Tên ghi theo kiểu MARC "Họ, Tên" thì APA viết "Họ, T. Đ."; tên viết liền không dấu phẩy ("Nguyễn Văn An") thì giữ
  nguyên cả tên, vì không đoán được đâu là họ. BibTeX bọc tên viết liền trong `{…}` để không bị tách sai họ.
- **Liên kết.** DOI trước (`https://doi.org/…`), rồi handle (`https://hdl.handle.net/…`), cuối cùng là trang tài liệu trên cổng của trường.
- **Năm không có:** APA ghi `(n.d.)`, BibTeX và RIS bỏ trường năm.
- Hai tác giả trở lên nối bằng ", &"; quá 20 tác giả thì lấy 19 người đầu, "…", rồi người cuối, như APA 7.
- Nhan đề giữ nguyên chữ hoa, chữ thường của biểu ghi.

**Giả định.** Chưa có cấp bậc của luận văn (thạc sĩ, tiến sĩ) và tên tạp chí, số, trang của bài báo trong biểu mẫu biên mục, nên APA ghi
chung "[Luận văn, …]" và chưa có phần tạp chí. Khi biểu mẫu có các trường này thì chỉ sửa `citation.ts`. MLA, Chicago, IEEE ở
[mục 2.2](02-chuc-nang.md#22-cổng-bạn-đọc) làm sau.

**Nghiệm thu.** Bộ mẫu trong bài thử khớp từng ký tự cho sách, luận văn, bài báo, nhiều tác giả, không năm, tên có dấu phẩy và không;
BibTeX thoát được `{ } & % $ # _`; RIS mỗi dòng đúng dạng `XX  - …` và kết thúc bằng `ER  - `; tài liệu chưa công bố trả 404.

## 17.4. Nhập hàng loạt Excel/CSV kèm ZIP

**Quy trình** (giống nhập MARC: xem trước, chọn, nhập):

1. Biên mục viên tải tệp mẫu (`.xlsx` hoặc `.csv`), điền mỗi tài liệu một dòng.
2. Chọn bảng tính và, nếu có bản số, một tệp ZIP chứa các PDF. Bấm "Xem trước".
3. Máy chủ đọc bảng tính và kiểm từng dòng; trình duyệt đọc danh sách tệp trong ZIP và đối chiếu cột `tep`. Màn hình báo theo dòng:
   sẽ nhập, nghi trùng, đã nhập lần trước, lỗi; mỗi dòng có lý do. Tệp trong ZIP mà không dòng nào dùng thì liệt kê riêng.
4. Thủ thư bỏ chọn dòng nghi trùng nếu cần, rồi bấm "Nhập". Biểu ghi vào ở dạng **nháp**, mỗi dòng một giao dịch.
5. Trình duyệt tải từng PDF trong ZIP vào đúng biểu ghi qua đường tải tệp sẵn có (gửi từng phần, quét virus). Quyền đọc mặc định
   là **chưa cho ai đọc**; thủ thư đặt quyền sau ở từng biểu ghi.
6. Đứt mạng hay đóng trang giữa chừng: chọn lại đúng hai tệp và nhập lại. Dòng đã nhập không nhập lần hai; biểu ghi đã có tệp không
   tải lại, chỉ tải những tệp còn thiếu.

ZIP không gửi nguyên khối lên máy chủ: trình duyệt mở ZIP tại chỗ và gửi từng PDF, nên không vướng trần 10 MB của một yêu cầu, và mỗi PDF
vẫn qua đủ các bước kiểm của [bản đọc online](02-chuc-nang.md#bản-đọc-online-phần-đã-làm).

**Cột** (tên cột không phân biệt hoa thường, có dấu hay không; cột lạ được báo nhưng không chặn):

| Cột | Bắt buộc | Nội dung |
|---|---|---|
| `nhan_de` | Có | Nhan đề |
| `phu_de` | | Phụ đề |
| `loai` | | `sách`, `giáo trình`, `luận văn`, `khoá luận`, `bài báo`, `tạp chí`, `dữ liệu`, `âm thanh`, `video`, `bản đồ`, `học liệu`, `khác`, hoặc mã như `book`. Trống: `sách` |
| `tac_gia`, `nguoi_huong_dan`, `chu_bien` | | Nhiều người cách nhau bằng `;` |
| `nam` | | Bốn chữ số |
| `ngon_ngu` | | `vi`, `en`, … hoặc "Tiếng Việt", "Tiếng Anh". Trống: `vi` |
| `nha_xuat_ban` | | |
| `isbn`, `issn`, `doi` | | Nhiều số cách nhau bằng `;`, kiểm chữ số kiểm tra như biểu mẫu |
| `chu_de` | | Cách nhau bằng `;` |
| `tom_tat`, `tom_tat_en` | | Tóm tắt tiếng Việt, tiếng Anh |
| `khoa` | | Mã khoa hoặc đúng tên khoa trong danh mục |
| `bo_suu_tap` | | Mã bộ sưu tập, cách nhau bằng `;` |
| `tep` | | Tên PDF trong ZIP, được kèm thư mục: `2024/le-van-a.pdf` |
| `ten_ban_doc` | | Tên bản đọc hiện cho bạn đọc. Trống: "Toàn văn" |

**Giới hạn.** Bảng tính tối đa 10 MB và 1.000 dòng dữ liệu; chỉ trang tính đầu của `.xlsx`; CSV phải là UTF-8 (có BOM hay không đều được),
dấu phân cách `,`, `;` hoặc tab tự nhận ra. `.xls` cũ, CSV bảng mã khác, ô trong `.xlsx` giải nén quá 50 MB: báo lỗi cả tệp. Mỗi PDF tối đa
200 MB như tải lẻ. ZIP có mật khẩu hoặc nén kiểu khác ngoài "deflate" và "store": báo không đọc được.

**API** (`cataloger` toàn trường, giống quy tắc tải tài liệu số):

| Endpoint | Ghi chú |
|---|---|
| `GET /v1/cataloging/sheet-imports/template?format=xlsx\|csv` | Tệp mẫu có dòng tiêu đề và hai dòng ví dụ |
| `POST /v1/cataloging/sheet-imports/preview?name=` | Thân là nguyên tệp. Trả `digest` và từng dòng như nhập MARC, thêm `file`, `unit`, `collections` |
| `POST /v1/cataloging/sheet-imports?digest=&name=&numbers=` | Gửi lại đúng tệp. Trả `importId` và `records: [{ number, id, file, hasFile }]` cho mọi dòng đã chọn, kể cả dòng đã nhập từ trước |
| `POST /v1/cataloging/imports/:id/undo` | Dùng chung với nhập MARC |

Mỗi dòng có khoá băm từ nội dung đã chuẩn hoá (`import_key`), nên gửi lại cùng dòng không tạo bản trùng. Lần nhập ghi vào
`catalog.marc_import` với cột mới `format = 'sheet'`.

**Hoàn tác.** Như nhập MARC: xoá những bản nháp chưa ai sửa, công bố hay thêm bản in. Biểu ghi đã được gắn tệp số thì **giữ lại**
và được đếm vào "giữ lại" thay vì làm hỏng cả lần hoàn tác; thủ thư ngừng cho đọc ở từng biểu ghi nếu cần.

**Lỗi theo dòng** (ghi tên cột): thiếu nhan đề; năm sai; loại, ngôn ngữ lạ; ISBN, ISSN, DOI sai chữ số kiểm tra; khoa hay bộ sưu tập không có
trong danh mục; tên tệp không phải `.pdf`; ô dài quá giới hạn của biểu mẫu. **Cảnh báo**: nghi trùng với danh mục hoặc dòng trước
(cùng ISBN, hoặc cùng nhan đề, năm, tác giả đầu); hai dòng cùng một tệp; cột không dùng.

**Nghiệm thu.** Bài thử với tệp `.xlsx` tạo bằng LibreOffice và tệp CSV dấu `;`; dòng lỗi không vào; gửi lại không trùng; tệp sửa sau khi xem
trước bị từ chối; người phụ trách một cơ sở và trường khác bị từ chối; trình duyệt thật nhập bảng tính kèm ZIP hai PDF, PDF vào đúng biểu ghi.

## 17.5. Nhận diện trường

Theo [mục 9.4](09-nhieu-truong.md#94-nhận-diện-thương-hiệu), lược đồ `platform.brand` đã có sẵn, nay thêm API và màn hình.

**Màn hình.** Bên trái là biểu mẫu: tên trường, tên thư viện (Việt, Anh), màu chính, màu nhấn (ô chọn màu và ô gõ `#rrggbb`), kiểu chữ
tiêu đề (có chân, không chân), góc (vuông, bo nhẹ, tròn), liên hệ ở chân trang (địa chỉ, điện thoại, email, trang web). Bên phải là
**xem thử** đầu trang cổng bạn đọc và một thẻ kết quả, đổi ngay khi gõ. Dưới màu có dòng tương phản, ví dụ "Chữ trắng trên màu chính:
7,9 : 1, đạt" hoặc "3,1 : 1, cần từ 4,5 : 1 để công bố". Dưới cùng là lịch sử các phiên bản, có nút "Dùng lại bản này".

**Quy trình.**

1. "Sửa": nếu chưa có bản nháp thì tạo nháp chép từ bản đang dùng. Lưu nháp bao nhiêu lần cũng được, bạn đọc chưa thấy gì.
2. "Công bố": nháp thành bản đang dùng, bản cũ thành `archived`. Màu không đủ tương phản thì nút bị khoá và API cũng từ chối
   (ràng buộc `brand_readable` trong CSDL).
3. "Dùng lại bản này" ở một bản cũ: bản đó thành bản đang dùng ngay. Không tạo bản sao, nên lịch sử vẫn đúng thứ tự công bố.
4. "Bỏ nháp": xoá bản nháp.

Cổng bạn đọc và ứng dụng thủ thư đọc bản đang dùng ở mỗi lần dựng trang, nên công bố có hiệu lực ở lần mở trang kế tiếp.

**API** (`tenant_admin`):

| Endpoint | Ghi chú |
|---|---|
| `GET /v1/settings/brand` | `{ published, draft, history: [{ version, status, publishedAt, by }] }` |
| `PUT /v1/settings/brand/draft` | Lưu nháp. Có `basedOn` là số phiên bản nháp đã xem; người khác vừa lưu thì 409 |
| `DELETE /v1/settings/brand/draft` | Bỏ nháp |
| `POST /v1/settings/brand/publish` | `{ version }` của bản nháp |
| `POST /v1/settings/brand/restore` | `{ version }` của một bản đã từng công bố |

Kiểm ở API trước khi ghi: tên tiếng Việt bắt buộc, tối đa 200 ký tự; màu đúng `#rrggbb`; email, trang web đúng dạng; không nhận HTML.
Mọi thao tác ghi nhật ký `platform.brand.*`.

**Chưa làm.** Tải logo, biểu tượng trình duyệt và ảnh trang chủ: cần chuyển SVG sang PNG và WebP sau khi quét
([mục 5.4](05-bao-mat.md#54-xử-lý-tệp-nộp)) rồi phát từ tên miền kho. Cổng vẫn dùng huy hiệu vẽ sẵn tô theo màu của trường.

**Nghiệm thu.** Quản trị trường lưu nháp, xem thử, công bố, dùng lại bản cũ; cổng đổi màu ở lần mở sau; màu kém tương phản không công bố
được kể cả khi gọi thẳng API; `cataloger`, `admin`, `support` và người trường khác bị từ chối.

## 17.6. Bộ sưu tập

Bộ sưu tập (`catalog.collection`) là "scope" của giao diện DSpace và "set" của OAI-PMH, LMS đã lọc được theo nó.

**Quy trình.** Trang "Bộ sưu tập" liệt kê dạng cây: tên, mã, số tài liệu. Biên mục viên toàn trường tạo, đổi tên, chuyển sang bộ cha khác,
và xoá bộ trống, không có bộ con. Mã không đổi sau khi tạo, vì OAI-PMH dùng làm `setSpec`. Trong trang sửa biểu ghi có ô
"Bộ sưu tập" chọn nhiều; cột `bo_suu_tap` của bảng tính làm việc tương tự.

**API** (`cataloger`; ghi thì phải toàn trường): `GET/POST /v1/cataloging/collections`, `PUT /v1/cataloging/collections/:id`
(`{ name, parentId }`), `DELETE /v1/cataloging/collections/:id`, `PUT /v1/cataloging/records/:id/placement`
(`{ orgUnit, collections: [id] }`; không đổi số phiên bản của biểu ghi, nên không chặn người đang sửa biểu mẫu). Chuyển một bộ vào chính nó hay bộ con của nó: 400. Xoá bộ còn tài liệu hay bộ con: 409.

## 17.7. Bảng bản in trên điện thoại

Dưới 640 px, mỗi bản in trong trang sửa biểu ghi hiện thành một thẻ: mã vạch và tình trạng ở dòng đầu, các cột còn lại thành cặp
"tên: giá trị", nút sửa ở cuối thẻ. Trên màn hình rộng vẫn là bảng.
