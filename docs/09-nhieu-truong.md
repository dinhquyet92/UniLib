# 9. Nhiều trường trên một hệ thống

Một bản cài UniLib phục vụ nhiều trường (tenant). Mỗi trường có tên miền, nhận diện, đăng nhập, LMS, Quản lý đào tạo, quy chế và dữ liệu riêng. Người dùng của trường này không biết trường khác cũng dùng UniLib.

**Trường khác với cơ sở.** Một trường nhiều cơ sở vẫn là **một** tenant: các cơ sở dùng chung bạn đọc, danh mục và thương hiệu (`iam.library`).

## 9.1. Quyết định: chung ứng dụng, mỗi trường một CSDL

| Cách | Cách ly | Vận hành | Kết luận |
|---|---|---|---|
| Chung bảng, thêm cột `tenant_id` và RLS | Một câu truy vấn hoặc một quyền sai là lộ dữ liệu trường khác | Một CSDL | Hợp với hàng nghìn khách nhỏ, không phải trường đại học |
| Mỗi trường một schema | Trung bình. UniLib đã dùng schema cho module nên số schema nhân lên | Rối | Không chọn |
| **Mỗi trường một CSDL, chung cụm** | **Tài khoản trường này không nối được CSDL trường kia** | Chạy migration nhiều lần | **Chọn** |
| Mỗi trường một bản cài | Cao nhất | Nhân mọi chi phí | Chỉ khi trường bắt buộc đặt máy tại chỗ |

Lý do chính: lịch sử mượn đọc là dữ liệu nhạy cảm, số trường tính bằng chục chứ không phải nghìn, và trường nào cũng có thể đòi mang dữ liệu đi. Với cách này, sao lưu, chuyển đi hay xoá một trường là thao tác trên **một** CSDL.
Các bảng nghiệp vụ **không cần cột `tenant_id`**, nên không ai quên lọc theo trường được.

Cách này hợp với khoảng vài chục trường. Đây là đánh giá thiết kế, chưa đo; nếu tiến tới hàng trăm trường thì phải xem lại số kết nối và thời gian migration.

## 9.2. Nhận ra trường từ đâu

```mermaid
flowchart LR
  a[lib.truong-a.edu.vn] --> px[Proxy, TLS]
  b[lib.truong-b.edu.vn] --> px
  px --> app[Next.js và NestJS<br/>dùng chung]
  app -- 1. tên miền --> ctl[(unilib_control)]
  app -- 2. tài khoản app_truonga --> da[(unilib_truonga)]
  app -- 2. tài khoản app_truongb --> db[(unilib_truongb)]
```

Trường được suy ra **chỉ từ tên miền** mà proxy đã xác nhận. Không nhận mã trường từ tham số, thân yêu cầu hay header do trình duyệt gửi.

1. Tra `control.route`, cache 60 giây. Tên miền lạ, chưa xác minh, hoặc trường đang tạm dừng: trả 404.
2. Ngữ cảnh trường được giữ trong `AsyncLocalStorage`. Mã nào cần CSDL mà không có ngữ cảnh thì **báo lỗi**, không có trường mặc định.
3. Lấy kết nối của đúng trường. Khi mở kết nối mới, đối chiếu `platform.tenant_identity` với trường đang phục vụ; lệch là đóng.
4. Phiên đăng nhập gắn với trường. Cookie chỉ thuộc đúng tên miền (không đặt `Domain`); token phải đúng `issuer` và `client_id` của trường đó.

Tác vụ nền cũng vậy: mỗi việc trong hàng đợi mang mã trường, và worker dựng ngữ cảnh trước khi chạy.

## 9.3. Tách những gì

