# 3. Dữ liệu

Lược đồ lõi: [`database/schema/`](database/schema), mỗi module một tệp, số đầu tên là tầng phụ thuộc. Đã nạp và kiểm tra trên PostgreSQL 18.7 bằng
[`database/verify/`](database/verify) (149/149 kiểm tra đạt). Mọi trường dùng chung CSDL này: mỗi bảng có `tenant_id` và RLS, danh bạ các trường ở schema `tenancy` ([tài liệu 9](09-nhieu-truong.md)). Sơ đồ dưới đây bỏ qua `tenant_id` cho dễ đọc. Đây là phần lõi; `acquisition`, `analytics`, `notification` và `assistant`
được thiết kế chi tiết khi tới giai đoạn của chúng.

Chạy kiểm tra trên một CSDL tạm rồi tự xoá, hoặc nạp vào một CSDL trống đã có (PostgreSQL 18 trở lên, tài khoản superuser lấy từ `PGHOST`, `PGUSER`, `PGPASSWORD`):

```bash
pnpm db:verify
```

```bash
pnpm db:apply <tên CSDL>
```

## 3.1. Mô hình khái niệm

```mermaid
erDiagram
  WORK ||--o{ INSTANCE : "có các ấn bản"
  INSTANCE ||--o{ ITEM : "bản in"
  INSTANCE ||--o{ DIGITAL_OBJECT : "bản số"
  INSTANCE ||--o{ CONTRIBUTION : "tác giả"
  DIGITAL_OBJECT ||--o{ FILE : "phiên bản tệp"
  DIGITAL_OBJECT ||--o| POLICY : "ai được đọc"
  LICENCE ||--o{ POLICY : "căn cứ pháp lý"
  DIGITAL_OBJECT ||--o{ DIGITAL_LOAN : ""
  ITEM ||--o{ LOAN : ""
  INSTANCE ||--o{ HOLD : "đặt trước theo ấn bản"
  PERSON ||--o{ AFFILIATION : ""
  PERSON ||--o{ LOAN : ""
  PERSON ||--o{ DIGITAL_LOAN : ""
  COURSE ||--o{ SECTION : ""
  SECTION ||--o{ ENROLMENT : ""
  PERSON ||--o{ ENROLMENT : ""
  COURSE ||--o{ READING_ITEM : ""
  INSTANCE ||--o{ READING_ITEM : ""
```

**Work → Instance → Item** là bản rút gọn của mô hình IFLA LRM/BIBFRAME: "Giải tích 1" là work, bản in lần 5 năm 2023 là instance, cuốn mang mã vạch
BC0001 là item. Nhờ vậy một trang tài liệu gom được mọi ấn bản và hình thức, còn việc đặt trước áp dụng cho bất kỳ bản nào còn trống.

## 3.2. Quyết định đáng chú ý

| Quyết định | Lý do |
|---|---|
| Biểu ghi MARC 21 gốc giữ nguyên trong cột `marc` (JSONB), trường hay dùng tách ra cột riêng | Nhập rồi xuất không mất dữ liệu; vẫn truy vấn nhanh |
| `version` ở biểu ghi và bản in; lưu phải kèm phiên bản đã đọc | Hai người cùng sửa thì người sau được báo, không ghi đè lặng lẽ |
| `title_key`, `title_tail` do trigger tính: nhan đề bỏ dấu, chữ thường, bỏ dấu câu | Tìm gần trùng bằng chỉ mục, không quét cả bảng |
| Mỗi lần nhập là một dòng `catalog.marc_import`; biểu ghi giữ `import_key` là băm của bản gốc | Nhập lại không sinh bản trùng; hoàn tác được theo lần |
| Biểu ghi mới mặc định chỉ thủ thư thấy; công bố là hành động chủ động | Bản nháp không lọt ra LMS, Google hay OAI-PMH |
| Không có dòng `policy` thì **không ai đọc được** | Quên cấu hình dẫn đến thừa bảo vệ, không phải rò rỉ |
| Mọi `policy` phải trỏ tới một `licence` có căn cứ pháp lý và thời hạn | Trả lời ngay "dựa vào đâu mà đăng tài liệu này" |
| Tệp bất biến, có SHA-256; nội dung nằm ở SeaweedFS, CSDL chỉ giữ `storage_key` | Phát hiện hỏng, phát hiện trùng, khôi phục phiên bản |
| Luật mượn được chụp lại vào `rule_snapshot` | Đổi chính sách không làm thay đổi lượt mượn đang mở |
| Phí phạt là sổ cái chỉ thêm, số dư = tổng | Đối soát được với tài chính; sai thì ghi bút toán đảo |
| `person_id` của lượt mượn được phép rỗng sau khi trả | Ẩn danh hoá lịch sử đọc mà vẫn giữ thống kê |
| Khoá chính UUIDv7 | Không lộ số lượng, tạo được ở nhiều nơi, vẫn tăng dần theo thời gian nên chỉ mục gọn |

