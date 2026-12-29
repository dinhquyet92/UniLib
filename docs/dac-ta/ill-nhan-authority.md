# Đợt F2: liên thư viện (ILL), in nhãn và thẻ, authority control, ERM

Đặc tả cho bốn phần còn thiếu của ILS ([rà soát 28/12/2026](../ke-hoach/chia-thread.md) ghi "THIẾU" ở ILL, in nhãn, authority thật, ERM/EZproxy). Viết ngày 28/12/2026; **chưa có mã sản phẩm**. Chỗ ghi **Giả định** là mặc định do nhóm phát triển chọn, đổi được mà không sửa thiết kế. Mọi khẳng định về mã ghi `tệp:dòng` ở nhánh `develop` (1f312f6).

Bật bằng cờ theo trường (mặc định tắt): `ill`, `authority_lookup`, `eresource_proxy`. Authority, in nhãn và hợp đồng CSDL không cần cờ riêng (hợp đồng CSDL dùng chung cờ `acquisitions` có sẵn, `eresources.ts:174`).

## 1. Phạm vi và điều không hứa

- **ILL chỉ trong trường và với bên ngoài.** Giữa các cơ sở của một trường đã có điều chuyển (`circulation.transfer`, `40-circulation.sql:114`; [mượn liên cơ sở](circulation-nang-cao.md)), ILL **không làm lại**. Giữa hai trường cùng dùng UniLib: RLS tách trường nên **không** đọc chéo; chờ cổng liên trường ở `docs/dac-ta/lien-truong.md` (**chưa viết**, thread T14, giai đoạn 4). Trước đó trường khác là "đối tác bên ngoài", trao đổi bằng email và biểu mẫu in.
- **Không gửi thư tự động tới đối tác** ở giai đoạn đầu: hệ thống soạn nội dung và phiếu in, thủ thư tự gửi. Không có NCIP, ISO 18626 (mục 3.1.5 chỉ nêu hướng).
- **Không thu phí ILL qua sổ cái.** `circulation.ledger.kind` chỉ có `fine, lost_fee, payment, waiver` (`40-circulation.sql:74`), và `LedgerPort` chỉ nhận `payment`; phí ILL chỉ ghi trong yêu cầu, thu ở quầy ngoài hệ thống (Giả định, mục 10).
- **In nhãn và thẻ** chạy ở trình duyệt (CSS `@page`), không sinh PDF phía máy chủ, không điều khiển máy in nhãn nhiệt riêng. Thẻ chỉ chứa **mã bạn đọc**, không ảnh, không họ tên trong mã vạch.
- **Authority**: không hứa đồng bộ hai chiều với VIAF/LCSH; tra cứu ngoài chỉ gợi ý, thủ thư bấm chọn mới ghi. **Không đóng gói bảng DDC hay bảng Cutter–Sanborn** (có bản quyền, chưa xác minh điều khoản); khung phân loại do trường nhập.
- **ERM**: không SUSHI tự lấy báo cáo, không SAML/Shibboleth (mục 3.4.5 chỉ nêu hướng), không OpenURL resolver (mục 3.5).
- Không đụng DSpace/LMS ngoài mục 6; không đổi `access/decide.ts`.

## 2. Nguồn ngoài

Đã mở được bằng WebFetch (28/12/2026), nhưng trang chỉ là mục lục, **không đủ chi tiết để chép quy tắc**:

| Nguồn | Đọc được gì | Dùng để |
|---|---|---|
| [Koha manual](https://koha-community.org/manual/latest/en/html/index.html) | Chỉ ba mục lớn: [Using Koha](https://koha-community.org/manual/latest/en/html/using-koha.html), [Administration](https://koha-community.org/manual/latest/en/html/administration.html), [How-tos](https://koha-community.org/manual/latest/en/html/how-tos/index.html). Không thấy chương ILL, Label creator, Authorities | Chưa xác minh chi tiết; chỉ lấy tên tính năng |
| [FOLIO ERM](https://docs.folio.org/docs/erm/) | Có Agreements, Licenses, eHoldings, Local KB admin, eUsage; không mô tả điều khoản hay nhắc gia hạn | Cách chia Agreement / Licence / KB |
| [KBART (NISO)](https://niso.org/standards-committees/kbart) | Bản hiện hành **RP-9-2026** (26/8/2026), thay RP-9-2014; không liệt kê trường tệp | Chọn KBART; cột lấy từ hiểu biết chung (mục 3.4.4) |

**Chưa xác minh** (không mở được hoặc chưa mở, dùng hiểu biết chung, ghi rõ trong mã khi dùng): ISO 18626 (ILL transactions), NCIP NISO Z39.83, tài liệu EZproxy của OCLC (dạng địa chỉ `login?url=`), MARC 21 Authority Format, FOLIO Resource sharing, tài liệu Koha ILL và Label creator, VIAF và id.loc.gov (điểm cuối, giới hạn tốc độ). Trước khi làm PR liên quan phải đọc lại nguồn gốc.

## 3. Thiết kế

### 3.1. Liên thư viện (ILL)

#### 3.1.1. Mô hình

Một bảng yêu cầu dùng chung cho cả hai vai: **borrower** (trường mượn của bên ngoài, cho bạn đọc) và **lender** (bên ngoài mượn của trường).

```mermaid
stateDiagram-v2
  [*] --> requested
  requested --> approved: thủ thư duyệt
  requested --> cancelled: từ chối hoặc huỷ
  approved --> shipped: bên cung cấp gửi
  approved --> cancelled
  shipped --> received: bên mượn nhận
  received --> returned: trả xong (chỉ kind=loan)
  received --> [*]: kind=copy, đóng
  returned --> [*]
  cancelled --> [*]
```

| Trạng thái | Borrower (trường mượn) | Lender (trường cho mượn) |
|---|---|---|
| `requested` | Bạn đọc hoặc thủ thư nhập yêu cầu | Nhận yêu cầu của bên ngoài, thủ thư nhập |
| `approved` | Thủ thư đã gửi yêu cầu tới đối tác | Đồng ý cho mượn, chọn bản in |
| `shipped` | Đối tác báo đã gửi | Đã gửi bản in hoặc bản sao |
| `received` | Sách tới quầy, bạn đọc được báo | Bên mượn xác nhận đã nhận |
| `returned` | Đã gửi trả đối tác | Sách đã về |
| `cancelled` | Kèm `reason` | Kèm `reason` |

Bảng ở `44-ill.sql` (mục 5): `ill.partner`, `ill.request`, `ill.event` (nhật ký trạng thái chỉ thêm, dùng `platform.reject_change` như `ledger_append_only`, `40-circulation.sql`).

- `ill.request`: `role`, `kind` (`loan` hoặc `copy`), `state`, `person_id` (borrower: bạn đọc; lender: null), `library_id` (cơ sở xử lý), `partner_id`, trích dẫn (`title`, `author`, `isbn`, `issn`, `citation`, `pages` cho bản sao), `needed_by`, `due_at` (đối tác ghi hạn), `item_id` (lender: bản in cho mượn), `fee_amount` (đồng, số nguyên) và `fee_note`, `reason`, `request_key` (idempotency, unique theo trường).
- Mỗi chuyển trạng thái chạy trong một giao dịch có `FOR UPDATE` dòng yêu cầu rồi ghi `ill.event` và `audit` (cùng cách `Transfers.act`, `transfers.ts:71`). Chuyển sai thứ tự: 409 `bad_transition`.

#### 3.1.2. Lender và lưu thông

Bản in đã cho đối tác mượn **không được cho bạn đọc mượn**. Không sửa mã `circulation`: `44-ill.sql` thêm trigger `BEFORE INSERT` trên `circulation.loan` từ chối (`UL206`, đặt cạnh `UL201..UL205` ở `40-circulation.sql`) nếu cuốn có yêu cầu lender đang `approved` hay `shipped`; và trigger ngược trên `ill.request` từ chối duyệt cuốn đang mượn, có `hold ready` hay đang điều chuyển. Quầy phải hiểu mã lỗi mới: PR ILL thêm một dòng ánh xạ `UL206` trong `circulation/` (tệp dùng chung, mục 9; **chưa kiểm** cách quầy hiện lỗi lạ).

#### 3.1.3. Bạn đọc, thông báo

- Bạn đọc tự gửi yêu cầu ở trang tài khoản (mục "Liên thư viện của tôi", `apps/web/src/features/lien-thu-vien/account-section.tsx`), chỉ khi cờ `ill` bật và tài khoản `active`. Hạn mức yêu cầu đang mở mỗi người: 5 (Giả định). Bạn đọc chỉ xem và huỷ yêu cầu của mình ở trạng thái `requested`.
- Sự kiện (`packages/contracts/src/events/ill.ts`, tệp mới): `ill.requested`, `ill.received`, `ill.due_soon`, `ill.overdue`; chỉ mang `requestId`, `personId`, **không có nhan đề** (như [mục 4.6](../04-tich-hop.md)). Mẫu thư `ill_received` và nhắc hạn đi qua `Notifier` (T1).
- Việc nền hằng ngày: `due_soon` 2 ngày trước `due_at`, `overdue` khi quá hạn, mỗi hạn phát một lần (cột `due_soon_for`, `overdue_for` như `loan`). Ẩn danh `person_id` 180 ngày sau khi đóng (Giả định); CHECK như `loan` cho phép `person_id` null khi đã đóng.

#### 3.1.4. API (`@Access`, vai trò `ill_librarian`)

| Gọi | Việc |
|---|---|
| `GET /v1/ill/requests?role=&state=&libraryId=&page=` | Danh sách, phân trang |
| `POST /v1/ill/requests` `{role, kind, partnerId, ..., requestKey}` | Thủ thư nhập |
| `POST /v1/ill/requests/:id/approve` `/ship` `/receive` `/return` `/cancel` | Chuyển trạng thái; `ship` của lender kèm `{barcode}` |
| `PUT /v1/ill/requests/:id/fee` | `{amount, note}` |
| `GET/POST/PUT /v1/ill/partners` | Đối tác: tên, email, địa chỉ, ghi chú |
| `GET /v1/ill/requests/:id/slip` | Dữ liệu phiếu in và nội dung thư (mẫu văn bản, không gửi) |
| `GET/POST /v1/me/ill/requests`, `POST /v1/me/ill/requests/:id/cancel` | Bạn đọc (`@Access('member')`) |

#### 3.1.5. Hướng NCIP và ISO 18626 (giai đoạn sau, chưa làm)

Đặt một cổng `IllTransport` (`manual` là bản duy nhất ở đợt này). ISO 18626 trao đổi thông điệp yêu cầu và trả lời giữa bên mượn và bên cung cấp; NCIP (Z39.83) dành cho trao đổi mượn trả giữa hệ thống thư viện. Cả hai **chưa xác minh** (mục 2). Khi làm: bảng ánh xạ trạng thái trên sang thông điệp, địa chỉ đối tác đi qua `safePost` (`outbound/safe-post.js`, chặn IP nội bộ), ký và khử trùng theo `request_key`.

### 3.2. In nhãn và thẻ

Không bảng mới. Dữ liệu đọc từ bản in (`catalog.item`: `barcode`, `call_number`, `shelf`, `library_id`, `20-catalog.sql`) và bạn đọc (`iam.person.external_id`, `10-iam.sql:19`).

- **Mã vạch Code 128** (bộ B, tự chuyển bộ C với dãy chữ số dài): bộ mã hoá thuần TypeScript ở `apps/admin/src/lib/nhan/code128.ts` (không phụ thuộc mới), xuất SVG. Có bài thử vector với giá trị tổng kiểm.
- **QR**: mã hoá tương thích QR Model 2 mức sửa lỗi M. **Giả định:** dùng một thư viện nhỏ có giấy phép MIT (chọn lúc làm, kiểm `pnpm audit`), đây là phụ thuộc mới duy nhất của cả đặc tả, người điều phối duyệt (sửa `package.json`). QR nhãn gáy: địa chỉ trang tài liệu `https://<tên miền trường>/tai-lieu/<id>` (lấy từ `Addresses`, không viết cứng); QR thẻ: chính mã bạn đọc.
- **Mẫu** là dữ liệu trong mã (`apps/admin/src/features/in-nhan/templates.ts`): `spine-30x40`, `spine-20x50` (số gọi nhiều dòng, chữ dọc), `barcode-38x25`, `a4-65` (65 ô 38,1×21,2 mm), `a4-24`, `card-cr80` (85,6×54 mm). Khổ giấy: A4 hoặc cuộn theo mẫu. Chọn mẫu, lề, vị trí bắt đầu (bỏ ô đã dùng) lưu ở `localStorage`, không bảng CSDL (Giả định: chưa cần mẫu dùng chung theo trường). Căn lề là chỗ hay hỏng nhất, nên có **trang thử lề** in một ô.
- **Số gọi** tách dòng theo dấu cách trong `call_number` (ví dụ `005.1 NGU` thành hai dòng); không ép định dạng DDC/Cutter.
- **API** (`modules/label`, chỉ đọc): `GET /v1/labels/items?ids=|instanceId=|libraryId=&shelf=&callFrom=&callTo=|sessionId=` (kiểm kê `inventory.session`, in nhãn cho cuốn thay nhãn) và `GET /v1/labels/cards?ids=|q=|orgUnit=`; tối đa 500 nhãn mỗi lần, trả `{barcode, callNumber, title (cắt 60 ký tự), library, shelf}` hoặc `{code, name, kind, validTo}`. Nhãn bản in: `cataloger`, `circulation_desk`, `circulation_manager`. Thẻ: chỉ `circulation_desk`, `circulation_manager`. Mỗi lần in ghi `audit` (`label.print`, số lượng, loại), không ghi danh sách người.
- **Từ biên mục**: nút "In nhãn" ở danh sách bản in của trang biểu ghi (`item-list.tsx`) chuyển sang màn hình In nhãn với `ids` đã chọn.
- Thẻ hết hạn: hiện `validTo` từ `iam.affiliation.valid`; thẻ của người `suspended` hay `erased` không in (400 `person_not_active`).

### 3.3. Authority control thật

#### 3.3.1. Hiện trạng (kiểm lại)

- `catalog.authority` có `kind` (`person, organization, subject`), `label`, `variants`, `uri` (unique), `person_id` (`20-catalog.sql:127`). `variants` chính là tham chiếu **see from**; đang được lập chỉ mục (`catalog-reader.ts:55,59`), nên tìm theo tên khác đã chạy.
- **Authority người gần như không bao giờ được nối.** `writeParts` chỉ giữ `authority_id` cũ khi tên không đổi; tên mới luôn `null` (`cataloging.service.ts:315-324`). Chỉ đề mục được tạo tự động từ chuỗi (`cataloging.service.ts:338-348`), khớp đúng chuỗi, không phân biệt biến thể, và `catalog.authority` không có ràng buộc duy nhất `(kind, label)`.
- Biểu mẫu chỉ có ô tên tự do (`record-editor.tsx:255` `People`) và gợi ý đề mục (`record-editor.tsx:288` `Subjects`, `cataloging.service.ts:174`).
- Phát hành ra ngoài: `dc.contributor.author` lấy `contribution.display_name`, **không** lấy `authority.label` (`public-records.ts:62`); `dc.subject` lấy `authority.label` (`public-records.ts:64`).

#### 3.3.2. Bảng mới (`22-authority.sql`, schema `catalog`)

Không sửa `20-catalog.sql` (lược đồ đóng băng, tránh đụng chéo):

- `catalog.authority_ext (authority_id PK, source 'local'|'marc'|'viaf'|'lcsh', source_ref, same_as text[], note, marc jsonb, scope_note, updated_at, updated_by)`: dữ liệu mở rộng 1:1; `same_as` giữ `uri` của biểu ghi đã gộp.
- `catalog.authority_ref (from_id, to_id, kind 'see_also'|'broader'|'narrower', PK, CHECK from_id <> to_id)`: tham chiếu **see also**; ghi hai chiều bằng mã, không bằng trigger.
- `catalog.authority_merge (id, kind, from_id, into_id, from_snapshot jsonb, into_variants_before text[], state 'applied'|'undone', counts jsonb, merged_by, merged_at, undone_by, undone_at)` và `catalog.authority_merge_link (merge_id, relation 'contribution'|'subject', instance_id, position, was_linked_to_into boolean)`: đủ để hoàn tác.
- `catalog.class_scheme (code PK 'ddc'|'udc'|'local', name)` và `catalog.class_node (scheme, notation, caption, parent_notation)`: khung phân loại **do trường nhập hoặc nhập CSV** (mục 3.3.6).

#### 3.3.3. Gộp với xem trước và hoàn tác

```mermaid
sequenceDiagram
  participant U as Thủ thư (authority_manager)
  participant A as API
  participant D as PostgreSQL
  U->>A: POST /v1/authority/merge/preview {fromId, intoId}
  A->>D: đếm contribution, instance_subject, biểu ghi công khai bị đổi
  A-->>U: bản xem trước (không ghi gì)
  U->>A: POST /v1/authority/merge {fromId, intoId, previewToken}
  A->>D: một giao dịch: khoá, chụp lại, nối lại, gộp variants, xoá from, ghi audit
  A-->>U: mergeId
  U->>A: POST /v1/authority/merges/:id/undo
  A->>D: dựng lại from, trả liên kết còn nguyên
```

- Điều kiện: cùng `kind`; không tự gộp; nếu cả hai có `person_id` khác nhau thì từ chối `person_conflict`; hai biểu ghi `uri` khác nhau thì `uri` của `from` chuyển vào `same_as` của `into`.
- **Xem trước** trả: số `contribution` và `instance_subject` bị đổi, số biểu ghi **đang công khai** bị ảnh hưởng, tối đa 20 nhan đề mẫu, **tác động ra ngoài** (dòng "dc.subject đổi từ X sang Y trên N tài liệu"; tên tác giả trong `dc.contributor.author` **không** đổi, mục 6), và `previewToken` ký bằng HMAC gắn `fromId, intoId` + số đếm; gộp mà dữ liệu đã đổi so với xem trước thì 409 `stale_preview`.
- **Áp dụng**: khoá cố vấn `catalog:<tenant>:subjects` (cùng khoá `writeParts` đã dùng, `cataloging.service.ts:338`) và khoá theo kind; ghi vết các dòng sẽ đổi vào `authority_merge_link` rồi `UPDATE contribution`; với `instance_subject` dùng `ON CONFLICT DO NOTHING` và ghi `was_linked_to_into` cho biểu ghi đã nối sẵn tới `into`. `label` và `variants` của `from` thêm vào `variants` của `into`. Các biểu ghi công khai bị đổi tăng `version`, `updated_at = now()` (để OAI-PMH `from=` lấy lại) và phát `instance.updated` bằng `instanceEvent` (`catalog/events.ts:11`).
- **Hoàn tác** trong 30 ngày (Giả định) và chỉ khi `into` còn: dựng lại `from` với đúng `id`, trả liên kết trong `authority_merge_link` mà **hiện vẫn đang trỏ `into`**; dòng đã bị sửa tay từ sau lúc gộp thì bỏ qua và báo số dòng bỏ qua. Không hoàn tác nếu `into` đã bị gộp tiếp vào nơi khác (409 `merged_again`).
- Gộp là thao tác nặng: tối đa 5.000 liên kết mỗi lần (Giả định), vượt thì từ chối và đề nghị làm theo nhóm.

#### 3.3.4. Liên kết với biểu ghi thư mục

- Biểu mẫu (`record-form.ts`): `contributors[].authorityId?` tuỳ chọn; **không** đổi hành vi cũ khi thiếu. `writeParts` ưu tiên `authorityId` do người chọn, rồi mới đến liên kết cũ theo tên. Thêm khớp **chính xác không dấu** với `label` hoặc `variants` làm **gợi ý** ở giao diện, không tự nối.
- `record-editor.tsx`: ô tác giả có gợi ý authority (`GET /v1/authority/search?kind=&q=`), hiện biểu tượng nối và "tên chuẩn"; chọn thì lưu `authorityId` và vẫn giữ `display_name` người gõ.
- Nhập MARC: 100/110/700/710 chưa được nối, trường 6xx vẫn dùng đường chuỗi cũ. Màn hình Authority có nút "Nối lại hàng loạt" các `contribution` chưa nối khớp đúng `label` (xem trước).

#### 3.3.5. Nhập MARC authority, VIAF, LCSH (tuỳ chọn, PR 7)

- Nhập MARC 21 Authority (ISO 2709 hoặc MARCXML) dùng lại `catalog/marc/` (`iso2709.ts`, `marcxml.ts`): 100/110/150 là tiêu đề chuẩn, 400/410/450 là *see from* vào `variants`, 500/510/550 vào `authority_ref`, 024 hoặc 010 vào `uri`. Xem trước, lỗi từng dòng, tối đa 10 MB và 1.000 biểu ghi như nhập MARC thư mục. Nhập lại không nhân đôi: khoá theo `uri` hoặc `(kind, label)`.
- VIAF/LCSH: cờ `authority_lookup`; chỉ gọi tên miền cố định (id.loc.gov, viaf.org) bằng `safeGet` (`outbound/safe-get.ts:50`: chỉ HTTPS, chặn IP nội bộ, không theo chuyển hướng); trả gợi ý, thủ thư chọn; ghi `source`, `source_ref`. Điểm cuối và giới hạn tốc độ **chưa xác minh**. Truy vấn gửi đi **không** kèm thông tin bạn đọc.

#### 3.3.6. Khung DDC, Cutter, tạo số gọi

- `class_node` nạp bằng CSV (cột `notation,caption,parent`); trường tự chịu trách nhiệm về bản quyền khung họ nạp. Có gợi ý `GET /v1/authority/classes?scheme=&q=`.
- **Cutter**: hàm thuần `cutter(author, title)` ở `apps/admin/src/lib/nhan/cutter.ts` theo quy tắc tạo ký hiệu 3 chữ số tự soạn (bỏ dấu tiếng Việt, lấy chữ cái đầu họ tên đầu tiên), không dùng bảng Cutter–Sanborn. Kết quả chỉ là **gợi ý** điền ô số gọi ở `item-editor`; `call_number` vẫn là chuỗi tự do ([rà soát](../ke-hoach/chia-thread.md): "số gọi text tự do").

### 3.4. ERM: hợp đồng CSDL (licence)

Nối tiếp [eresource](eresource.md) (T8). Bảng mới ở **tệp riêng** `51-erm.sql`, schema `eresource` có sẵn; không sửa `47-eresource.sql`.

#### 3.4.1. Dữ liệu

- `eresource.licence (id, name, licensor, starts_on, ends_on, note, status 'draft'|'active'|'expired', expiry_notified_at)`.
- `eresource.licence_term (licence_id, term, value 'permitted'|'restricted'|'prohibited'|'unknown', note, PK(licence_id, term))`. `term` thuộc danh sách cố định trong mã (Giả định, theo hiểu biết chung về điều khoản licence, FOLIO chưa xác minh): `ill_print`, `ill_electronic`, `course_pack`, `reserves`, `text_data_mining`, `walk_in`, `remote_access`, `perpetual_access`, `archival`, `authorized_users`, `concurrent_users`.
- `eresource.agreement (id, name, resource_id, licence_id, owner_id, auto_renew, notice_days default 60, cancel_by date, status 'draft'|'active'|'closed', note, notice_notified_at)`: một thoả thuận gắn cơ sở dữ liệu (`resource`, `47-eresource.sql:5`) với licence; kỳ và giá vẫn ở `subscription` (`47-eresource.sql:16`), **không nhân đôi**.

Không lưu tệp hợp đồng bản quét ở đợt này (chỉ ghi chú và số hợp đồng; tệp pháp lý đi qua kho tệp là việc sau).

#### 3.4.2. Nhắc hết hạn

Việc nền mới (`@BackgroundJob`, `scope: 'tenant'`, 6 giờ, tệp mới `renewals.ts`; **không sửa** `warnExpiring`, `eresources.ts:174`): phát `vn.edu.unilib.eresource.licence_expiring.v1` khi `licence.ends_on` còn `notice_days`, và `eresource.cancel_by.v1` khi tới `cancel_by` trong 30 ngày. Một câu `UPDATE ... RETURNING` đánh dấu rồi mới phát, chịu được hai worker. Màn hình đánh dấu hàng sắp tới hạn. Gửi email theo vai trò `eresource_manager` **chờ xác nhận** (Notifier hiện gửi theo `personId`); trước đó đi qua webhook và màn hình.

#### 3.4.3. Hiển thị cho bạn đọc

Trang tài liệu hay danh sách CSDL của bạn đọc **không** hiện licence; chỉ thủ thư xem. Điều khoản `ill_*` hiện ở màn hình Liên thư viện như cảnh báo khi yêu cầu bản sao từ cơ sở dữ liệu có licence cấm (gợi ý, không chặn).

#### 3.4.4. KBART

- Nhập tệp TSV (UTF-8, dòng đầu là tên cột, ngăn bằng tab), tối đa 20 MB và 200.000 dòng. Chuẩn hiện hành RP-9-2026; các cột phổ biến lấy từ hiểu biết chung (chưa đọc tài liệu): `publication_title`, `print_identifier`, `online_identifier`, `date_first_issue_online`, `date_last_issue_online`, `title_url`, `title_id`, `coverage_depth`, `embargo_info`, `publisher_name`, `publication_type`. Cột lạ vào `extra jsonb`.
- Bảng `eresource.title (resource_id, row_key, publication_title, print_id, online_id, title_url, coverage_from, coverage_to, embargo, depth, extra)`; **thay toàn bộ** theo cơ sở dữ liệu như COUNTER (`eresource.md`, mục 2), nhập lại không nhân đôi. Mỗi dòng `title_url` phải là http(s) hợp lệ, dòng lỗi báo từng dòng và bỏ qua, không dừng cả tệp. `eresource.kbart_import` ghi lần nhập.
- Dùng cho: tra "nhan đề này có ở CSDL nào" ở màn hình, và nền cho OpenURL (mục 3.5).

#### 3.4.5. Truy cập ngoài khuôn viên: viết lại URL qua proxy

```mermaid
sequenceDiagram
  participant R as Bạn đọc (đã đăng nhập UniLib)
  participant A as API UniLib
  participant P as Proxy của trường (EZproxy)
  participant V as CSDL nhà cung cấp
  R->>A: GET /v1/eresources/:id/open
  A->>A: kiểm có hợp đồng còn hạn, cờ bật, tên miền đã khai
  A-->>R: 302 https://proxy/login?url=<URL đã lưu, mã hoá>
  R->>P: đăng nhập proxy (IdP của trường)
  P->>V: lấy nội dung bằng IP của trường
```

- Bảng: `eresource.proxy_config (singleton theo trường: kind 'ezproxy', login_prefix, enabled)`, `eresource.resource_access (resource_id PK, mode 'open'|'proxy'|'campus')`, `eresource.resource_domain (resource_id, host)`. `eresource.open_count (resource_id, day, count)` đếm lượt **ẩn danh**, không ghi người dùng vào CSDL nào (riêng tư).
- Dạng EZproxy "starting point URL" là `<tiền tố đăng nhập>?url=<địa chỉ đích>` (hiểu biết chung, **chưa xác minh** tài liệu OCLC); tiền tố do quản trị trường nhập, nên cấu hình theo trường chứ không viết cứng. Proxy tự xác thực người dùng với IdP của trường; UniLib **không** truyền danh tính sang proxy ở đợt này.
- **Hướng** SAML/Shibboleth (OpenAthens, liên đoàn): WSO2 có thể liên kết IdP SAML; UniLib vẫn chỉ là OIDC. Chưa làm, chờ trường nói họ dùng cơ chế nào.

### 3.5. OpenURL / link resolver (chỉ nêu hướng)

Z39.88 (KEV) như `?rft.issn=...&rft.volume=...`; hiểu biết chung, **chưa xác minh**. Hướng: `GET /v1/resolve` đọc ISSN/ISBN/DOI, tra `eresource.title` (mục 3.4.4) và `catalog.identifier`, trả trang chọn đích hoặc chuyển hướng qua `open` (mục 3.4.5). Một biểu mẫu web cho bạn đọc dán trích dẫn. Chưa làm, chờ có dữ liệu KBART thật.

## 4. Màn hình

Ứng dụng thủ thư (Next.js), đăng ký bằng `apps/admin/src/features/<tên>/feature.ts`. Tên và mô tả hành vi, **không thiết kế hình ảnh**: dùng thành phần và phong cách A có sẵn ([mục 9.4](../09-nhieu-truong.md)); thiết kế thống nhất do thread giao diện chốt. Mọi lỗi theo mẫu hiện có (thông báo một dòng cạnh ô lỗi); lỗi 403 hiện "Bạn chưa được cấp vai trò cho việc này".

| Màn hình | Đường dẫn | Vai trò | Nội dung và hành vi |
|---|---|---|---|
| **Liên thư viện** | `/lien-thu-vien` | `ill_librarian` | Hai thẻ "Chúng tôi mượn" và "Chúng tôi cho mượn"; lọc theo trạng thái, cơ sở, đối tác. Bảng yêu cầu: trạng thái, trích dẫn, đối tác, hạn, phí. Nút theo trạng thái (Duyệt, Đã gửi, Đã nhận, Đã trả, Huỷ); mỗi nút hỏi xác nhận, huỷ bắt buộc lý do. Chi tiết: dòng thời gian từ `ill.event`, "Soạn thư" (chép nội dung) và "In phiếu". Quản lý đối tác. **Rỗng:** "Chưa có yêu cầu liên thư viện". **Cờ tắt:** hướng dẫn bật. **Lỗi:** 409 `bad_transition` báo "Yêu cầu đã đổi, tải lại"; cuốn đang mượn báo "Cuốn này đang được mượn". |
| **In nhãn và thẻ** | `/in-nhan` | cataloger, circulation_* (thẻ: circulation_*) | Chọn nguồn: theo biểu ghi, theo kệ và khoảng số gọi, theo đợt kiểm kê, dán danh sách mã vạch; sau đó mẫu, vị trí bắt đầu. Xem trước từng trang đúng tỷ lệ, "In" gọi `window.print` với CSS `@page`. "Trang thử lề". Thẻ: tìm bạn đọc hoặc theo khoa. **Rỗng:** "Chưa chọn gì để in". **Lỗi:** quá 500 nhãn thì bảo chia lô; mã vạch chứa ký tự Code 128 không mã hoá được thì liệt kê cuốn bị bỏ. |
| **Authority** | `/authority` | cataloger (xem, sửa), authority_manager | Tìm theo loại và tên (kể cả tên khác), danh sách có số biểu ghi dùng. Chi tiết: nhãn chuẩn, tên khác (see from), xem thêm (see also), `uri`, liên kết người trong trường, danh sách biểu ghi dùng, lịch sử. Tạo, sửa, "Nối lại hàng loạt", nhập MARC authority và tra VIAF/LCSH (khi bật). **Rỗng:** gợi ý nhập. **Lỗi:** trùng `uri` báo biểu ghi đang giữ `uri`. |
| **Gộp tác giả/đề mục** | `/authority/gop` | authority_manager | Bước 1: danh sách **nghi trùng** (nhóm theo `catalog.title_key(label)`, `20-catalog.sql:56`) hoặc chọn tay hai biểu ghi; Bước 2: xem trước (số liên kết, số tài liệu công khai, mẫu nhan đề, dòng tác động ra ngoài); Bước 3: gộp (xác nhận gõ lại số tài liệu bị đổi); Bước 4: danh sách các lần gộp có "Hoàn tác" trong 30 ngày. **Lỗi:** `person_conflict`, `stale_preview` (tải lại xem trước), quá 5.000 liên kết, `merged_again`. |
| **Hợp đồng CSDL (licence)** | `/csdl-mua/hop-dong` | `eresource_manager` | Danh sách licence và thoả thuận, đánh dấu sắp hết hạn hoặc sắp tới hạn huỷ. Chi tiết licence: bảng điều khoản (cho phép / hạn chế / cấm / chưa rõ) kèm ghi chú; thoả thuận gắn CSDL và kỳ đăng ký. Tab "KBART" (nhập, kết quả: số dòng nhận, dòng lỗi) và tab "Truy cập ngoài" (tiền tố proxy, tên miền, chế độ; nút "Thử": mở liên kết ví dụ ở thẻ mới, không gọi từ máy chủ). **Rỗng:** "Chưa có hợp đồng". **Lỗi:** `title_url` sai, tệp quá lớn, tiền tố không phải https. |

Trang tài khoản bạn đọc thêm mục "Liên thư viện của tôi" (cờ `ill`): form một bước (loại, nhan đề, tác giả, ghi chú) và danh sách trạng thái; lỗi vượt hạn mức hiện "Bạn đã có 5 yêu cầu đang mở".

## 5. Schema và migration

Lược đồ đã đóng băng (2026-12-25): mỗi tệp `schema/` kèm một tệp migration kiểu **mở rộng** ở `docs/database/migrations/` (hiện có `0001`, `0002`; số của tệp mới lấy **kế tiếp lúc gộp**, trùng thì nhánh gộp sau đổi sang số lớn nhất). Không sửa `baseline.sql`. Không viết `BEGIN`, `COMMIT`, `GRANT`; RLS do `99-bao-ve.sql` và công cụ lo.

| Tệp lược đồ | Tầng (FK chỉ tới số nhỏ hơn) | Bảng | Ghi chú |
|---|---|---|---|
| `44-ill.sql` | 44: sau `40-circulation`, `42-inventory`, trước `45-acquisition` | `ill.partner`, `ill.request`, `ill.event` | FK tới `iam.person`, `iam.library`, `catalog.item/instance`; trigger `UL206` trên `circulation.loan` (mục 3.1.2) |
| `22-authority.sql` | 22: sau `20-catalog` | `catalog.authority_ext`, `authority_ref`, `authority_merge`, `authority_merge_link`, `class_scheme`, `class_node` | FK tới `catalog.authority`, `catalog.instance`, `iam.person` |
| `51-erm.sql` | 51: sau `47-eresource`, `48-payment` | `eresource.licence`, `licence_term`, `agreement`, `title`, `kbart_import`, `proxy_config`, `resource_access`, `resource_domain`, `open_count` | FK tới `eresource.resource/subscription` (47) |

Số `22`, `44`, `51` còn trống (kiểm `ls docs/database/schema`, 28/12/2026) và **chưa có trong bảng giữ chỗ** ở [chia thread, mục 3](../ke-hoach/chia-thread.md#3-giữ-chỗ-tên-để-không-trùng): cần người điều phối ghi giữ chỗ (kèm schema `ill`, tiền tố UUID kiểm thử `44`, `22`, `51`, khoá cờ `ill`, `authority_lookup`, `eresource_proxy`). Thread khác (F1, A đến E) đụng cùng số thì báo trước.

Migration (ba tệp, mỗi tệp một PR): `NNNN-ill.sql`, `NNNN-authority.sql`, `NNNN-erm.sql`, chỉ `CREATE TABLE`, `CREATE INDEX`, `CREATE TRIGGER`, **không** `DROP`, `RENAME`, `SET NOT NULL`. Trigger trên `circulation.loan` làm bản cũ không mượn được cuốn đang cho đối tác mượn; chấp nhận được vì chỉ phát sinh khi cờ `ill` đã bật (ghi một dòng `-- an-toan:` nếu công cụ soát báo). Không có tệp thu gọn. Kiểm bằng `node ops/migrate/migrate.mjs check`.

`docs/database/verify/` thêm tệp cùng số: `44-ill.sql` (CHECK trạng thái, unique `request_key`, trigger chặn cho mượn, chuyển sai thứ tự), `22-authority.sql` (không tự tham chiếu, unique merge, snapshot), `51-erm.sql` (unique `(resource_id, host)`, CHECK URL, `ends_on >= starts_on`). UUID kiểm thử bắt đầu bằng số của tệp; hai trường cùng có dữ liệu thì `99-ranh-gioi.sql` tự kiểm RLS.

## 6. Tác động tới LMS và DSpace

LMS đọc OAI-PMH `oai_dc` và REST kiểu DSpace ([tài liệu 8](../08-tuong-thich-dspace.md)). Kiểm tra mã:

- **Gộp tác giả không đổi `dc.contributor.author`**: trường này lấy `contribution.display_name` (`public-records.ts:62`), mà gộp chỉ đổi `authority_id`. LMS thấy tên tác giả y nguyên. **Giữ ổn định:** mặc định gộp **không** sửa `display_name`; chỉ có tuỳ chọn "đổi tên hiển thị theo tên chuẩn" tắt sẵn, và xem trước phải liệt kê số tài liệu công khai bị đổi tên (khi bật).
- **Gộp đề mục đổi `dc.subject`**: lấy `authority.label` (`public-records.ts:64`, `catalog-reader.ts:138`), nên các tài liệu công khai gắn `from` sẽ hiện nhãn của `into`. Đây là mục đích của gộp; để LMS và người thu hoạch OAI nhận biết: tăng `updated_at` các biểu ghi đó (chỉ mục `instance_harvest`, `20-catalog.sql:46` theo `updated_at`) và phát `instance.updated`. Thiếu `updated_at` thì OAI `from=` không lấy lại bản đổi.
- Sửa `label`, `variants` của một authority cũng phải tăng `updated_at` các biểu ghi công khai bị ảnh hưởng (cùng đường); hàm dùng chung `touchInstances(tx, authorityId)`.
- Hàng loạt: gộp 5.000 liên kết tạo tối đa vài nghìn sự kiện `instance.updated` vào outbox một lúc; cần thử tải relay (mục 8), nếu nặng thì chia lô 500 sự kiện mỗi giao dịch (Giả định).
- Quyền: `access/decide.ts` không liên quan; không đổi quyền đọc.
- ILL, nhãn, ERM không phát gì ra LMS/DSpace.

## 7. Bảo mật và quyền

Vai trò mới khai ở `manifest.ts` của module mới (`order` cách nhau 10, chọn lúc gộp để không trùng với `10, 20, 30, 80` hiện có; hai module khai trùng tên thì API không khởi động):

| Vai trò | Module | `perLibrary` | Việc |
|---|---|---|---|
| `ill_librarian` | `ill` | có | Mọi việc ILL của cơ sở mình |
| `authority_manager` | `catalog/authority` | không | Gộp, hoàn tác, nhập MARC authority, nạp khung phân loại |
| dùng sẵn | `cataloger` | | Tạo, sửa authority, nối biểu ghi |
| dùng sẵn | `eresource_manager` | | Licence, KBART, proxy |
| dùng sẵn | `circulation_desk` và `_manager` | | In thẻ |

- Mọi endpoint khai `@Access`; yêu cầu của bạn đọc `@Access('member')` và lọc theo `person_id` từ phiên, **không nhận `personId` từ tham số**; trường suy ra từ tên miền. Vai trò quản trị không kèm quyền xem yêu cầu ILL ([mục 9.5](../09-nhieu-truong.md#95-ai-quản-lý)).
- **Dữ liệu cá nhân:** `ill.request.person_id` là dữ liệu cá nhân: ẩn danh theo hạn (mục 3.1.3) và phải nằm trong luồng "Dữ liệu của tôi" (Đợt E, chưa có). Mã vạch thẻ chỉ chứa mã; nhật ký in nhãn không lưu danh sách người.
- **SSRF và chuyển hướng mở (proxy):**
  - `open` **không bao giờ** nhận URL đích từ tham số; chỉ chuyển tới URL lưu trong CSDL cho `resource`, đã kiểm lúc lưu và lúc dùng.
  - Chuẩn hoá bằng `new URL()`: chỉ `http:`/`https:`, từ chối `user:pass@`, ký tự điều khiển, tên miền không hợp lệ; so sánh tên miền với `resource_domain` (khớp đúng hoặc đuôi `.<miền>` đã khai); chuẩn hoá IDN sang punycode.
  - `login_prefix` phải https, không chứa `?` hay `#`, host không là IP nội bộ khi đã là IP (`isPublicAddress`, `safe-get.ts:19`); tên miền nội bộ của trường được phép nếu quản trị trường khai (như webhook, [mục 4.6](../04-tich-hop.md)). Máy chủ UniLib **không** gọi tới proxy hay CSDL ngoài, nên không có SSRF phía máy chủ; riêng tra VIAF/LCSH và (sau này) ISO 18626 đi qua `safeGet`/`safePost`.
  - Đích có `?url=` phải mã hoá bằng `encodeURIComponent` đúng một lần; có bài thử chống `//evil`, `\`, `%0d%0a`.
  - Chỉ thành viên đăng nhập, tài khoản `active`, còn kỳ đăng ký (`subscription.ends_on`) mới được `open`; mọi lần mở chỉ đếm ẩn danh.
- **Nhập KBART/MARC authority:** giới hạn kích thước, số dòng; chỉ UTF-8; lỗi một dòng không làm hỏng giao dịch cả tệp ngoài mức đã nêu; không thi hành nội dung tệp.
- **XSS:** tên authority, trích dẫn ILL, tên điều khoản hiện bằng thành phần React mặc định; phiếu in escape đầy đủ.
- **Audit:** mọi thao tác ghi gọi `audit()` (`catalog/audit.ts`) trong cùng giao dịch: gộp, hoàn tác, chuyển trạng thái ILL, in nhãn/thẻ, nhập KBART, đổi cấu hình proxy.

## 8. Kiểm thử tự kiểm (không dựa CI)

Chạy `pnpm kiem-tra --nhanh` trong lúc làm, `pnpm kiem-tra` đủ trước khi mở PR; thêm `pnpm db:verify 44`, `22`, `51` theo phần. Bài thử theo từng phần:

- **ILL:** chuyển sai thứ tự bị từ chối, gửi hai lần cùng `request_key` chỉ tạo một; cuốn lender `approved` không mượn được ở quầy (`UL206`) và ngược lại; bạn đọc A không thấy yêu cầu của B; ẩn danh sau hạn; hai thủ thư bấm cùng lúc chỉ một thắng; dùng cổng SMTP giả, không có thư thật.
- **Nhãn:** vector Code 128 (chuỗi, tổng kiểm, chuyển bộ B/C), QR (so với vector tham chiếu); trình duyệt thật: mở `/in-nhan`, in ra PDF bằng Chromium (`page.pdf`) và đo ô, lề trong dung sai 0,5 mm; mã vạch kiểu cuốn tên quá dài vẫn nằm trong ô.
- **Authority:** gộp rồi hoàn tác cho đúng dữ liệu cũ (so sánh toàn bộ `contribution`, `instance_subject`, `variants`); `was_linked_to_into` đúng khi biểu ghi đã nối sẵn; `stale_preview`; `person_conflict`; hai người cùng gộp một cặp; OAI `ListRecords from=` trả lại biểu ghi công khai sau gộp đề mục và **không** đổi `dc.contributor.author`; nhập lại MARC authority không nhân đôi; trường B không thấy authority trường A (RLS, `99-ranh-gioi.sql`).
- **ERM:** nhập KBART lặp không nhân đôi, dòng lỗi báo đúng dòng; nhắc hạn phát một lần dù hai worker; `open`: chặn `evil.example`, `//`, `@`, `%0d%0a`, đích không thuộc `resource_domain`, hết hạn đăng ký, cờ tắt; chuyển hướng đúng URL mong đợi.
- **Tải:** gộp 5.000 liên kết không làm relay tắc (đo thời gian, ghi vào PR).
- **Chưa kiểm được:** EZproxy thật, tệp KBART thật của nhà cung cấp, máy in nhãn thật và độ đúng lề, MARC authority của Thư viện Quốc gia, VIAF/id.loc.gov thật; ghi rõ trong mô tả PR mục "Chưa kiểm tra được".

## 9. Kế hoạch PR và commit

Sáu PR vào `develop`, dưới khoảng 800 dòng không tính bài thử; PR bắt đầu từ `develop` mới nhất, theo [quy trình](../quy-trinh-song-song.md). Hỏi người dùng trước khi mở và gộp ([AGENTS.md](../../AGENTS.md#git)). Thứ tự ưu tiên giảm rủi ro conflict: nhãn trước (không schema).

| PR | Nội dung | Vùng tệp sở hữu | Ước dòng |
|---|---|---|---|
| 1 | In nhãn và thẻ: `code128.ts`, QR, mẫu, `modules/label`, màn hình `/in-nhan`, nút từ `item-list.tsx` | `apps/api/src/modules/label/**`, `apps/admin/src/lib/nhan/**`, `apps/admin/src/features/in-nhan/**`, `apps/admin/src/app/in-nhan/**` | ~600 |
| 2 | Authority lõi: `22-authority.sql`, verify, migration, CRUD, tìm kiếm, `authority_ref`, màn hình `/authority` | `modules/catalog/authority/**` (tệp mới), `docs/database/**` (tệp số 22) | ~700 |
| 3 | Gộp, hoàn tác, nối biểu ghi: xem trước, áp dụng, `touchInstances`, `authorityId` ở biểu mẫu và `record-editor.tsx`, màn hình `/authority/gop` | `modules/catalog/authority/merge*.ts`, sửa `record-form.ts`, `cataloging.service.ts` (`writeParts`), `record-editor.tsx` | ~750 |
| 4 | ILL: `44-ill.sql`, module `ill`, trigger `UL206`, màn hình, mục tài khoản bạn đọc, việc nền | `modules/ill/**`, `apps/admin/src/features/lien-thu-vien/**`, `apps/web/src/features/lien-thu-vien/**`, `packages/contracts/src/events/ill.ts` | ~800 (cắt phần web sang commit riêng nếu vượt) |
| 5 | ERM: `51-erm.sql` (licence, term, agreement), nhắc hạn, màn hình `/csdl-mua/hop-dong` | `modules/eresource/licence*.ts`, `renewals.ts` (tệp mới), `apps/admin/src/features/hop-dong-csdl/**` | ~750 |
| 6 | KBART và proxy: `kbart.ts`, `proxy.ts`, `GET /v1/eresources/:id/open`, hai tab còn lại | `modules/eresource/kbart.ts`, `proxy.ts` | ~600 |
| 7 (tuỳ chọn) | Nhập MARC authority, VIAF/LCSH, khung DDC và Cutter | `modules/catalog/authority/import*.ts`, `lookup.ts` | ~600 |

PR 1, 2, 4, 5 độc lập nhau, chạy song song được; PR 3 sau 2; PR 6 sau 5; PR 4 nên sau khi T2 gộp xong (đã gộp, `circulation-nang-cao.md` ghi "Đã làm").

**Tệp dùng chung phải đụng** (khai ở "Tệp dùng chung đã sửa" của PR, kiểm bằng `node scripts/kiem-tep-dung-chung.mjs`):

- `apps/api/src/modules/catalog/catalog.module.ts` (đăng ký controller và provider authority, PR 2, 3; `Collections` đã làm kiểu này).
- `apps/api/src/modules/catalog/cataloging.service.ts`, `record-form.ts`, `apps/admin/src/components/record-editor.tsx`, `item-list.tsx` (PR 1, 3). **Không** sửa `catalog/public.ts` (theo `scripts/kiem-tep-dung-chung.mjs` thì sửa là báo): hàm cho module khác gọi đặt ở `catalog/public/authority.ts` (mới) nếu cần.
- `apps/api/src/modules/circulation/` (một dòng ánh xạ lỗi `UL206`, PR 4); thread mượn trả đã gộp, hỏi người điều phối.
- `apps/api/src/modules/eresource/eresource.module.ts` (đăng ký provider mới, PR 5, 6).
- `package.json` / `pnpm-lock.yaml` (PR 1: thư viện QR, nếu chọn dùng).
- `docs/database/migrations/` (ba tệp mới) và giữ chỗ số trong `docs/ke-hoach/chia-thread.md` (**không sửa**, đề nghị người điều phối).
- Không sửa `README.md`, `docs/12-tien-do.md`, `99-bao-ve.sql`, `baseline.sql`, `access/decide.ts`.

**Tránh conflict với F1 và A đến E:** (a) Đợt A (browse theo tác giả, chủ đề, facets thêm) sẽ đọc authority; thống nhất trước: nhóm theo `authority_id` khi có, nếu không thì theo `display_name`, và đọc qua `catalog/public/authority.ts`, không viết SQL riêng; (b) Đợt B (thống kê tải, SUSHI) có thể đụng `eresource`: chỉ thêm tệp mới, tên bảng khác; (c) Đợt E ("Dữ liệu của tôi") cần thêm `ill.request` vào xuất và xoá dữ liệu cá nhân: báo thread E; (d) F1 (nếu là serials/bổ sung) có thể muốn số 43/46 và `eresource`/`catalog public/draft.ts`; số 44 giữ cho ILL, hỏi trước khi làm PR 4.

Mỗi commit một việc, thông điệp tiếng Việt, ví dụ: "Authority: bảng, migration và kiểm tra CSDL", "Authority: gộp có xem trước và hoàn tác".

## 10. Giả định chờ xác nhận

1. ILL chỉ trong trường và với bên ngoài qua email/biểu mẫu; chưa trao đổi tự động; trường khác dùng UniLib coi là bên ngoài tới khi có `lien-truong.md`.
2. Phí ILL chỉ ghi trong yêu cầu, thu ngoài hệ thống; ghi vào sổ cái chờ thread thanh toán mở rộng `kind`.
3. Hạn mức 5 yêu cầu đang mở mỗi bạn đọc; ẩn danh yêu cầu ILL sau 180 ngày; nhắc 2 ngày trước hạn.
4. In nhãn bằng CSS print ở trình duyệt, không PDF máy chủ; mẫu nhãn là mã, không cấu hình theo trường; khổ trong mục 3.2 cần đối chiếu với giấy nhãn thật của thư viện.
5. Chấp nhận thêm một thư viện QR (MIT); nếu không, tự viết bộ mã hoá QR sẽ vượt ngân sách PR 1.
6. Không đóng gói bảng DDC, Cutter–Sanborn; khung phân loại do trường nhập.
7. Hoàn tác gộp trong 30 ngày; tối đa 5.000 liên kết mỗi lần gộp; gộp mặc định không đổi `display_name`.
8. Chỉ thêm vai trò `ill_librarian` và `authority_manager`; mọi thứ khác dùng vai trò sẵn.
9. Không thêm `kind` mới cho authority (hội nghị, thể loại): đổi CHECK ở `20-catalog.sql:127` cần migration thu gọn, để sau.
10. Proxy: trường đã có EZproxy hoặc dịch vụ tương đương và tự lo xác thực; danh sách điều khoản licence là danh sách tạm.
11. Số `22`, `44`, `51` và tên cờ do người điều phối xác nhận giữ chỗ.

## 11. Rủi ro

- **`writeParts` đã là điểm nóng**: sửa nối authority có thể conflict với Đợt A và C; PR 3 nhỏ, thêm đường mới chứ không đổi đường cũ, và làm sau khi hỏi người điều phối.
- Gộp sai gây đổi hàng loạt dữ liệu công khai: xem trước bắt buộc, `stale_preview`, hoàn tác, giới hạn kích thước; hoàn tác không đảm bảo trả được sửa tay sau đó.
- Gộp nhiều biểu ghi tạo bão `instance.updated` cho chỉ mục và webhook (mục 6).
- Trigger `UL206` trên `circulation.loan` có thể làm quầy hiện lỗi khó hiểu hoặc làm chậm lượt mượn (thêm một truy vấn): đo, thêm chỉ mục `(tenant_id, item_id) WHERE state IN ('approved','shipped') AND role = 'lender'`.
- Căn lề nhãn khác nhau giữa trình duyệt và máy in: có trang thử lề nhưng chưa có máy thật.
- Proxy sai cấu hình biến UniLib thành bàn đạp chuyển hướng: các lớp kiểm ở mục 7 và bài thử bắt buộc.
- Thông tin ILL, KBART, EZproxy, ISO 18626 lấy từ hiểu biết chung, có thể lệch chuẩn hiện hành: bắt buộc đọc lại nguồn trước PR liên quan.
- Phụ thuộc mới (QR) và tải hợp đồng/ERM làm thay đổi nhịp release của nhánh khác.

## 12. Đã làm / Chưa làm

**Đã làm:** tài liệu này, và phần in nhãn như dưới đây. Authority, ILL, ERM vẫn **chưa có mã**: không có bảng, API, màn hình nào của chúng tồn tại; những gì mục 3.3.1 và 3.4 nêu là hiện trạng đã kiểm trong mã (`catalog.authority`, `eresource.*`, `circulation.transfer`).

**Đã làm (PR 1, in nhãn và thẻ, nhánh `f2-nhan`):**

- `apps/admin/src/lib/nhan/code128.ts`: Code 128 thuần TypeScript, bộ B và tự sang bộ C (dãy chữ số từ 4 ở đầu hay cuối, từ 6 ở giữa, dãy lẻ thì chữ số đầu ở bộ B). Ký tự ngoài ASCII in được bị từ chối kèm vị trí. Bài thử `apps/admin/test/nhan/code128.test.mjs`: vector do JsBarcode sinh (chỉ ca hai bên chọn cùng bộ), tổng kiểm theo công thức, giải mã ngược bằng bộ giải mã tự viết, độ dài 11 module và số module vạch chẵn.
- QR: dùng `qrcode-generator` 2.0.4 (MIT, không phụ thuộc gì, `pnpm audit --prod` không báo lỗ hổng) ở `lib/nhan/qr.ts`, mức M, một kiểu cho cả chuỗi (chữ số, chữ-số hoa, hoặc byte). Hình vẽ do ta dựng từ ma trận. Bài thử `qr.test.mjs`: khớp từng ô với gói `qrcode` ở ca hai bên cùng chọn mặt nạ; các ca còn lại hai gói chọn mặt nạ khác nhau (cả hai hợp lệ), nên giữ ma trận đã được jsQR giải mã đúng lúc tạo vector làm mốc không đổi, kèm kiểm thông tin định dạng (BCH) và họa tiết định vị.
- API `modules/label` (chỉ đọc, không bảng mới): `GET /v1/labels/items` (`ids`, `barcodes`, `instanceId`, `sessionId` hoặc `libraryId` kèm `shelf`, `callFrom`, `callTo`), `GET /v1/labels/cards` (`ids`, `q`, `orgUnit`), `GET /v1/labels/libraries`. Vai trò như mục 3.2, giới hạn theo cơ sở của vai trò. Tối đa 500 nhãn (400 `too_many`), thẻ của người không `active` hay chưa có mã: 400 `person_not_active`. Audit `label.print` chỉ ghi số lượng, loại và cách chọn. Phần thêm so với bản mô tả: tham số `barcodes` (dán danh sách mã vạch), trả thêm `instanceId` và `webBase` (địa chỉ cổng bạn đọc từ `Addresses`) để dựng QR nhãn gáy `<webBase>/vi/tai-lieu/<id>`. Chọn theo `sessionId` là các cuốn đã quét trong đợt. Bài thử `apps/api/test/label.test.ts`.
- Màn hình `/in-nhan` (`features/in-nhan/`, nhóm menu `kho`): sáu mẫu ở `templates.ts`, CSS `@page` theo mẫu, xem trước đúng tỷ lệ mm (thu phóng bằng `zoom`), vị trí bắt đầu cho khổ A4, độ lệch ngang dọc, trang thử lề (ô đầu và ô cuối), nhớ lựa chọn ở `localStorage` (mẫu, lệch, vị trí bắt đầu). Mã có chữ có dấu bị bỏ và liệt kê; cảnh báo khi vạch quá mảnh. Nút "In nhãn" (kèm ô tích chọn) ở `item-list.tsx`. Cầu nối `app/api/in-nhan`.
- Bài thử trình duyệt thật `apps/admin/test/tinh-nang/in-nhan.mjs`: in ra PDF bằng Chromium, đúng khổ A4 và số trang, đo ô đầu của trang thử lề trong dung sai 0,5 mm (lệch cả khi có độ lệch người dùng chỉnh), mã vạch quá dài vẫn nằm trong ô, thẻ CR80. Chạy được khi `scripts/thu-chay.sh` chạy; ngoài ra đã chạy riêng một lần với API và ứng dụng thủ thư trên cổng riêng.
- `apps/admin` có script `test` (`node --test`) để `pnpm test` chạy bài thử Code 128, QR và chia trang.

**Chưa làm (phần nhãn):** `cutter.ts` (PR khác); in trực tiếp từ màn hình kiểm kê (hiện vào bằng `?dot=<mã đợt>` hoặc chọn đợt nếu có vai trò kiểm kê); khổ thẻ hay giấy khác ngoài sáu mẫu; mẫu dùng chung theo trường; máy in nhãn nhiệt và PDF máy chủ; chưa kiểm với máy in và giấy nhãn thật (độ đúng lề, kích thước giấy 65 ô và 24 ô cần đối chiếu); kích thước chữ và bố cục từng mẫu chưa có người dùng thật góp ý.

**Phần còn lại của đặc tả (chưa làm):** toàn bộ mục 3 đến 5 trừ phần nhãn (3.2) (6 PR trong mục 9 và PR 7 tuỳ chọn); NCIP và ISO 18626; ILL giữa các trường cùng hệ thống (chờ `lien-truong.md`); thu phí ILL qua sổ cái; SAML/Shibboleth; OpenURL resolver và biểu mẫu web; SUSHI; tải tệp hợp đồng quét; email nhắc hết hạn theo vai trò; thêm `kind` authority; xác minh các nguồn ở mục 2 ("chưa xác minh"); giữ chỗ số và cờ ở `chia-thread.md` do người điều phối.
**Đã làm (authority, PR 2 và 3):** tầng `22-authority.sql`, migration 0021, vai trò `authority_manager`, API `/v1/authority`, gộp có xem trước và hoàn tác 30 ngày, nối tên chuẩn trong biểu ghi, màn hình `/authority` và `/authority/gop`. Chưa có: nối lại hàng loạt, tuỳ chọn đổi tên hiển thị khi gộp, màn hình khung phân loại (đã có bảng), PR 7.

**Liên thư viện, đã làm (PR 4; với phần ILL thì đoạn này thay câu "chưa có mã" ở trên):** bảng `ill.partner`, `ill.request`, `ill.event` (`44-ill.sql`, migration `0020-ill.sql`), trigger UL206 hai chiều với `circulation.loan` và UL207 giữ thứ tự trạng thái; module `ill`, vai trò `ill_librarian` theo cơ sở, cờ `ill` mặc định tắt; API mục 3.1.4, thêm `GET /v1/ill/requests/:id` cho trang chi tiết; sự kiện, thư nhắc hạn cho bạn đọc, ẩn danh sau 180 ngày; quầy báo rõ khi cuốn đang cho thư viện khác mượn; màn hình `/lien-thu-vien` và mục "Liên thư viện của tôi"; thư soạn sẵn và phiếu in không có tên bạn đọc. UL206 chặn cả ở `received` của phía cho mượn, vì lúc đó sách đang ở đối tác. Dòng phía cho mượn đọc được trong cả trường, vì trigger ở quầy cần thấy; dòng đó không có dữ liệu bạn đọc. Việc bạn đọc tự làm chỉ ghi ở `ill.event`, không kèm mã người, để ẩn danh có tác dụng.

**Liên thư viện, chưa làm:** khai nguồn dữ liệu cá nhân (`PersonalDataSource` chưa có trong mã); đổi hạn trả sau khi đã nhận; đặt trước và điều chuyển chưa biết cuốn đang cho đối tác mượn; sự kiện quá hạn cho phía cho mượn (hiện chỉ tô trên màn hình); thư báo bạn đọc khi yêu cầu bị huỷ; cảnh báo điều khoản `ill_*` (chờ PR về giấy phép); bản tiếng Anh của mục trên cổng; dùng thử với thư viện đối tác thật.

**Đã làm (ERM, PR 5 và 6, nhánh `f2-erm`):** `51-erm.sql` + migration `0022-erm.sql` + `verify/51-erm.sql`; API `/v1/erm/*` (licence, điều khoản, thoả thuận, nhập KBART, tra nhan đề, cấu hình proxy và tên miền) dùng cờ `acquisitions` và vai trò `eresource_manager`; việc nền `renewals.ts` (hai sự kiện mới ở `packages/contracts/src/events/erm.ts`); `GET /v1/eresources/:id/open` sau cờ `eresource_proxy` (mặc định tắt); màn hình `/csdl-mua/hop-dong` (feature `hop-dong-csdl`); bài thử `apps/api/test/erm.test.ts`. KBART nhận cả tệp gzip (trình duyệt nén trước) để tệp 20 MB lọt giới hạn thân yêu cầu 10 MB của API và cầu nối; chế độ `campus` hiện trả 409 `campus_only` (UniLib không biết IP khuôn viên). **Chưa làm của ERM:** bài thử trình duyệt thật cho màn hình, EZproxy và tệp KBART thật chưa kiểm, hiển thị cảnh báo điều khoản `ill_*` ở màn hình ILL (chờ PR 4), liên kết "Mở" cho bạn đọc ở trang web, OpenURL.

**Chưa làm:** toàn bộ mục 3 đến 5 (6 PR trong mục 9 và PR 7 tuỳ chọn); NCIP và ISO 18626; ILL giữa các trường cùng hệ thống (chờ `lien-truong.md`); thu phí ILL qua sổ cái; SAML/Shibboleth; OpenURL resolver và biểu mẫu web; SUSHI; tải tệp hợp đồng quét; email nhắc hết hạn theo vai trò; PDF máy chủ và máy in nhãn nhiệt; mẫu nhãn dùng chung theo trường; thêm `kind` authority; xác minh các nguồn ở mục 2 ("chưa xác minh"); giữ chỗ số và cờ ở `chia-thread.md` do người điều phối.