| Thành phần | Cách tách |
|---|---|
| PostgreSQL | CSDL `unilib_{slug}`, vai trò `app_{slug}`; thu hồi `CONNECT` của `PUBLIC` |
| SeaweedFS | Bộ bucket `{slug}-quarantine`, `{slug}-originals`, `{slug}-serving`; mỗi trường một bộ danh tính S3 |
| OpenSearch | Chỉ mục riêng `{slug}-instance-v{n}`, kể cả chỉ mục vector của trợ lý AI |
| Valkey, BullMQ | Tiền tố khoá theo trường, hàng đợi riêng. Đây là tách theo quy ước, không phải theo quyền |
| Next.js | Proxy của Next.js viết lại đường dẫn thành `/{slug}/...` ở bên trong. **Bắt buộc**, vì cache trang theo đường dẫn: thiếu bước này trang trường A có thể hiện cho trường B |
| CDN | Khoá cache gồm tên miền |
| Đăng nhập | Mỗi trường một nhà cung cấp OIDC. Trường đầu tiên dùng WSO2 ([mục 4.2](04-tich-hop.md#42-đăng-nhập-một-lần-với-wso2)) |
| LMS | Mỗi trường một địa chỉ `kho.{tên miền}`; hợp đồng ở [tài liệu 8](08-tuong-thich-dspace.md) giữ nguyên |
| Bí mật | Vault, đường dẫn theo trường. CSDL điều khiển chỉ giữ đường dẫn |
| Nhật ký, số đo | Có nhãn trường; người của trường chỉ xem được nhãn của mình |

**Một trường không làm chậm trường khác:** giới hạn yêu cầu/giây, số việc nền cùng lúc và dung lượng theo từng trường, đặt ở `control.tenant`. Trường lớn chuyển sang cụm PostgreSQL riêng bằng cách đổi `db_cluster`.

## 9.4. Nhận diện thương hiệu

Quản trị của trường tự chỉnh ở **Cấu hình > Nhận diện**, không cần lập trình hay phát hành lại. Giá trị nằm ở bảng `platform.brand` trong CSDL của trường.

| Trường tự đổi | Cột | Giới hạn |
|---|---|---|
| Tên trường, tên thư viện (Việt, Anh) | `school_name`, `library_name` | Bắt buộc có tiếng Việt |
| Logo, biểu tượng trình duyệt | `logo_key`, `favicon_key` | PNG, WebP hoặc SVG |
| Màu chính, màu nhấn | `primary_color`, `accent_color` | Đủ tương phản mới công bố được |
| Kiểu chữ tiêu đề | `heading_font` | Có chân hoặc không chân, đều đủ dấu tiếng Việt |
| Góc nút và khung | `corner` | Vuông, bo nhẹ, tròn |
| Ảnh trang chủ | `hero_key` | Trống thì dùng tranh mặc định, tô theo màu của trường |
| Liên hệ ở chân trang | `contact` | |

**Không cho đổi:** bố cục, cỡ chữ, màu trạng thái và cảnh báo, chú thích trợ năng. Không cho nhập CSS hay HTML tự do: vừa là lỗ hổng bảo mật, vừa làm mỗi lần nâng cấp thành một lần sửa tay cho từng trường.

**Áp dụng ở mọi nơi bạn đọc thấy:** cổng bạn đọc, ứng dụng thủ thư, trang đăng nhập của UniLib, email, phiếu mượn in, biểu tượng ứng dụng trên điện thoại, ảnh xem trước khi chia sẻ liên kết. Trang đăng nhập của WSO2 do WSO2 quản lý, phải chỉnh ở đó.

Quy trình: sửa **bản nháp** → xem thử → **công bố**. Bản cũ được giữ nguyên để quay lại. CSDL tự bảo đảm:

- Mỗi trường có đúng một bản đang dùng và tối đa một bản nháp.
- Bản đã công bố không sửa được, chỉ thay bằng bản khác.
- Màu chính phải tương phản với nền trắng từ 4,5:1, màu nhấn phải tương phản với chữ đậm từ 4,5:1 (WCAG AA). Không đạt thì **không công bố được**, dù gọi từ đâu.
- Màu phải đúng dạng `#rrggbb`, nên không chèn được CSS.

**Cách đưa ra giao diện.** Next.js đọc bản đang dùng (cache theo trường, xoá khi có sự kiện `brand.published`) và in ra biến CSS ngay trong trang đầu, nên không bị nháy màu:

```css
:root {
  --brand-primary: #6b1426;
  --brand-accent: #e8c987;
  --brand-heading: "Source Serif 4", Georgia, serif;
  --brand-radius: 0px;
}
```

`packages/ui` chỉ dùng các biến này; CI chặn mã màu viết thẳng trong hai ứng dụng. Các sắc độ đậm, nhạt được tính từ màu chính, trường không phải chọn.

**Logo là tệp do người ngoài tải lên.** SVG có thể chứa mã chạy được, nên đi qua cùng quy trình quét ở [mục 5.4](05-bao-mat.md#54-xử-lý-tệp-nộp), chuyển thành PNG và WebP rồi mới phát từ tên miền kho.

## 9.5. Ai quản lý

| Vai trò | Làm được | Không làm được |
|---|---|---|
| Quản trị nền tảng | Tạo, tạm dừng trường; tên miền, hạn mức, phiên bản | Xem bạn đọc, tài liệu, lịch sử mượn của trường |
| Quản trị trường | Nhận diện, đăng nhập, LMS, quy chế, phân quyền trong trường | Thấy trường khác |

Khi cần hỗ trợ, người của trường duyệt một quyền truy cập **có lý do, tối đa 4 giờ**, ghi vào `control.support_access`. Bảng này chỉ thêm, không sửa, không xoá.

## 9.6. Thêm một trường

1. Tạo dòng `control.tenant`, CSDL, vai trò, bucket, chỉ mục bằng một lệnh, chạy lại được khi đứt giữa chừng.
2. Trường trỏ DNS và chứng minh sở hữu tên miền; chứng chỉ TLS cấp tự động.
3. Cấu hình đăng nhập, LMS, Quản lý đào tạo; bấm "Kiểm tra kết nối" từng mục.
4. Đặt nhận diện, nhập quy chế mượn, nạp dữ liệu ban đầu.
5. Chuyển trạng thái sang `active`.

**Nâng cấp:** migration chạy lần lượt từng trường, bắt đầu từ một trường thử; hỏng thì dừng, các trường sau giữ bản cũ. Vì trong lúc đó hai phiên bản lược đồ cùng tồn tại, mọi thay đổi phải theo kiểu mở rộng trước, dọn sau.

**Khôi phục một trường:** khôi phục theo thời điểm của PostgreSQL áp dụng cho cả cụm, nên phải dựng lại ở cụm tạm, xuất đúng CSDL của trường đó rồi nạp vào. Vì vậy cần thêm bản `pg_dump` hằng đêm theo từng trường.

**Rời đi:** xuất CSDL, tệp gốc và biểu ghi MARC cho trường, chờ xác nhận, rồi xoá và lập biên bản.

## 9.7. Pháp lý

Khi phục vụ trường khác, đơn vị vận hành UniLib xử lý dữ liệu cá nhân **thay mặt** trường đó. Cần hợp đồng xử lý dữ liệu với từng trường, và hồ sơ đánh giá tác động theo pháp luật về bảo vệ dữ liệu cá nhân ([mục 5.7](05-bao-mat.md#57-khung-pháp-lý-việt-nam)). Pháp chế cần xác nhận trước khi ký với trường thứ hai.
Giấy phép tài liệu mua của nhà xuất bản thường theo từng trường: **không tự chia sẻ tài liệu giữa các trường**.

## 9.8. Đã kiểm chứng

Lược đồ: [`control.sql`](database/control.sql) cho danh bạ các trường, [`schema.sql`](database/schema.sql) cho từng trường. [`verify-tenants.sh`](database/verify-tenants.sh) dựng hai trường thử trên PostgreSQL 18.7: **22/22 kiểm tra đạt**, trong đó có:

- tài khoản trường 1 bị từ chối khi nối CSDL trường 2 và CSDL điều khiển;
- tên miền chưa xác minh, trường tạm dừng không được phục vụ;
- màu quá nhạt không công bố được và bản đang dùng không bị ảnh hưởng; quay lại được bản cũ.

**Chưa kiểm:** ngữ cảnh trường trong NestJS, cache của Next.js, SeaweedFS và OpenSearch theo trường, số kết nối khi có nhiều trường. Các phần này chưa có mã; giai đoạn 0 phải có bài thử "gọi chéo trường" chạy trong CI.

SeaweedFS cần thử sớm: nhiều bucket có thể làm tăng số volume, ảnh hưởng tới cách tính dung lượng ở [mục 7.2](07-luu-tru-seaweedfs.md#72-cụm-và-dung-lượng).