## 3.3. Bất biến do CSDL bảo đảm

Kiểm tra ở tầng ứng dụng không đủ khi có hai yêu cầu đến cùng lúc. Các luật sau nằm trong CSDL và đều có kiểm tra tương ứng trong `database/verify/`:

| Luật | Cơ chế |
|---|---|
| Một cuốn chỉ có một lượt mượn mở | Chỉ mục duy nhất một phần `one_open_loan_per_item` |
| Cuốn đang giữ cho người đặt trước thì người khác không mượn được; cuốn đang mượn thì không giữ được | Hai trigger khoá dòng bản in rồi kiểm ([mục 14.6](14-muon-tra.md#146-dữ-liệu)) |
| Một lượt mượn chỉ bị phạt quá hạn một lần | Chỉ mục duy nhất một phần `one_fine_per_loan` |
| Không vượt số bản số đồng thời | `access.borrow_digital()`, khoá dòng `policy` |
| Hai lượt tải không nhận cùng một số phiên bản | Chỉ mục duy nhất một phần trên `repository.upload` |
| Gọi mượn hai lần không tạo hai lượt | Trả về lượt đang mở |
| Một handle chỉ trỏ tới một tài liệu, một tài liệu chỉ có một handle | Hai chỉ mục duy nhất một phần |
| Đã công bố thì luôn còn dấu vết để báo "đã gỡ" | `CHECK` trên `first_public_at` |
| Không đặt chồng phòng | Ràng buộc loại trừ trên khoảng thời gian |
| Không công bố khi chưa đồng ý bản quyền | `CHECK` trên `submission` |
| Nhật ký, sổ cái không sửa, không xoá | Trigger; tài khoản ứng dụng không sở hữu bảng |
| Chưa xuất sổ phí phạt và nhật ký thì không xoá được trường | `tenancy.purge_tenant()` kiểm `exported_at` |
| Ghi chú riêng tư chỉ chủ nhân đọc được | Row-Level Security |
| Dữ liệu trường này không lẫn sang trường khác | RLS bắt buộc trên mọi bảng; khoá ngoại và ràng buộc duy nhất gồm `tenant_id` |

Kiểm tra tranh chấp: 200 yêu cầu từ các bạn đọc ngẫu nhiên, 50 kết nối đồng thời, giành một tài liệu có 5 bản. Kết quả đúng 5 lượt mượn mở, không
giao dịch nào lỗi. Giới hạn đang tính **theo từng tài liệu**; nếu hợp đồng tính chung cho cả gói, chuyển sang khoá và đếm theo `licence_id`.

`borrow_digital()` chỉ lo phần đếm bản. Kiểm tra nhóm người dùng, học phần và địa điểm thực hiện ở module `access` trước khi gọi.

## 3.4. Vòng đời dữ liệu cá nhân

Lịch sử đọc cho biết quan điểm, sức khoẻ, tôn giáo của một người. Mặc định là giữ ít nhất có thể.

| Dữ liệu | Thời hạn đề xuất | Sau đó |
|---|---|---|
| Lượt mượn in | 90 ngày sau khi trả và hết nợ | Xoá liên kết tới người, giữ nhóm và khoa |
| Lượt mượn số | 30 ngày sau khi hết hạn | Như trên |
| Nhật ký tìm kiếm | Không gắn danh tính ngay từ lúc ghi | Gộp thống kê sau 90 ngày |
| Nhật ký phiên đọc (phát hiện lạm dụng) | 30 ngày | Xoá |
| Nhật ký kiểm toán hành động quản trị | 24 tháng | Worker tự gỡ cả phân vùng tháng |
| Sổ phí phạt | Theo quy định kế toán của trường | Lưu trữ |
| Tài khoản người rời trường | 12 tháng, sau đó chuyển `erased` | Thay thông tin nhận dạng bằng giá trị ngẫu nhiên |
| Ghi chú, tủ sách | Đến khi chủ nhân xoá; cho xuất trước khi rời trường | Xoá |

**Phân vùng nhật ký.** `platform.audit_log` chia theo tháng, ranh giới tính theo giờ UTC, và không có phân vùng dự phòng: hết phân vùng thì mọi thao tác có ghi nhật ký (biên mục, nối tài khoản) đều lỗi. Vì vậy `worker` gọi `platform.ensure_audit_partitions()` lúc khởi động và mỗi 6 giờ để luôn có sẵn 3 tháng tới. Không tạo được thì ghi lỗi nói rõ còn mấy tháng và thử lại sau 10 phút. Worker dừng hẳn thì không ai báo, nên hệ thống giám sát cần hỏi thêm câu này và cảnh báo khi kết quả nhỏ hơn 2:

```sql
SELECT platform.audit_months_ahead();
```

Cùng lượt đó worker gọi `platform.drop_expired_audit_partitions()` để gỡ các phân vùng có cả tháng nằm trước mốc "đầu tháng này (UTC) lùi 24 tháng", nên luôn còn đủ 24 tháng trọn vẹn cộng tháng đang chạy: dòng cũ nhất bị gỡ khi đã được từ 24 tới 25 tháng. Gỡ là `DROP` cả phân vùng, không xoá từng dòng. Lệnh này phải khoá hẳn bảng cha trong chốc lát, nên chỉ chờ khoá 1 giây; bảng đang bận thì ghi cảnh báo và thử lại sau 10 phút. Thời hạn 24 tháng nằm trong hàm, đổi thì phải sửa `docs/database/schema/15-platform.sql`. Trường đang rời đi cũng theo thời hạn này, nên bản xuất nhật ký ([mục 9.6](09-nhieu-truong.md#96-thêm-khôi-phục-và-gỡ-một-trường)) chỉ có tối đa khoảng 25 tháng gần nhất.

Bạn đọc có thể tự bật "giữ lịch sử mượn của tôi" và tắt bất cứ lúc nào. Các thời hạn là đề xuất ban đầu, cần bộ phận pháp chế duyệt.

## 3.5. Tạo dữ liệu ban đầu

Không có phần mềm cũ để chuyển dữ liệu, nên nguồn là sổ sách, tệp Excel, đĩa hoặc ổ chứa luận văn, và chính các cuốn sách trên kệ.

| Nguồn | Cách đưa vào |
|---|---|
| Danh sách Excel, sổ đăng ký cá biệt | Mẫu nhập chuẩn; chuyển bảng mã TCVN3, VNI sang Unicode NFC; chạy thử và báo lỗi từng dòng trước khi ghi |
| Sách có ISBN | Quét mã, tự lấy biểu ghi qua Z39.50/SRU; thủ thư chỉ kiểm tra lại |
| Sách không có ISBN, giáo trình nội bộ | Nhập bằng biểu mẫu rút gọn; chụp trang bìa và trang tên sách |
| Tệp luận văn, giáo trình số | Nhập hàng loạt CSV + ZIP. Chưa rõ căn cứ bản quyền thì để `closed` |
| Người dùng, lớp, học phần | Đồng bộ từ Quản lý đào tạo, không nhập tay |

Thứ tự làm:

1. **Đo thử 500 cuốn** ở giai đoạn 0: thời gian mỗi cuốn (tìm biểu ghi, dán mã vạch/RFID, xếp lại) và tỷ lệ tự tìm được qua ISBN. Nhân với tổng số sách để lập kế hoạch nhân lực; không đoán trước con số này.
2. **Giáo trình của học kỳ tới trước**, rồi sách mới nhập, rồi phần còn lại.
3. **Biên mục khi mượn**: cuốn chưa có trong hệ thống được tạo nhanh ngay tại quầy và đánh dấu để bổ sung sau. Nhờ vậy không cần xong toàn bộ kho mới mở cửa.
4. **Chống trùng từ đầu**: ISBN khớp thì thêm bản vào biểu ghi có sẵn; nhan đề, tác giả, năm gần giống thì hỏi thủ thư. Không tự gộp khi nghi ngờ.

Mọi lần nhập đều chạy lại được mà không sinh bản ghi trùng, và hoàn tác được theo lô.
