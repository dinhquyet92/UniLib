# Tạp chí định kỳ và bổ sung đủ chu trình (đợt F1)

Đặc tả cho ba việc: (1) **Serials** (tạp chí in/điện tử: đăng ký, dự báo số, nhận số, đòi số, đóng tập, holdings); (2) **bổ sung đủ chu trình** (nhà cung cấp, quỹ nhiều cấp, năm tài chính, hoá đơn, tệp đơn đặt); (3) **đề nghị mua từ bạn đọc và giảng viên**. Nối tiếp [mua bổ sung](acquisition.md) và [cơ sở dữ liệu mua](eresource.md). Viết ngày 28/12/2026; **chưa có mã**. Lỗ hổng này do [rà soát](../ke-hoach/chia-thread.md) ghi là "THIẾU" (serials) và "MỘT PHẦN" (bổ sung: thiếu nhà cung cấp, hoá đơn, nhiều quỹ, bạn đọc chưa đề nghị mua được; `/tmp/ra-soat.md:75-76`, đợt F ở `:142`). Chỗ ghi **Giả định** là mặc định do nhóm phát triển chọn, đổi được mà không sửa thiết kế.

Cờ theo trường: `serials` (mới, mặc định tắt, khai ở module `serial`); phần bổ sung dùng cờ `acquisitions` có sẵn (`acquisitions.ts:14`, khai ở `acquisition.module.ts:65`). Cờ tắt thì `GET` trả `enabled: false`, thao tác ghi trả 409 `feature_off` như `acquisitions.ts:45-47`.

## 1. Phạm vi và điều không hứa

- **Có:** các việc ở mục 3 và 4. Số tiền là đồng, số nguyên (như `45-acquisition.sql:9`).
- **Không hứa:**
  - Không tự gửi thư, EDI hay API cho nhà cung cấp. Đơn đặt và thư đòi số ra dưới dạng **tệp CSV** (và trang in HTML) để thủ thư gửi; PDF dựng sẵn và EDIFACT chỉ nêu ở mục 3.6, chưa làm. Lý do: `Notifier.send` chỉ nhận `personId` (`notify.ts:128-135`, `:161`), nhà cung cấp không phải người dùng.
  - Không có cổng xuất sang phần mềm kế toán; chỉ nêu điểm nối ở mục 3.7.
  - Không dự báo được tạp chí bất thường (xuất bản theo đợt, gộp số): thủ thư sửa tay từng số, hệ thống chỉ dự báo theo công thức đều.
  - Số tạp chí điện tử chỉ **ghi nhận và nhắc**, không tự lấy tệp, không tải toàn văn (không thay ERM; xem mục 6).
  - Không quản lý bản quyền gói tạp chí điện tử (KBART/eHoldings), không ILL, không in nhãn: để các đợt F sau.
  - MFHD chỉ ở mức **tóm tắt holdings 853/863 xuất ra**, không lưu biểu ghi MARC Holdings đầy đủ (mục 3.2).
- Kế toán trường, ngân sách nhà nước: chưa có thông tin nghiệp vụ thật. Năm tài chính **giả định trùng năm dương lịch**, như `currentYear()` ở `acquisitions.ts:17`.

## 2. Nguồn ngoài

| Nguồn | Lấy gì | Trạng thái |
|---|---|---|
| [Koha manual, Serials](https://koha-community.org/manual/latest/en/html/serials.html) | Subscription gắn vendor, bản ghi và thư viện; tần suất theo đơn vị (ngày, tuần, tháng, năm) × số số mỗi đơn vị; mẫu đánh số với biến `{X}{Y}{Z}`; trạng thái Expected, Arrived, Late, Missing (không nhận, hết hàng, hỏng, mất), Claimed, Not available; grace period; báo cáo Claims theo vendor, xuất CSV; Out for binding, Bound; tạo item khi số đến | đã đọc |
| [FOLIO Serials](https://docs.folio.org/docs/acquisitions/serials/) | Mỗi serial một mẫu xuất bản đang dùng; sinh "predicted pieces" cho ít nhất một năm; piece chia sẻ với Receiving; đánh dấu supplement | đã đọc |
| [FOLIO Claiming](https://docs.folio.org/docs/acquisitions/claiming/) | Late chỉ hiện khi bật claiming và có ngày dự kiến; Send claim chuyển Late sang Claim sent; Delay claim, Unreceivable; gửi bằng tệp CSV/EDI tải về hoặc FTP | đã đọc |
| [FOLIO Finance](https://docs.folio.org/docs/acquisitions/finance/) | Fiscal year, ledger, fund (bền qua các năm), group, budget, allocation, encumbrance, rollover (nên chạy thử) | đã đọc 100.000 ký tự đầu; phần cuối trang chưa đọc |
| [FOLIO Invoices](https://docs.folio.org/docs/acquisitions/invoices/) | Open, Reviewed, Approved, Paid, Cancelled; dòng hoá đơn nối dòng đơn đặt; số tiền mỗi dòng phải chia hết vào quỹ trước khi duyệt; adjustment (vận chuyển, thuế); duyệt tạo voucher | đã đọc |
| [FOLIO Acquisitions](https://docs.folio.org/docs/acquisitions/) | Phạm vi: quỹ, đơn, nhận, thanh toán, tổ chức/vendor; EDIFACT ở mục "Additional topics" | trang tổng quan; nội dung EDIFACT **chưa xác minh** |
| [MARC21 Holdings 853](https://www.loc.gov/marc/holdings/hd853855.html) | 853 mô tả caption và chu kỳ: `$8` nối với 863, `$a` `$b` caption cấp 1, 2, `$i` `$j` caption niên đại, `$w` tần suất (m, q, a hay số), `$x` đổi lịch; chỉ thị 1 về nén/mở rộng, chỉ thị 2 về đánh giá caption | đã đọc |
| [MARC21 Holdings 863](https://www.loc.gov/marc/holdings/hd863865.html) | 863 là holdings theo 853: `$8` nối, `$a` `$b` giá trị đánh số, `$i` `$j` niên đại (tháng 01-12, mùa 21-24), `$z` ghi chú công khai (ví dụ số thiếu), `$x` ghi chú nội bộ; lặp được | đã đọc |
| [ISSN](https://www.issn.org/understanding-the-issn/what-is-an-issn/) | 8 chữ số, chữ cuối kiểm theo modulo 11, có thể là X; gắn với nhan đề, đổi nhan đề đáng kể thì ISSN mới; có bản in và bản điện tử | đã đọc; ISSN-L và cách cấp ISSN riêng cho bản điện tử **chưa xác minh** |
| NISO (SERU, ONIX for Serials), tiêu chuẩn EDIFACT (QUOTES/ORDERS/INVOIC) | Chỉ nêu tên cho cổng sau này | **chưa xác minh**, không đọc trong phiên |

Chuẩn hoá ISSN trong mã có sẵn: `marc/mapping.ts:88` (trường 022). `kind = 'journal'` đã có ở `20-catalog.sql:16` và ánh xạ `'as'` ở `mapping.ts:28`.

## 3. Thiết kế

### 3.1. Mô hình dữ liệu

```mermaid
erDiagram
  catalog_instance ||--o{ serial_subscription : "biểu ghi tạp chí (kind=journal)"
  acquisition_vendor ||--o{ serial_subscription : "nhà cung cấp"
  serial_subscription ||--|| serial_pattern : "chu kỳ"
  serial_subscription ||--o{ serial_issue : "từng số"
  serial_issue ||--o| catalog_item : "bản in của số"
  serial_issue ||--o{ serial_claim : "đòi số"
  serial_binding ||--o{ serial_issue : "đóng tập"
  serial_binding ||--o| catalog_item : "bản in của tập"
  acquisition_vendor ||--o{ acquisition_invoice : "hoá đơn"
  acquisition_invoice ||--o{ acquisition_invoice_line : "dòng"
  acquisition_invoice_line }o--o| acquisition_request : "dòng đơn đặt"
  acquisition_invoice_line }o--o| serial_subscription : "tiền đăng ký"
  acquisition_invoice_line }o--|| acquisition_fund : "quỹ"
  acquisition_fund ||--o{ acquisition_fund : "quỹ cha"
  acquisition_person_suggestion }o--o| acquisition_request : "chuyển thành"
```

Bảng mới (tên đã giữ chỗ, cột chi tiết ở mục 5):

- **`acquisition.vendor`**: mã, tên, loại (`publisher`, `agent`, `aggregator`, `other`), email, điện thoại, địa chỉ, mã số thuế, email nhận đòi số, định dạng đơn mặc định (`csv`, `pdf`, `edifact`), `active`. Thay cho chuỗi tự do `purchase_order.vendor` (`45-acquisition.sql:20`) và `eresource.resource.provider` (`47-eresource.sql:9`); hai cột cũ **giữ nguyên**, vendor nối bằng bảng liên kết (mục 5).
- **`serial.subscription`**: `instance_id` (biểu ghi `journal`), `vendor_id`, `medium` (`print`, `electronic`, `both`), `status` (`active`, `paused`, `cancelled`, `expired`), `starts_on`, `ends_on`, `library_id` (nơi nhận), `call_number`, `loan_type` (mặc định `reference`), `loan_after_days` (null: không đổi), `create_item`, `barcode_prefix`, `grace_days` (mặc định 7), `claim_after_days` (mặc định 21), `max_claims` (mặc định 3), `url` (số điện tử), `price`.
- **`serial.pattern`** (một dòng mỗi subscription): `freq_unit` (`day`, `week`, `month`, `quarter`, `year`), `issues_per_unit`, `units_per_issue` (như Koha), `enum1_caption` (`v.`), `enum2_caption` (`no.`), `enum2_per_enum1` (số số mỗi tập; null: không chia tập), `chron_caption`, `skip_months int[]` (tháng không phát hành), `first_expected`, `first_enum1`, `first_enum2`, `lead_days` (ngày từ phát hành đến thư viện nhận được).
- **`serial.issue`**: `subscription_id`, `seq`, `enum1`, `enum2`, `chron_year`, `chron_month`, `label` (hiển thị "v.12 no.3 (2026-03)"), `kind` (`regular`, `supplement`, `combined`, `index`), `expected_on`, `received_on`, `status`, `item_id`, `binding_id`, `claim_count`, `receive_key`, `note`.
- **`serial.claim`**: `issue_id`, `vendor_id`, `sent_by`, `sent_at`, `channel` (`file`, `email_manual`, `phone`), `reply_note`, `replied_at`.
- **`serial.binding`**: `subscription_id`, `volume_label`, `status` (`collecting`, `out`, `bound`), `sent_on`, `returned_on`, `vendor_id`, `cost`, `item_id` (bản in của tập đóng).
- **`acquisition.fiscal_year`**: `year` (khớp `acquisition.budget.year`, `45-acquisition.sql:8`), `starts_on`, `ends_on`, `status` (`planned`, `open`, `closed`).
- **`acquisition.fund`**: `code`, `name`, `fiscal_year`, `parent_id` (tối đa 3 cấp), `unit_code` (khoa, tuỳ chọn, `iam.org_unit`), `allocated`, `status` (`active`, `frozen`, `closed`).
- **`acquisition.request_fund`**: `request_id` → `fund_id` (một đề nghị một quỹ), để không sửa bảng `request`.
- **`acquisition.order_vendor`** (`order_id` → `vendor_id`) và **`acquisition.order_dispatch`** (mỗi lần xuất tệp đơn: định dạng, người xuất, giờ, băm tệp).
- **`acquisition.invoice`**: `vendor_id`, `invoice_no`, `invoice_date`, `due_date`, `fiscal_year`, `extra_amount` (vận chuyển, thuế), `total`, `status` (`open`, `approved`, `paid`, `cancelled`), `approved_by`, `paid_by`, `paid_on`, `payment_ref`.
- **`acquisition.invoice_line`**: `invoice_id`, `line_no`, một trong `request_id` / `subscription_id` / `eresource_subscription_id` / không có (chi khác), `description`, `quantity`, `unit_price`, `amount`, `fund_id`.
- **`acquisition.person_suggestion`**: đề nghị mua của bạn đọc (mục 3.5).

**Quan hệ với ngân sách khoa có sẵn.** `acquisition.budget` và `Acquisitions.spendByUnit()` (`public/spend.ts:17`, `:40-46`) **giữ nguyên chữ ký và kết quả**; T10 đọc hàm đó (`chia-thread.md` mục 4). Quỹ là lớp **thêm** cho các khoản không theo khoa (tạp chí, cơ sở dữ liệu, phí chung): `fund.unit_code` đặt thì quỹ thuộc khoa đó. Duyệt đề nghị vẫn chỉ kiểm ngân sách khoa như `acquisitions.ts:161-169`; quỹ kiểm ở bước **gán quỹ** (mục 3.4). Hàm mới `spendByFund(năm)` ở `acquisition/public/fund-spend.ts` (tệp mới).

### 3.2. Dự báo, nhận số và holdings

- **Dự báo** là hàm thuần `nextIssue(pattern, trước)` không đụng CSDL (dễ thử): từ `first_expected` cộng `units_per_issue / issues_per_unit` đơn vị, bỏ `skip_months`, tăng `enum2`, hết `enum2_per_enum1` thì tăng `enum1` và đưa `enum2` về 1. `POST .../forecast {until}` sinh các số `expected` đến `until` (mặc định 12 tháng, như FOLIO "ít nhất một năm"); gọi lại không sinh trùng nhờ ràng buộc `UNIQUE NULLS NOT DISTINCT (tenant, subscription, enum1, enum2, kind)`. Việc nền hằng ngày kéo dài đường chân trời cho subscription `active`. Đổi `pattern` chỉ xoá và sinh lại các số còn `expected`.
- **Nhận số (check-in):** `receive` đặt `arrived`, `received_on`; nếu `create_item` thì tạo bản in qua `catalog/public/item.ts` (tệp mới, hàm `createItem`, mẫu như `catalog/public/draft.ts:67`): mã vạch nhập hoặc quét, bỏ trống thì `<barcode_prefix>-<seq>`; thư viện, số gáy, `loan_type` lấy từ subscription. `reference` = đọc tại chỗ (`desk.ts:553-554`, `rules.ts:58` luật `maxLoans: 0`); số có thể mượn thì `standard` hay `short`. `loan_after_days`: việc nền đổi `loan_type` của bản in số cũ từ `reference` sang `standard` qua `catalog/public/item.ts` (**Giả định**: mặc định tắt). Gửi lại cùng `requestKey` không nhận hai lần (như `receipt.request_key`, `45-acquisition.sql:69`).
- **Số điện tử** (`medium` `electronic` hay `both`): nhận số chỉ đặt `arrived`, không tạo bản in; `url` hiện trên màn hình.
- **Holdings tóm tắt:** hàm `holdings(subscriptionId)` tính **khi đọc** (không lưu): gom các số `arrived`/`bound` thành khoảng liên tục, ví dụ `v.12:no.1-6 (2026:01-06)`; số thiếu ghi vào ghi chú công khai. Xuất MARC Holdings **ở mức 853 + 863**: một 853 (`$8 1`, `$a` `$b` caption, `$i` `$j` niên đại, `$w` suy từ `freq_unit`) và các 863 (`$8 1.n`, `$a` `$b` `$i` `$j`, `$z` số thiếu). Không có 866/867 và không nén/mở rộng tự động (chỉ thị 1 để `0`). Chuẩn hoá `$w` từ mọi chu kỳ bất thường chưa làm; chu kỳ khác `w d m q a` đặt `$w` số (hay bỏ) và ghi vào `$z` (**Giả định**).

### 3.3. Máy trạng thái số báo

```mermaid
stateDiagram-v2
  [*] --> expected: dự báo
  expected --> arrived: nhận số
  expected --> late: quá expected_on + grace_days (việc nền)
  late --> arrived: nhận số
  late --> claimed: gửi đòi (claim_count + 1)
  claimed --> arrived: nhận số
  claimed --> late: quá claim_after_days mà chưa trả lời, chưa quá max_claims
  late --> missing: xác nhận không có
  claimed --> missing: nhà cung cấp báo hết hàng, hay quá max_claims
  expected --> unavailable: không phát hành, thủ thư ghi lý do
  late --> unavailable
  arrived --> bound: đóng tập
  bound --> [*]
  missing --> arrived: nhận bù muộn
```

Quy tắc: chỉ đi theo các cạnh trên (mỗi cạnh một câu `UPDATE ... WHERE status = <cũ>`, hai người bấm cùng lúc thì một người thấy `wrong_status`, như `acquisitions.ts:147`); `missing` mang lý do (`never_received`, `sold_out`, `damaged`, `lost`, theo Koha); `arrived` → `bound` chỉ khi số đã gắn vào một `binding` ở trạng thái `bound`.

### 3.4. Bổ sung đủ chu trình

```mermaid
flowchart LR
  A[Đề nghị] -->|duyệt: ngân sách khoa| B[Đã duyệt] -->|gán quỹ: kiểm quỹ| C[Đã gán quỹ] --> D[Đơn đặt + nhà cung cấp] --> E[Tệp đơn CSV] --> F[Nhận hàng] --> G[Hoá đơn] -->|duyệt, chia hết vào quỹ| H[Đã duyệt] --> I[Đã thanh toán]
```

- **Quỹ nhiều cấp.** Tổng `allocated` của quỹ con ≤ `allocated` của quỹ cha; kiểm trong giao dịch có khoá dòng quỹ cha (cùng cách khoá dòng ngân sách ở `acquisitions.ts:160-164`). Quỹ cha không gán trực tiếp cho đề nghị hay dòng hoá đơn. Quỹ không được là cha của chính nó, kể cả qua nhiều cấp (trigger, mẫu `20-catalog.sql:193`).
- **Gán quỹ** (`request_fund`): chặn nếu `committed + expended + đề nghị này > allocated` của quỹ **và mọi quỹ tổ tiên**. Cam kết (`committed`) = số bản chưa nhận × giá dự kiến, như `spend.ts:28`. Đã chi (`expended`) của một đề nghị = tổng dòng hoá đơn **đã duyệt** nếu có, chưa có thì giá trị đã nhận; không cộng hai lần.
- **Hoá đơn.** `open` → `approved` → `paid`; `cancelled` từ `open` hoặc `approved`. Duyệt chỉ khi tổng dòng + `extra_amount` = `total`, mọi dòng có quỹ còn mở, quỹ không `frozen`, năm tài chính `open`, và người duyệt khác người nhập (**Giả định**, như `approved_by <> requested_by` ở đặc tả mượn trả). Dòng nối đề nghị: đề nghị phải đã `ordered` hay `received` và đơn cùng nhà cung cấp; lệch thì báo, không chặn (FOLIO cũng chỉ hỏi xác nhận). Tổng `quantity` đã lập hoá đơn của một đề nghị không vượt số đã nhận.
- **Đóng/mở năm tài chính.** `planned` → `open` → `closed`. Đóng năm: chặn nếu còn hoá đơn `open`; đề nghị chưa nhận **không** bị đóng theo, chúng giữ `year` lúc duyệt (`acquisition.md:25`). `closed` không nhận quỹ, hoá đơn, gán quỹ mới; mở lại chỉ vai trò `acquisitions` kèm lý do, có nhật ký. **Rollover**: sao cấu trúc quỹ sang năm sau, `allocated` sao từ năm cũ để sửa tay; **không** tự chuyển số dư (**Giả định**).
- **Đơn đặt gửi nhà cung cấp.** Gán vendor cho đơn (`order_vendor`), rồi `GET /v1/orders/:id/file?format=csv` dựng CSV: số đơn, vendor, các dòng (ISBN, nhan đề, số bản, đơn giá dự kiến); mỗi lần xuất ghi `order_dispatch`. Trang in HTML thay PDF trước mắt.

### 3.5. Đề nghị mua của bạn đọc và giảng viên

- Biểu mẫu web ở tài khoản bạn đọc: loại (`book`, `journal`, `database`, `other`), nhan đề, tác giả, nhà xuất bản, năm, ISBN hoặc ISSN, đường dẫn, lý do, khoa (tuỳ chọn). Không có giá: thủ thư điền khi chuyển thành đề nghị.
- **Vòng đời:** `submitted` → `reviewing` → `accepted` (tạo một `acquisition.request` qua `acquisition/public/requests.ts`, tệp mới; ghi `request_id`) | `declined` (bắt buộc lý do) | `duplicate` (trỏ `instance_id` đã có) ; bạn đọc rút được khi còn `submitted` (`withdrawn`).
- **Gợi ý trùng:** khi gõ ISBN hay nhan đề, `GET /v1/suggestions/check` trả tối đa 5 biểu ghi **công khai** trùng (`catalog/public/lookup.ts`, tệp mới; ISBN chính xác, nhan đề theo `catalog.title_key`, `20-catalog.sql:50`) kèm đường dẫn trang tài liệu. Không hiện biểu ghi `staff` (đang biên mục), để không lộ việc đang mua. Phía thủ thư thấy thêm đề nghị khác cùng ISBN (kể cả `acquisition.request` chưa huỷ) khi duyệt.
- **Chống lạm dụng** (hằng số trong mã, **Giả định**): chỉ tài khoản đã nối hồ sơ (`@Access('member')`, mẫu `payment.module.ts:26`); tối đa 3 đề nghị đang chờ và 10 đề nghị mỗi 30 ngày mỗi người (giảng viên 20); cùng người cùng ISBN không gửi lại trong 180 ngày; độ dài trường bị chặn như `acquisitions.ts:101-110`; `requestKey` chống gửi hai lần; đếm trong giao dịch có khoá dòng người nên hai tab cùng gửi không vượt hạn mức. Giới hạn theo IP thuộc đợt D (rate limit); chưa có thì không hứa.
- **Trả lời bằng thông báo.** Mẫu `suggestion_decided` (khai bằng `declareTemplate`, `notify.ts:123`) gửi khi `accepted`, `declined`, `duplicate`; thư **không chứa nhan đề** (quy tắc ở `notification.md` mục 2) và không chứa lời nhắn của thủ thư, chỉ trạng thái và liên kết về `/tai-khoan/de-nghi-mua`. Consumer của `vn.edu.unilib.order.received.v1` (`acquisition.md:41`) gửi mẫu `suggestion_arrived` ("sách bạn đề nghị đã về") khi đề nghị gốc nhận xong; dùng `@EventConsumer` (mẫu `notification/consumers.ts:30`), huỷ bằng `notifier.cancel(ref)` (`notify.ts:171`) nếu đề nghị bị huỷ.
- Nhật ký tìm kiếm không ra kết quả (`discovery/public/unmet.ts:14-23`) vẫn là gợi ý mua cho thủ thư, **không** tự tạo đề nghị của bạn đọc.

### 3.6. API (`/v1/...`)

Vai trò ở mục 7. Mọi endpoint khai `@Access`.

| Gọi | Vai trò | Việc |
|---|---|---|
| `GET`, `POST /v1/serials/subscriptions`; `GET`, `PUT .../:id`, `POST .../:id/cancel` | `serials_clerk` | Danh sách (lọc theo trạng thái, có số chậm), tạo, sửa, huỷ |
| `PUT /v1/serials/subscriptions/:id/pattern` | `serials_clerk` | Đặt chu kỳ; trả 5 số dự kiến để xem thử, chưa ghi |
| `POST /v1/serials/subscriptions/:id/forecast` | `serials_clerk` | `{until}` |
| `GET /v1/serials/subscriptions/:id/issues` | `serials_clerk` | Các số, lọc trạng thái |
| `POST /v1/serials/issues/:id/receive` | `serials_clerk` | `{receivedOn, barcode?, requestKey, note}` |
| `POST /v1/serials/issues/:id/status` | `serials_clerk` | `{to: 'missing'/'unavailable', reason, note}` |
| `POST /v1/serials/issues/:id/claim`, `GET /v1/serials/claims?vendor=` (CSV với `Accept: text/csv`) | `serials_clerk` | Ghi một lần đòi; xuất danh sách đòi theo vendor |
| `POST /v1/serials/subscriptions/:id/bindings`, `.../bindings/:id/send`, `.../return` | `serials_clerk` | Gom số, gửi đóng, nhận tập về (tạo bản in của tập, bản in từng số thành `withdrawn` qua `catalog/public/item.ts`) |
| `GET /v1/serials/subscriptions/:id/holdings` | `serials_clerk`; `?public=1` không cần vai trò (mục 6) | Tóm tắt và 853/863 |
| `GET`, `POST`, `PUT /v1/vendors` | `acquisitions` | Nhà cung cấp; không xoá, chỉ `active = false` |
| `GET`, `POST`, `PUT /v1/funds`; `POST /v1/funds/rollover`; `PUT /v1/acquisitions/requests/:id/fund` | `acquisitions` | Quỹ, rollover, gán quỹ |
| `GET`, `POST /v1/fiscal-years`, `POST .../:year/close`, `.../open` | `acquisitions` | Năm tài chính |
| `GET`, `POST`, `PUT /v1/invoices`; `.../:id/approve`, `.../pay`, `.../cancel` | `acquisitions` | Hoá đơn; `approve` và `pay` cần khác người nhập |
| `PUT /v1/orders/:id/vendor`; `GET /v1/orders/:id/file?format=csv` | `acquisitions` | Gán vendor, xuất tệp đơn |
| `POST /v1/suggestions` `{..., requestKey}`; `GET /v1/suggestions` (của mình); `POST .../:id/withdraw`; `GET /v1/suggestions/check` | `member` | Bạn đọc |
| `GET /v1/suggestion-queue`; `POST /v1/suggestion-queue/:id/accept`, `decline`, `duplicate` | `acquisitions` | Hàng chờ của thủ thư |

Lỗi theo mẫu `{ code, message }` (`acquisitions.ts:20`): `feature_off`, `wrong_status`, `over_budget`, `over_fund`, `fund_frozen`, `year_closed`, `invoice_unbalanced`, `same_person`, `idempotency_mismatch`, `limit_reached`, `duplicate_recent`.

Sự kiện (không chứa nhan đề, gửi được qua webhook bằng `declareWebhookEvent`): `serial.issue_late.v1` (subject `serials/<mã>`; `subscriptionId`, `issueId`, `expectedOn`, `daysLate`), `serial.issue_arrived.v1`, `invoice.approved.v1` (`invoiceId`, `vendorId`, `total`, `fiscalYear`), `invoice.paid.v1`. Kiểu ở `packages/contracts/src/events/serial.ts` và `invoice.ts` (tệp mới; `exports` dùng ký tự thay thế nên không sửa `package.json`). Phát bằng `emitter` cùng giao dịch, như `acquisitions.ts:226`.

### 3.7. Điểm nối kế toán (chỉ nêu)

`invoice.approved.v1` và `invoice.paid.v1` đủ cho một consumer hay webhook đẩy sang phần mềm kế toán. Bảng ánh xạ quỹ ↔ mã mục lục ngân sách của trường (`fund.external_code`, **Giả định**: cột có sẵn, để trống) phải do trường cung cấp; chưa có thì không làm tệp xuất.

## 4. Màn hình

Ứng dụng thủ thư theo `apps/admin/src/features/<tên>/feature.ts` (mẫu `bo-sung/feature.ts`: `nav` có `order` cách 10, `home`), trang ở `apps/admin/src/app/<đường dẫn>/`. Phong cách A "học thuật, trang trọng" ([mục 9.4](../09-nhieu-truong.md)); đặc tả này không vẽ hình, chỉ nội dung và hành vi.

### 4.1. Tạp chí định kỳ (`/tap-chi`, vai trò `serials_clerk`)

- **Danh sách đăng ký:** cột nhan đề, ISSN, nhà cung cấp, loại (in/điện tử), trạng thái, số kế tiếp dự kiến, số chậm; lọc theo trạng thái, nhà cung cấp, "có số chậm". Nút "Thêm đăng ký": chọn biểu ghi `journal` có sẵn (tìm theo nhan đề hoặc ISSN) hoặc tạo biểu ghi mới qua màn hình biên mục.
- **Chi tiết một đăng ký** có ba thẻ:
  - *Chu kỳ và dự báo:* biểu mẫu chu kỳ, ô "xem thử 5 số" cập nhật ngay khi sửa, nút "Sinh số dự kiến đến ngày…".
  - *Nhận số:* bảng các số, mặc định lọc `expected` và `late` theo ngày dự kiến; mỗi dòng nút "Nhận số" mở hộp: ngày nhận (mặc định hôm nay giờ Việt Nam), mã vạch (hiện sẵn gợi ý), ghi chú. Nhận nhiều số một lần bằng cách chọn dòng. Sau khi nhận, dòng chuyển `arrived` và hiện mã vạch để in nhãn (chưa có in nhãn, mục 1).
  - *Số thiếu và đòi, Đóng tập:* tab đầu liệt kê `late`, `claimed`, `missing`, nút "Đòi số" (chọn nhiều số cùng vendor, ra CSV, ghi `claim` sau khi người dùng xác nhận đã gửi); tab sau gom các số `arrived` theo tập, tạo đợt đóng, ghi ngày gửi, ngày về.
- **Trạng thái:** mỗi số có nhãn chữ, không chỉ màu (`Chờ nhận`, `Chậm`, `Đã đòi`, `Đã nhận`, `Thiếu`, `Không phát hành`, `Đã đóng tập`). Cảnh báo chậm hiện đầu trang: "N số chậm quá hạn đòi".
- **Rỗng:** chưa có đăng ký → lời giải thích một câu và nút "Thêm đăng ký"; chưa có chu kỳ → thay bảng số bằng nút "Đặt chu kỳ".
- **Lỗi:** `wrong_status` (người khác vừa xử lý) → thông báo "Số này đã được xử lý, tải lại" và tự tải lại bảng; trùng mã vạch → báo ở ô mã vạch; cờ `serials` tắt → trang chỉ báo "Tính năng chưa bật" (như `/bo-sung`).
- **Tệp:** `features/tap-chi/feature.ts` (`order` 413), trang `app/tap-chi/**`.

### 4.2. Nhà cung cấp và hoá đơn (`/nha-cung-cap`, vai trò `acquisitions`)

- **Thẻ Nhà cung cấp:** danh sách, tìm theo tên/mã; biểu mẫu thêm sửa; "ngừng dùng" thay cho xoá; trang một vendor hiện đơn đặt, đăng ký tạp chí và hoá đơn của họ.
- **Thẻ Quỹ và năm tài chính:** cây quỹ theo năm (mỗi dòng: phân bổ, cam kết, đã chi, còn lại), chuyển năm, nút "Đóng năm" (liệt kê hoá đơn còn mở nếu bị chặn) và "Sao cấu trúc sang năm sau".
- **Thẻ Hoá đơn:** danh sách theo trạng thái, năm, vendor; nhập hoá đơn có số hoá đơn (bắt lỗi trùng theo vendor), ngày, các dòng thêm từ đề nghị đã nhận hoặc đăng ký tạp chí hoặc dòng tự do, chọn quỹ cho từng dòng; ô "còn lại phải chia" về 0 mới cho "Duyệt". "Thanh toán" hỏi số chứng từ và ngày. Hoá đơn đã duyệt chỉ huỷ được, không sửa dòng.
- **Đơn đặt:** ở thẻ riêng hay trong trang vendor: gán vendor, "Xuất tệp CSV", "In".
- **Rỗng/lỗi:** chưa có vendor → hướng dẫn thêm vendor trước; `over_fund`, `year_closed`, `invoice_unbalanced` hiện số tiền cụ thể (như `acquisitions.ts:168`); số tiền hiển thị theo `toLocaleString('vi')` (`acquisitions.ts:21`).
- **Tệp:** `features/nha-cung-cap/feature.ts` (`order` 414), `app/nha-cung-cap/**`. **Không sửa** `features/bo-sung/**` của T8.

### 4.3. Đề nghị mua (bạn đọc, `/tai-khoan/de-nghi-mua`)

- Phần "Đề nghị mua của tôi" trong trang tài khoản (`features/de-nghi-mua/account-section.tsx`, xuất `order` và component máy chủ; mẫu `thanh-toan/account-section.tsx`, `order = 310`): số đề nghị còn chờ, liên kết tới trang riêng.
- Trang riêng: biểu mẫu và danh sách của mình. Khi gõ ISBN/nhan đề, hiện khung "Thư viện đã có tài liệu này" kèm liên kết; vẫn cho gửi nếu bạn đọc nói cần thêm bản (ô tick "Cần thêm bản", giả định). Mỗi đề nghị hiện trạng thái bằng chữ và lời nhắn của thủ thư (lời nhắn chỉ hiện ở trang, không đưa vào thư).
- **Rỗng:** "Bạn chưa có đề nghị nào". **Lỗi:** `limit_reached` ghi rõ hạn mức và ngày được gửi tiếp; `duplicate_recent` ghi đề nghị cũ; cờ `acquisitions` tắt thì không hiện phần này (như `thanh-toan`).

### 4.4. Hàng chờ đề nghị mua (thủ thư, `/de-nghi-mua`, vai trò `acquisitions`)

- Bảng đề nghị `submitted` và `reviewing` cũ trước, kèm: người đề nghị (tên, khoa, nhóm), loại, nhan đề, số đề nghị khác cùng ISBN, biểu ghi trùng. Chi tiết mở khung bên phải: "Chấp nhận" (chọn khoa, số bản, đơn giá dự kiến → tạo đề nghị mua, chuyển sang luồng ở `/bo-sung`), "Từ chối" (bắt buộc lý do), "Đã có" (chọn biểu ghi).
- **Rỗng:** "Không có đề nghị nào đang chờ". **Lỗi:** `wrong_status` như trên.
- `features/de-nghi-mua/feature.ts` (`order` 415). Hai thư mục `de-nghi-mua` ở hai ứng dụng khác nhau, không trùng tệp.

## 5. Schema và migration

**Tệp lược đồ** (`docs/database/schema/`, tầng theo [quy trình](../quy-trinh-song-song.md#3-bảng-csdl); số 46 và 49 chưa ghi trong [giữ chỗ](../ke-hoach/chia-thread.md#3-giữ-chỗ-tên-để-không-trùng) nên **phải báo người điều phối ghi giữ chỗ trước PR đầu**):

| Tệp | Tầng | Bảng | Trỏ tới |
|---|---|---|---|
| `45-acquisition.sql` | 45 | `acquisition.vendor` (**chỉ thêm cuối tệp**, không sửa dòng nào có sẵn) | `tenancy.tenant` |
| `46-serial.sql` (`CREATE SCHEMA serial`) | 46 | `subscription`, `pattern`, `issue`, `claim`, `binding` | `catalog.instance`, `catalog.item`, `iam.library`, `iam.person`, `acquisition.vendor` |
| `49-invoice.sql` (bảng trong schema `acquisition`) | 49 | `fiscal_year`, `fund`, `request_fund`, `order_vendor`, `order_dispatch`, `invoice`, `invoice_line`, `person_suggestion` | `acquisition.*` (45), `serial.subscription` (46), `eresource.subscription` (47), `iam.org_unit`, `catalog.instance` |

`vendor` phải nằm ở 45 vì `46` cần khoá ngoại tới nó và chỉ được trỏ tầng thấp hơn. Cách khác (để `vendor` ở 49 rồi `ALTER TABLE serial.subscription ADD COLUMN vendor_id` ở 49) cũng hợp lệ nhưng tách một bảng ra hai tệp; chọn cách thứ nhất, xem mục 10. **Bảng `request`, `purchase_order`, `receipt`, `budget` không sửa**; mọi liên kết thêm đi bằng bảng mới (`request_fund`, `order_vendor`).

Ràng buộc chính (viết đúng tên mặc định `<bảng>_<cột>_check` để `migrate.mjs check` khớp, [README](../database/migrations/README.md)):

- Mọi bảng: `tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant`, khoá chính và khoá ngoại **có `tenant_id`**; RLS do `99-bao-ve.sql` bật cho schema mới (`unprotected_table` rỗng), không viết `GRANT`, `BEGIN`, `tenancy.protect`.
- Tiền: `bigint CHECK (... BETWEEN 0 AND 1000000000000)`; `invoice_line.amount = quantity * unit_price` (CHECK); `fund.allocated >= 0`.
- `serial.issue`: `UNIQUE NULLS NOT DISTINCT (tenant_id, subscription_id, enum1, enum2, kind)`; `UNIQUE (tenant_id, receive_key)`; `CHECK (status <> 'arrived' OR received_on IS NOT NULL)`; `CHECK (item_id IS NULL OR status IN ('arrived','bound'))`; chỉ mục cho việc nền: `(tenant_id, expected_on) WHERE status = 'expected'`.
- `acquisition.fund`: `UNIQUE (tenant_id, fiscal_year, code)`; `parent_id` cùng năm (trigger); không chu trình (trigger).
- `acquisition.invoice`: `UNIQUE (tenant_id, vendor_id, invoice_no)`; `CHECK (status <> 'paid' OR paid_on IS NOT NULL)`; `CHECK (approved_by IS NULL OR approved_by <> created_by)` cho `approved_by` và tương tự `paid_by` (**Giả định** mục 3.4).
- `invoice_line`: `CHECK (num_nonnulls(request_id, subscription_id, eresource_subscription_id) <= 1)`.
- `person_suggestion`: `UNIQUE (tenant_id, person_id, request_key)`; `person_id` trỏ `iam.person` (không `ON DELETE CASCADE`: xoá cá nhân phải có đường riêng, xem mục 7).
- Chỉ một `fiscal_year` `open` cho mỗi `year`; khoảng ngày không chồng nhau (`EXCLUDE USING gist` trên `daterange`, `btree_gist` đã bật ở `00-tenancy.sql:17`).

**Kiểm tra** (`docs/database/verify/`, tệp cùng số, UUID bắt đầu `46`/`49`, chỉ đếm dòng của mình): thêm `46-serial.sql`, `49-invoice.sql` và vài dòng cuối `45-acquisition.sql` cho `vendor`; mỗi ràng buộc ở trên có một `must_fail` (mẫu `45-acquisition.sql` dòng 4-20 của tệp verify). `99-ranh-gioi.sql` tự kiểm ranh giới trường nếu có dữ liệu ở cả hai trường, nên mỗi tệp verify tạo dòng ở **cả hai trường** cho bảng mới. Không có hàm `SECURITY DEFINER` mới.

**Migration** ([README](../database/migrations/README.md)): lược đồ đã đóng băng, mỗi PR có schema kèm một tệp `NNNN-<tên>.sql`; số hiện có là `0001`, `0002`, nên **số kế tiếp lấy lúc gộp** (công cụ báo trùng, nhánh gộp sau đổi số). Toàn bộ là **kiểu mở rộng**: `CREATE TABLE`, `CREATE INDEX`, `CREATE FUNCTION/TRIGGER` mới, không `DROP`, `RENAME`, `SET NOT NULL`, không đổi bảng cũ, nên **không có tệp `-- phase: contract`**. Dự kiến ba tệp: `NNNN-serial.sql` (vendor + 46), `NNNN-bo-sung-quy-hoa-don.sql`, `NNNN-de-nghi-mua.sql`. Không sửa `baseline.sql`. Bảng mới nạp qua `tenancy.protect_all()` do công cụ gọi cuối giao dịch. Sau khi sửa: `node ops/migrate/migrate.mjs check` (nằm trong `pnpm kiem-tra`).

## 6. Tác động LMS và DSpace

- **Không đổi hành vi hiện có.** OAI-PMH và REST chỉ trả biểu ghi công khai (`instance_harvest` lọc `first_public_at IS NOT NULL`, `20-catalog.sql:57-58`); tạp chí là một `catalog.instance` `kind = 'journal'` nên vẫn hiện với `dc.type = Journal` (`integration/dublin-core.ts:11`). Thêm đăng ký, số, bản in **không** làm đổi `updated_at` của biểu ghi, không phát `instance.updated`; chỉ khi thủ thư sửa chính biểu ghi mới có.
- **Số báo không là tài liệu DSpace.** Đưa từng số vào OAI như một `item` sẽ nhân biểu ghi và phá thoả thuận [tài liệu 8](../08-tuong-thich-dspace.md). F1 **không** làm vậy. Holdings đi theo hai đường: (a) trang tài liệu của cổng (`apps/web`) hiện "Thư viện có: v.12 no.1-6 (2026)" bằng `GET .../holdings?public=1` (chỉ khoảng đã nhận, không có vendor, giá, mã vạch); (b) MARC Holdings 853/863 xuất theo yêu cầu cho người cần, **chưa** đưa vào OAI (`metadataPrefix` khác `oai_dc` chưa nằm trong phạm vi này). Việc hiển thị trên trang cổng nằm ngoài PR của đặc tả này, làm ở PR 2 bằng một tệp `apps/web/src/features/...` mới nếu có chỗ gắn, nếu không thì ghi vào "Chưa làm" (chưa kiểm cấu trúc trang tài liệu của `apps/web` trong phiên này).
- **Bản in của số** là `catalog.item` thường nên mượn trả, đặt trước, quầy tự phục vụ dùng như sách (chỉ `loan_type = 'reference'` bị loại khỏi mượn, `desk.ts:202`, `:492`).
- **Đặt trước theo biểu ghi tạp chí** nhắm vào "một bản bất kỳ" (`desk.ts:492`); hạn chế này chấp nhận ở F1, ghi vào mục 11.

## 7. Bảo mật, quyền, audit

- **Vai trò** (khai trong `manifest.ts` của từng module, hai module khai trùng tên thì API không khởi động): `serials_clerk` mới ở `modules/serial/manifest.ts` (`perLibrary: true`: nhận số tại thư viện được cấp; **Giả định**), `order` 75 (kiểm lúc làm: `70`, `80`, `85` và các số của biên mục, mượn trả đã dùng). `acquisitions` có sẵn (`acquisition/manifest.ts:5`) làm vendor, quỹ, hoá đơn, hàng chờ đề nghị; **không tạo vai trò mới cho kế toán**. Khi trường có người thanh toán riêng, tách `acquisitions_finance` ở PR sau (mục 10).
- **Phân quyền dữ liệu:** vai trò quản trị hệ thống **không** kèm quyền xem bảng này ([AGENTS.md](../../AGENTS.md)); chỉ người trường cấp vai trò mới thấy vendor, giá, hoá đơn. Đề nghị mua của bạn đọc: chỉ chính người đó và `acquisitions` đọc; người khác không thấy, kể cả bạn đọc có hồ sơ tương tự.
- **Tách nhiệm vụ:** duyệt và thanh toán hoá đơn khác người nhập (ràng buộc ở cả mã lẫn CSDL).
- **Audit:** mọi ghi dùng `audit(tx, actor, 'serial.issue.receive' | 'acquisition.invoice.approve' | ..., resource, detail)` (mẫu `catalog/audit.ts:5-9`, cùng giao dịch); `detail` không chứa văn bản bạn đọc viết trong lý do đề nghị. Việc nền ghi với `actor = null`.
- **Idempotency:** `receive`, `suggestions`, `invoice` (số hoá đơn), `order file` đều chịu được gọi lại.
- **Dữ liệu cá nhân:** `person_suggestion` có `person_id` và lý do tự do; phải vào danh sách xuất/ẩn danh của đợt E "Dữ liệu của tôi" (chưa có mã; ghi vào "Chưa làm"). Lý do tự do bị cắt 500 ký tự, loại ký tự điều khiển.
- **API dùng `unilib_app`**, việc nền (`@BackgroundJob`, `scope: 'tenant'`, mẫu `eresources.ts:174`) chịu được hai worker chạy cùng lúc nhờ câu `UPDATE ... WHERE status = 'expected' RETURNING` đánh dấu rồi mới phát sự kiện.
- **Việc nền cảnh báo số chậm** (mỗi 6 giờ): đánh dấu `late` các số `expected_on + grace_days < hôm nay` (giờ Việt Nam), phát `serial.issue_late.v1` một lần. Nhắc nhân viên: chưa xác minh có hàm tra người giữ vai trò (`iam.role_grant`) cho module khác dùng; nếu chưa có thì F1 chỉ hiện trên màn hình và qua webhook, thư nhắc nhân viên để sau.

## 8. Kiểm thử tự kiểm (không dựa CI)

Trong lúc làm: `pnpm kiem-tra --nhanh`. Trước khi mở PR: `pnpm kiem-tra` đầy đủ ([AGENTS.md](../../AGENTS.md)); gồm `pnpm db:verify`, `pnpm test`, `migrate.mjs check`, kiểm liên kết tài liệu, nhắc tệp dùng chung. Chạy `pnpm db:verify 46`, `pnpm db:verify 49` khi sửa schema.

Bài thử bắt buộc (`apps/api/test/serial.test.ts`, `invoice.test.ts`, `suggestion.test.ts`; bài thử trình duyệt `apps/admin/test/tinh-nang/tap-chi.mjs`, `nha-cung-cap.mjs`, `de-nghi-mua.mjs`; web `apps/web/test/`):

- **Dự báo:** hàm `nextIssue` bằng bảng ví dụ (tháng, quý, hai tuần, bỏ tháng 7, hết tập thì tăng `enum1`); gọi `forecast` hai lần không sinh trùng; đổi chu kỳ chỉ đổi số còn `expected`.
- **Nhận số:** hai người nhận cùng số, một người thấy `wrong_status`; cùng `requestKey` hai lần ra một bản in; mã vạch trùng bị từ chối và không nửa vời (giao dịch hoàn tác); `reference` không mượn được ở quầy, đổi `loan_after_days` thì mượn được.
- **Chậm và đòi:** đẩy đồng hồ, việc nền đặt `late` đúng một lần dù chạy hai worker; vượt `max_claims` thì chuyển `missing`; CSV đòi chỉ gồm số của vendor đã chọn.
- **Đóng tập:** số có bản in đang mượn không đóng tập được; trả tập về tạo bản in và rút bản in từng số.
- **Quỹ và hoá đơn:** con vượt cha bị từ chối; hai người gán quỹ cùng lúc không vượt hạn mức; hoá đơn lệch tổng không duyệt được; duyệt bởi chính người nhập bị từ chối; năm `closed` chặn ghi; huỷ hoá đơn trả lại hạn mức; không cộng hai lần giá nhận và giá hoá đơn.
- **Không làm hỏng cũ:** `Acquisitions.spendByUnit` cho cùng kết quả như trước trên dữ liệu có và không có quỹ; `acquisition.test.ts` và `eresource.test.ts` hiện có giữ nguyên, đạt.
- **Đề nghị mua:** vượt hạn mức; hai tab cùng gửi; ISBN trùng biểu ghi `staff` không lộ; thư thông báo không chứa nhan đề (so chuỗi); người khác không đọc được đề nghị.
- **Ranh giới trường và quyền:** trường B không thấy vendor, số, hoá đơn của A; thiếu `@Access` thì endpoint bị chặn (bài thử có sẵn); bạn đọc thường gọi API thủ thư bị 403.
- **Trình duyệt thật:** luồng "thêm đăng ký → đặt chu kỳ → sinh số → nhận số → thấy bản in ở quầy"; luồng bạn đọc gửi đề nghị rồi thủ thư chấp nhận.
- **Chưa kiểm được:** tệp 853/863 với phần mềm MARC Holdings thật; số liệu thật của nhà cung cấp tạp chí; định dạng đơn mà nhà cung cấp thật nhận được.

## 9. Kế hoạch PR và commit

Năm PR vào `develop` (mỗi PR dưới ~800 dòng mã không tính bài thử; hỏi người dùng trước khi mở và gộp, merge commit). Trước PR 1: gộp riêng tệp đặc tả này và xin điều phối giữ chỗ `46`, `49`, vai trò `serials_clerk`, cờ `serials`, tuyến `/v1/serials`, `/v1/vendors`, `/v1/funds`, `/v1/invoices`, `/v1/suggestions`.

| PR | Nội dung | Vùng sở hữu (tạo/sửa tự do) | Phụ thuộc |
|---|---|---|---|
| 1 | Serials lõi: `vendor` (45), `46-serial.sql`, migration, verify, `modules/serial` (subscription, pattern, forecast, nhận số, `receive`), `catalog/public/item.ts` | `modules/serial/**`, `schema/46`, `verify/46`, `packages/contracts/src/events/serial.ts` | đặc tả |
| 2 | Serials vận hành: việc nền chậm, đòi, đóng tập, holdings 853/863, màn hình Tạp chí định kỳ, bài thử trình duyệt | `modules/serial/**`, `apps/admin/src/features/tap-chi/**`, `apps/admin/src/app/tap-chi/**` | PR 1 |
| 3 | Vendor, năm tài chính, quỹ, gán quỹ, hoá đơn (API, chưa màn hình), `acquisition/public/orders.ts`, `fund-spend.ts` | `modules/invoice/**`, `schema/49`, `verify/49`, `acquisition/public/*` (tệp mới), contracts `invoice.ts` | PR 1 (vendor) |
| 4 | Màn hình Nhà cung cấp và hoá đơn, tệp đơn đặt CSV, `order_vendor`, `order_dispatch` | `apps/admin/src/features/nha-cung-cap/**`, `app/nha-cung-cap/**`, `modules/invoice/**` | PR 3 |
| 5 | Đề nghị mua: `person_suggestion`, API, hàng chờ admin, trang bạn đọc, mẫu thông báo, consumer | `modules/acquisition/` **chỉ tệp mới** (`suggestions.ts`, `public/requests.ts`), `catalog/public/lookup.ts` (mới), `apps/web/src/features/de-nghi-mua/**`, `apps/web/src/app/tai-khoan/de-nghi-mua/**`, `apps/admin/src/features/de-nghi-mua/**` | PR 3 (cùng sửa `schema/49`, nên gộp sau) |

- Mỗi PR: một commit lược đồ + migration + verify (làm trước), rồi mã, rồi bài thử, rồi cập nhật mục "Đã làm" của tệp này; thông điệp commit tiếng Việt.
- **Module mới `serial` và `invoice`** đăng ký bằng `manifest.ts` (`export { XModule as default }`, `roles`) theo [quy trình](../quy-trinh-song-song.md#2-thêm-một-phần-thì-đặt-tệp-ở-đâu); `modules/acquisition` **chỉ thêm tệp** (`suggestions.ts`, `public/requests.ts`, `public/orders.ts`, `public/fund-spend.ts`); không sửa `acquisitions.ts`, `acquisition.module.ts`. Controller đề nghị mua của bạn đọc nằm ở module `acquisition` thì phải vào `controllers` của `acquisition.module.ts`: để tránh sửa tệp đó, đặt controller và provider trong **module riêng `suggestion`** (`modules/suggestion/manifest.ts`), gọi `acquisition/public/requests.ts`. Chốt ở PR 5.
- **Tệp dùng chung phải đụng:** chạy `node scripts/kiem-tep-dung-chung.mjs origin/develop` ở mỗi PR (danh sách ở `scripts/kiem-tep-dung-chung.mjs:12-24`). Dự kiến **không** chạm tệp nào trong danh sách đó, vì module, vai trò, menu, trang tài khoản, việc nền, hợp đồng đều tự đăng ký hoặc là tệp mới. Hai tệp **ngoài danh sách nhưng của người khác** cần điều phối duyệt: `docs/database/schema/45-acquisition.sql` + `verify/45-acquisition.sql` (T8, chỉ thêm cuối tệp), và `catalog/public/item.ts`, `catalog/public/lookup.ts` (tệp mới trong `catalog` đang có thread khác; tiền lệ `chia-thread.md`, T8 "Được chạm"). `packages/contracts/src/events/*.ts`: tệp mới nên không sửa `package.json`. `README.md`, `docs/12-tien-do.md`: không sửa, người điều phối cập nhật.
- **Tránh conflict với F2 và đợt A-E:** F2 chưa có tài liệu trong kho (**chưa xác minh** phạm vi; `/tmp/ra-soat.md:142` chỉ nêu đợt F gồm serials, bổ sung, ILL, in nhãn, authority, ERM, i18n), nên F1 **không** chạm `modules/eresource/**` (ERM), `modules/circulation/**`, `catalog` ngoài hai tệp mới, và `apps/admin/src/features/bo-sung`, `csdl-mua`. Nếu F2 làm ILL hay in nhãn: in nhãn đọc `catalog.item.barcode`, không phụ thuộc bảng `serial`. Đợt D (OpenAPI, rate limit): endpoint viết theo mẫu hiện có, bổ sung mô tả sau khi D chốt chuẩn. Đợt E ("Dữ liệu của tôi"): báo bảng `person_suggestion` cho E. Nếu hai nhánh lấy cùng số migration: nhánh gộp sau đổi số (README migration).

## 10. Giả định chờ xác nhận

1. Năm tài chính trùng năm dương lịch; rollover không chuyển số dư.
2. Mã vạch số tạp chí = `<barcode_prefix>-<seq>` khi để trống; thư viện đã có mã vạch riêng thì quét vào.
3. Mặc định số mới là `reference` (đọc tại chỗ); `loan_after_days` tắt.
4. `grace_days` 7, `claim_after_days` 21, `max_claims` 3; hạn mức đề nghị mua 3 đang chờ, 10 mỗi 30 ngày (giảng viên 20), 180 ngày không gửi lại cùng ISBN.
5. Duyệt và thanh toán hoá đơn khác người nhập; một dòng hoá đơn một quỹ (muốn chia thì tách dòng).
6. `vendor` đặt cuối `45-acquisition.sql` (khác cách để ở 49 rồi `ALTER` ở 49).
7. Chưa tách `acquisitions_finance`; `serials_clerk` theo từng thư viện.
8. MFHD: chỉ 853 + 863, không lưu thành biểu ghi; `$w` cho chu kỳ lạ để trống.
9. Số báo không đi vào OAI/REST; chỉ trang tài liệu của cổng hiện holdings công khai.
10. Gửi tệp đơn và thư đòi số cho nhà cung cấp là việc thủ công bằng CSV.
11. Số `order` menu 413, 414, 415 (menu đã dùng 400-485 rải rác) và `serials_clerk` 75 chưa ai chiếm; kiểm lại lúc làm.

## 11. Rủi ro

- **Chu kỳ tạp chí thật rất bất thường** (số ghép, số đặc biệt, đổi tần suất giữa năm): dự báo sai là chuyện thường; vì vậy mọi số sửa tay được và chỉ dự báo tới 12 tháng. Công thức `$w` và 853 cho trường hợp lạ chưa kiểm với dữ liệu thật.
- **Hai ghi `catalog.item` từ module khác** (`serial`) qua tệp mới ở `catalog/public/`; nếu thread biên mục đổi cột `item` thì vỡ. Giảm bằng bài thử mã vạch + điều phối duyệt.
- **Quỹ và ngân sách khoa song song** có thể lệch nhau (quỹ cho phép chi mà khoa hết ngân sách, hay ngược lại). Màn hình hiện cả hai số, không cố hợp nhất; quy chế thật của trường quyết định (chưa có).
- **Đã chi hai nguồn** (nhận hàng và hoá đơn): quy tắc "hoá đơn đã duyệt thay giá nhận" phải thử kỹ để không cộng đôi hay để trống.
- **Đặt trước theo biểu ghi tạp chí** không phân biệt số (mục 6).
- **Đề nghị mua bị lạm dụng**: hạn mức theo người chưa chặn tài khoản giả; phụ thuộc xác thực WSO2 và đợt D.
- **PR 3 và PR 5 cùng sửa `49-invoice.sql`**: gộp tuần tự; migration tách hai tệp.
- **Phạm vi lớn**: nếu quá 5 PR, ưu tiên PR 1, 2 (tạp chí) và PR 5 (đề nghị bạn đọc); PR 3, 4 có thể lui.
- **Nguồn FOLIO Finance chỉ đọc 100.000 ký tự đầu**; chi tiết encumbrance/rollover của FOLIO có thể khác mô tả đơn giản ở đây.

## 12. Đã làm / Chưa làm

**Đã làm:** chỉ có tệp đặc tả này. **Chưa có mã**, chưa có schema, migration, màn hình nào.

**Chưa làm:** toàn bộ mục 3 đến 7 (5 PR ở mục 9). Ngoài phạm vi F1: in nhãn, ILL, ERM/KBART, EDIFACT và PDF đơn đặt, tự gửi thư đòi số cho nhà cung cấp, xuất MARC Holdings qua OAI, tự chuyển số dư khi rollover, bỏ phiếu ủng hộ đề nghị mua, tách vai trò kế toán, cổng xuất sang kế toán, tích hợp "Dữ liệu của tôi".

### Tạp chí định kỳ (serials): PR 1 và PR 2, nhánh `claude/f1-serial`

**Đã làm:**

- Module `apps/api/src/modules/serial` (vai trò `serials_clerk` order 75, theo cơ sở; cờ `serials` mặc định tắt: đọc trả `enabled: false`, ghi trả 409 `feature_off`). Mọi endpoint của mục 3.6 phần serials có `@Access`: đăng ký (thêm, sửa, huỷ), chu kỳ (`PUT .../pattern`, `preview: true` để xem thử 5 số mà không ghi), sinh số dự kiến, danh sách số, nhận số, đánh dấu thiếu hay không phát hành, đòi số, CSV đòi số theo nhà cung cấp, đóng tập (tạo, gửi, nhận về), holdings, và hai tuyến đọc phụ `GET /v1/serials/vendors-lite` (mã, tên nhà cung cấp và cơ sở, chỉ đọc `acquisition.vendor`) và `GET /v1/serials/journals?q=` (tìm biểu ghi `journal` theo nhan đề hay ISSN).
- Hàm thuần `nextIssue` và `preview` ở `forecast.ts`; đổi chu kỳ chỉ xoá và sinh lại số còn `expected`.
- Máy trạng thái mục 3.3: mỗi cạnh một câu `UPDATE ... WHERE status = <cũ>`, sai thì 409 `wrong_status`. Nhận số idempotent theo `requestKey`; mã vạch trùng thì hoàn tác cả việc nhận (409 `barcode_taken`).
- `catalog/public/item.ts` (tệp mới): `createItem`, `itemsAway`, `withdrawItems`, `changeLoanType`.
- Ba việc nền 6 giờ, `scope: 'tenant'`: đánh dấu `late` rồi phát `vn.edu.unilib.serial.issue_late.v1` đúng một lần (UPDATE ... RETURNING, `SKIP LOCKED`; số đã đòi quá `claim_after_days` quay lại `late`, hoặc thành `missing` khi đủ `max_claims`); kéo dài dự báo một năm cho đăng ký đang hoạt động đã có số; `loan_after_days`. Sự kiện `issue_arrived` phát mỗi lần nhận số. Cả hai khai `declareWebhookEvent`, nên `packages/sdk/openapi.json` đã sinh lại.
- Holdings tóm tắt và MARC 853/863 tính khi đọc (`holdings.ts`); `?public=1` không cần đăng nhập, chỉ cho biểu ghi đã công bố, chỉ trả khoảng đã nhận. Tuyến khai `anyone` (bài thử gọi chéo không cho từ chối): người không có vai trò mà không thêm `?public=1` cũng chỉ nhận bản công khai, không bị 403.
- Màn hình `/tap-chi` (danh sách, thêm đăng ký, chi tiết ba thẻ) và bài thử trình duyệt `apps/admin/test/tinh-nang/tap-chi.mjs`; bài thử API `apps/api/test/serial.test.ts`.

**Chưa làm (serials):**

- Hiển thị holdings công khai ở trang tài liệu của cổng bạn đọc (`apps/web`); API đã có `?public=1`.
- Thư nhắc nhân viên khi có số chậm: F1 chỉ hiện trên màn hình và qua webhook.
- Tập đóng chưa lưu danh sách số: lược đồ chỉ cho gắn `binding_id` khi số đã `bound`, nên các số của tập truyền lại ở bước `return` (bước `send` chỉ kiểm tra rồi ghi nhật ký). Nếu muốn giữ danh sách từ lúc gom, cần thêm cột hay bảng ở lược đồ.
- Bài thử trình duyệt kiểm bản in số báo ở màn hình biên mục; chưa kiểm ở quầy mượn trả. Bài thử API kiểm `loan_type = 'reference'` và việc nền đổi sang `standard`, chưa gọi quầy thật.
- Chỉ thị của 853/863 đặt `00` theo mục 3.2, chưa đối chiếu với phần mềm MARC Holdings thật; `$w` chỉ có mã cho các chu kỳ đơn giản, chu kỳ lạ ghi chú ở `$z` của 853.
- Số phụ trương, số ghép, mục lục (`kind` khác `regular`): lược đồ có, API chưa tạo; holdings chỉ tính số thường.
- Không tự gửi thư đòi số, không in nhãn, không đặt trước theo từng số (như mục 1).

### Nhà cung cấp và hoá đơn

**Đã làm** (module `invoice`, màn hình `/nha-cung-cap`; bài thử `apps/api/test/invoice.test.ts`, `apps/admin/test/tinh-nang/nha-cung-cap.mjs`):

- Nhà cung cấp, năm tài chính (khai, mở, đóng, mở lại có lý do), quỹ ba cấp, gán quỹ, hoá đơn, gắn nhà cung cấp cho đơn đặt, xuất đơn CSV và trang in.
- Mọi thay đổi quỹ, gán quỹ và hoá đơn của một năm xếp hàng ở dòng `fiscal_year`. Thứ tự khoá: hoá đơn, đề nghị, năm, quỹ.
- Đã chi của một đề nghị: hoá đơn đã duyệt thay giá nhận của **đúng số bản đã lập hoá đơn**; bản đã nhận mà chưa có hoá đơn vẫn tính theo giá nhận bình quân. Tiền hoá đơn tính vào quỹ ghi ở dòng hoá đơn.
- Ai sửa hoá đơn chưa duyệt thì thành người nhập, nên không tự duyệt phần mình sửa.
- Duyệt làm quỹ vượt số phân bổ thì **cảnh báo, không chặn**, cũng như đơn thuộc nhà cung cấp khác.
- Năm đã đóng chặn quỹ, gán quỹ, nhập, duyệt và huỷ hoá đơn; vẫn ghi được thanh toán vì không đổi số chi.
- Sao cấu trúc quỹ khai luôn năm đích nếu chưa có, và từ chối nếu năm đích đã có quỹ.

**Chưa làm:**

- `extra_amount` (vận chuyển, thuế) không trừ vào quỹ nào; muốn trừ thì nhập thành một dòng.
- Số hoá đơn đã huỷ không nhập lại được cho cùng nhà cung cấp (ràng buộc `UNIQUE` tính cả hoá đơn đã huỷ).
- Đề nghị nhận một phần rồi huỷ phần còn lại thì không lập được hoá đơn nối với đề nghị; phải lập hoá đơn trước khi huỷ.
- Đơn đặt chưa có số đơn ngắn, tệp dùng mã UUID. Chưa có PDF, EDIFACT, tự gửi thư, cổng kế toán.

### Đề nghị mua của bạn đọc

**Đã làm** (module `modules/suggestion`, không sửa `acquisitions.ts`, `acquisition.module.ts`, `public/spend.ts`):
- API ở mục 3.6: `POST /v1/suggestions`, `GET /v1/suggestions`, `POST .../:id/withdraw`, `GET /v1/suggestions/check`, `GET /v1/suggestion-queue`, `POST /v1/suggestion-queue/:id/accept|decline|duplicate`. Dùng cờ `acquisitions`; tắt thì `GET` báo `enabled: false`, ghi trả 409 `feature_off`. Hạn mức, chống gửi lại 180 ngày, `requestKey`, chuẩn hoá ISBN/ISSN, cắt lý do 500 ký tự, nhật ký không chứa chữ bạn đọc viết. Tệp mới: `acquisition/public/requests.ts` (tạo đề nghị mua, tra đề nghị cùng ISBN), `catalog/public/lookup.ts` (tra theo ISBN/ISSN và `catalog.title_key`).
- Mẫu thư `suggestion_decided` và `suggestion_arrived` (không chứa nhan đề, không chứa lời nhắn của thủ thư); consumer của `vn.edu.unilib.order.received.v1` báo khi đề nghị mua đã nhận đủ. Consumer đọc đề nghị với tư cách người đã chấp nhận (còn vai trò `acquisitions`), vì RLS chỉ cho chủ đề nghị và vai trò này đọc.
- Cổng bạn đọc: phần "Đề nghị mua của tôi" (`order` 320) và trang `/tai-khoan/de-nghi-mua` (Việt, Anh; cùng chỗ với các trang con của Tài khoản như `/tai-khoan/luan-van`, ngôn ngữ theo cookie hay tiền tố).
- Ứng dụng thủ thư: `/de-nghi-mua` (`order` 415, nhóm "Bổ sung và tài nguyên").
- Bài thử: `apps/api/test/suggestion.test.ts`, `apps/admin/test/tinh-nang/de-nghi-mua.mjs` (gồm luồng bạn đọc gửi, thủ thư chấp nhận).

**Chưa làm:**
- Tích hợp `person_suggestion` vào "Dữ liệu của tôi" (xuất, ẩn danh) của đợt E: bảng này cần có trong danh sách đó.
- Chọn khoa ở biểu mẫu bạn đọc (API đã nhận `unitCode`, giao diện chưa hiện).
- Huỷ thư `suggestion_arrived` khi đề nghị mua gốc bị huỷ: `acquisition.request` huỷ không phát sự kiện nên chưa có chỗ bắt; hiện chỉ huỷ thư khi bạn đọc rút đề nghị và thay thư "đã chấp nhận" chưa gửi khi sách về.
- Trạng thái `reviewing` chưa có thao tác chuyển sang (chỉ `submitted` và `reviewing` đều xử lý được).
- Giảng viên xác định bằng `iam.affiliation` loại `lecturer` đang hiệu lực; chưa có cách khác.
- Giới hạn theo IP (đợt D).
