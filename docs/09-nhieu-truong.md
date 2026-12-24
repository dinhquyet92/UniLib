# 9. Nhiều trường trên một hệ thống

Một bản cài UniLib phục vụ nhiều trường (tenant). Mỗi trường có tên miền, nhận diện, đăng nhập, LMS, Quản lý đào tạo, quy chế và dữ liệu riêng. Người dùng của trường này không biết trường khác cũng dùng UniLib.

**Trường khác với cơ sở.** Một trường nhiều cơ sở vẫn là **một** tenant: các cơ sở dùng chung bạn đọc, danh mục và thương hiệu (`iam.library`).

## 9.1. Quyết định: dùng chung một CSDL

Mọi trường dùng chung ứng dụng và **một CSDL PostgreSQL**. Mỗi bảng nghiệp vụ có cột `tenant_id`, và PostgreSQL tự lọc theo trường bằng Row-Level Security (RLS).

| | Chung một CSDL (**chọn**) | Mỗi trường một CSDL |
|---|---|---|
| Nâng cấp | Migration chạy một lần | Chạy lại cho từng trường |
| Kết nối | Một bộ kết nối dùng chung | Mỗi trường một bộ |
| Thêm trường | Thêm vài dòng dữ liệu | Tạo CSDL, tài khoản |
| Số trường | Nhiều trường nhỏ vẫn ổn | Hợp với vài chục |
| Cách ly | Do RLS và ràng buộc giữ; sai một chỗ là có thể lộ | Tài khoản không nối được CSDL trường khác |
| Khôi phục một trường | Phải lọc riêng dữ liệu của trường đó | Khôi phục đúng một CSDL |

Hai dòng cuối là cái giá của lựa chọn này. Mục 9.2 và 9.3 bù cho dòng cách ly, mục 9.6 cho dòng khôi phục.

**Đường lui:** vì mọi bảng đều có `tenant_id`, sau này một trường lớn hoặc có yêu cầu pháp lý riêng vẫn tách sang bản cài khác được mà không đổi lược đồ.

## 9.2. Nhận ra trường từ đâu

```mermaid
flowchart LR
  a[lib.truong-a.edu.vn] --> px[Proxy, TLS]
  b[lib.truong-b.edu.vn] --> px
  px --> app[Next.js và NestJS<br/>dùng chung]
  app -- 1. tên miền --> r[tenancy.resolve]
  app -- 2. giao dịch có app.tenant_id --> rls{RLS}
  subgraph db[Một CSDL PostgreSQL]
    r
    rls --> t[(Bảng dùng chung,<br/>chỉ thấy dòng của trường)]
  end
```

Trường được suy ra **chỉ từ tên miền** mà proxy đã xác nhận. Không nhận mã trường từ tham số, thân yêu cầu hay header do trình duyệt gửi.

1. Gọi `tenancy.resolve(tên miền)`, cache 60 giây. Tên miền lạ, chưa xác minh, hoặc trường đang tạm dừng: trả 404.
2. Ngữ cảnh trường được giữ trong `AsyncLocalStorage`. Mã nào cần CSDL mà không có ngữ cảnh thì **báo lỗi**, không có trường mặc định.
3. Mọi truy vấn chạy trong giao dịch, mở đầu bằng `set_config('app.tenant_id', $1, true)`. Tham số `true` làm giá trị mất đi khi giao dịch kết thúc, nên kết nối trả về bộ dùng chung không mang theo trường cũ.
4. Phiên đăng nhập gắn với trường. Cookie chỉ thuộc đúng tên miền (không đặt `Domain`); token phải đúng `issuer` và `client_id` của trường đó.

```ts
await db.transaction((tx) => tx.query(sql`SELECT title FROM catalog.instance WHERE id = ${id}`));
```

`Database` ([mã nguồn](../apps/api/src/database/database.ts)) tự mở giao dịch và đặt trường; mã nghiệp vụ không lấy được kết nối trần. Hai điểm dễ sai khi dùng chung kết nối:

- `tx` bị khoá ngay khi giao dịch xong. Mã quên `await` hoặc giữ `tx` lại sẽ báo lỗi, thay vì chạy trên kết nối đã thuộc về trường khác.
- Chỉ nhận câu lệnh tạo bằng thẻ `` sql`...` ``, nên giá trị luôn là tham số, không ghép chuỗi được.

Tác vụ nền cũng vậy: mỗi việc trong hàng đợi mang mã trường. Tác vụ quét chung, như gửi outbox, lấy danh sách từ `tenancy.active_tenants()` rồi đi lần lượt từng trường. Chỉ tài khoản thuộc `unilib_worker` (dùng cho `worker` và các lệnh vận hành) gọi được hàm này; API dùng `unilib_app`, chỉ tra được trường của tên miền đang gọi.

## 9.3. Tách những gì

**Trong CSDL**, mỗi lớp dưới đây đứng độc lập, lớp này hỏng thì còn lớp kia:

| Lớp | Chặn điều gì |
|---|---|
| RLS bật và `FORCE` trên mọi bảng, kể cả phân vùng | Mã quên `WHERE tenant_id`: vẫn chỉ thấy trường mình. Quên đặt trường: thấy 0 dòng, không ghi được |
| Policy `tenant_boundary` kiểu `RESTRICTIVE` | Policy thêm sau có viết lỏng cũng không nới được ranh giới |
| Khoá ngoại gồm cả `tenant_id` | PostgreSQL kiểm khoá ngoại mà **bỏ qua RLS**. Thiếu lớp này, trường B ghi được lượt mượn trỏ vào sách của trường A |
| Ràng buộc duy nhất gồm cả `tenant_id` | Lỗi "trùng" làm lộ rằng trường khác có dữ liệu đó. Hai trường cũng được dùng trùng mã vạch |
| Tài khoản `unilib_app` không sở hữu bảng, không có `BYPASSRLS` | Ứng dụng không tự tắt được bảo vệ |
| View `tenancy.unprotected_table`, CI bắt buộc rỗng | Bảng mới quên bảo vệ thì không phát hành được |

**Quy tắc khi viết mã:**

- Migration tạo bảng mới phải gọi `tenancy.protect_all()`.
- View phải có `security_invoker = true`; mặc định view chạy bằng quyền của chủ sở hữu. Không dùng materialized view cho dữ liệu của trường, vì RLS không áp dụng được cho nó.
- Hàm `SECURITY DEFINER` chỉ nằm trong schema `tenancy` (ngoại lệ: `platform.ensure_audit_partitions()`), khoá `search_path`, không mở cho `PUBLIC` và phải có người duyệt. `docs/database/verify/99-ranh-gioi.sql` giữ danh sách đã duyệt; thêm hàm mới mà không sửa danh sách thì CI báo lỗi.
- Cột dùng để tra cứu phải là kiểu có phép so sánh `LEAKPROOF`. `citext` không đạt nên dưới RLS chỉ mục trên cột đó không được dùng; vì vậy email lưu chữ thường trong cột `text`.

> **Giới hạn cần biết.** RLS chống lỗi của lập trình viên, không chống được người đã chạy được SQL tuỳ ý bằng tài khoản ứng dụng: họ có thể tự đổi `app.tenant_id`. Vì vậy mọi truy vấn phải có tham số,
> CI chặn ghép chuỗi SQL, và kiểm thử xâm nhập phải có bài gọi chéo trường. Tách `unilib_worker` chỉ bớt được một bước: tài khoản API không liệt kê được mã của các trường.

**Ngoài CSDL:**

| Thành phần | Cách tách |
|---|---|
| SeaweedFS | Bộ bucket `{slug}-quarantine`, `{slug}-originals`, `{slug}-serving`; mỗi trường một bộ danh tính S3 |
| OpenSearch | Chỉ mục riêng `{slug}-instance-v{n}`, kể cả chỉ mục vector của trợ lý AI |
| Valkey, BullMQ | Tiền tố khoá theo trường, hàng đợi riêng. Đây là tách theo quy ước, không phải theo quyền |
| Next.js | Proxy của Next.js viết lại đường dẫn thành `/{slug}/...` ở bên trong. **Bắt buộc**, vì cache trang theo đường dẫn: thiếu bước này trang trường A có thể hiện cho trường B |
| CDN | Khoá cache gồm tên miền |
| Đăng nhập | Mỗi trường một nhà cung cấp OIDC. Trường đầu tiên dùng WSO2 ([mục 4.2](04-tich-hop.md#42-đăng-nhập-một-lần-với-wso2)) |
| LMS | Mỗi trường một địa chỉ `kho.{tên miền}`; hợp đồng ở [tài liệu 8](08-tuong-thich-dspace.md) giữ nguyên |
| Handle | Mỗi trường một tiền tố và một dãy số riêng (`catalog.next_handle_suffix()`) |
| Bí mật | Vault, đường dẫn theo trường. `tenancy.integration` chỉ giữ đường dẫn |
| Nhật ký, số đo | Có nhãn trường; người của trường chỉ xem được nhãn của mình |

**Một trường không làm chậm trường khác:** giới hạn yêu cầu/giây, số việc nền cùng lúc và dung lượng theo từng trường, đặt ở `tenancy.tenant`. Mỗi câu truy vấn có `statement_timeout`; báo cáo nặng chạy trên bản dự phòng chỉ đọc.

## 9.4. Nhận diện thương hiệu

Quản trị của trường tự chỉnh ở **Cấu hình > Nhận diện**, không cần lập trình hay phát hành lại. Giá trị nằm ở bảng `platform.brand`, mỗi trường chỉ thấy và sửa được dòng của mình.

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

**Mặc định của trường đầu tiên** là phong cách A "học thuật, trang trọng": đỏ rượu `#6b1426`, vàng `#e8c987`, tiêu đề có chân, góc vuông. [`seed-truong-dau-tien.sql`](database/seed-truong-dau-tien.sql) ghi bộ này thành phiên bản 1 khi tạo trường; trường chỉnh tiếp trên giao diện.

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

Màn hình quản trị nền tảng dùng tài khoản `unilib_platform`, chỉ có quyền trên schema `tenancy`.

| Vai trò | Làm được | Không làm được |
|---|---|---|
| Quản trị nền tảng | Tạo, tạm dừng trường; tên miền, hạn mức | Xem bạn đọc, tài liệu, lịch sử mượn của trường |
| Quản trị trường | Nhận diện, đăng nhập, LMS, quy chế, phân quyền trong trường | Xem dữ liệu nghiệp vụ khi chưa có vai trò của việc đó; thấy trường khác |

**Quản trị không xem dữ liệu nghiệp vụ.** Vai trò quản trị, ở nền tảng hay ở trường, không kèm quyền xem bạn đọc, lượt mượn, lịch sử đọc hay biểu ghi. Ai cần xem phải được trường cấp đúng vai trò của việc đó (ví dụ `cataloger`) trong `iam.role_grant`.

**Hỗ trợ kỹ thuật** cũng đi đường đó, không có lối vào riêng: trường tạo hồ sơ cho người hỗ trợ, cấp vai trò cần thiết và đặt `expires_at`. Hết hạn là mất quyền ngay ở yêu cầu kế tiếp.

CSDL giữ quy tắc này: `unilib_platform` chỉ chạm được `tenancy.tenant` và `tenancy.domain`. Nó không sửa được cấu hình đăng nhập, vì đổi được máy chủ định danh là giả được mọi tài khoản của trường.

> **Giới hạn cần biết.** Người giữ tài khoản superuser của PostgreSQL, mật khẩu của `unilib_app`, `unilib_worker` hay máy chủ vẫn đọc được dữ liệu. Các mật khẩu này chỉ để trong Vault cho tiến trình dùng, không giao cho quản trị viên; mỗi lần lấy ra phải có hai người và để lại nhật ký.
> Quản trị trường cấp vai trò và sửa cấu hình đăng nhập ở ứng dụng thủ thư ([mục 18.4](18-viec-nho-con-no.md#184-phân-quyền-và-cấu-hình-đăng-nhập-cho-quản-trị-trường)), không tự cấp vai trò cho chính mình được. Cấu hình đăng nhập đi qua hàm hẹp `tenancy.set_login_config`, chỉ đổi dòng `oidc` của trường đang đặt; `unilib_platform` không gọi được. Quản trị trường đầu tiên vẫn cấp bằng SQL lúc cài đặt.

## 9.6. Thêm, khôi phục và gỡ một trường

1. Tạo dòng `tenancy.tenant`, bucket và chỉ mục bằng một lệnh, chạy lại được khi đứt giữa chừng.
2. Trường trỏ DNS và chứng minh sở hữu tên miền; chứng chỉ TLS cấp tự động.
3. Cấu hình đăng nhập, LMS, Quản lý đào tạo; bấm "Kiểm tra kết nối" từng mục.
4. Đặt nhận diện, nhập quy chế mượn, nạp dữ liệu ban đầu.
5. Chuyển trạng thái sang `active`.

**Nâng cấp:** migration chạy một lần cho mọi trường, nên hỏng là hỏng cho tất cả. Phải thử trên bản sao dữ liệu trước, theo kiểu mở rộng rồi thu gọn, và đặt `lock_timeout` để không khoá bảng đang dùng. Tính năng mới vẫn bật dần theo từng trường bằng cờ.

**Khôi phục một trường:** khôi phục theo thời điểm áp dụng cho cả cụm. Muốn lấy lại riêng một trường thì dựng bản khôi phục ở cụm tạm, xuất các dòng của trường đó rồi nạp lại. Việc này lâu và dễ sai hơn CSDL riêng, nên phải có sẵn công cụ và diễn tập mỗi học kỳ.
Xoá nhầm trong ứng dụng thường xử lý được bằng trạng thái `withdrawn` và nhật ký, không cần tới bước này.

**Rời đi.** Làm đúng thứ tự, vì sau bước 2 trường không đăng nhập được nữa:

1. **Khi trường còn hoạt động:** xuất biểu ghi MARC ở ứng dụng thủ thư, chép tệp gốc từ bucket `{slug}-originals`, để bạn đọc tự lấy ghi chú của mình. Trường xác nhận đã nhận đủ.
2. **Đóng trường:** `UPDATE tenancy.tenant SET status = 'closing', closing_at = now() WHERE slug = '...'`. Cổng, ứng dụng thủ thư và việc nền của trường dừng trong vòng một phút.
3. **Sau ít nhất 5 phút, xuất sổ phí phạt và nhật ký kiểm toán** bằng tài khoản thuộc `unilib_worker`:

   ```bash
   node apps/api/dist/export.js --truong <mã trường> --thu-muc <thư mục mới>
   ```

   Lệnh ghi `so-phi-phat.csv`, `nhat-ky.jsonl` và `tom-tat.json` (số dòng, số dư, SHA-256), rồi mới ghi `exported_at`. Hỏng giữa chừng thì trường vẫn coi là chưa xuất. Tệp không mã hoá và có họ tên, mã sinh viên: giao cho trường rồi xoá bản tạm trên máy chủ.
4. **Bàn giao:** trường đối chiếu số dư và SHA-256, ký nhận. Sổ phí phạt phải lưu theo quy định kế toán của trường.
5. **Sau 30 ngày kể từ bước 2,** superuser gọi `SELECT tenancy.purge_tenant('<mã trường>')`. Hàm này xoá dòng của trường ở mọi bảng có `tenant_id`, kể cả bảng thêm về sau. Nó từ chối khi chưa xuất, khi bản xuất có từ trước lúc đóng, hoặc khi có dòng sổ phí phạt hay nhật ký ghi sau lần xuất.
6. **Xoá phần ngoài CSDL bằng tay:** ba bucket và danh tính S3, chỉ mục OpenSearch, bí mật trong Vault, bản ghi DNS và chứng chỉ. Chưa có lệnh gộp.

Lệnh ở bước 3 **chưa** xuất tệp gốc, MARC, lượt mượn, bạn đọc hay ghi chú; `exported_at` chỉ chứng minh sổ phí phạt và nhật ký đã ra tệp. Dữ liệu còn trong bản sao lưu tới khi bản đó hết hạn; phải ghi rõ trong hợp đồng.

## 9.7. Pháp lý

Khi phục vụ trường khác, đơn vị vận hành UniLib xử lý dữ liệu cá nhân **thay mặt** trường đó. Cần hợp đồng xử lý dữ liệu với từng trường, và hồ sơ đánh giá tác động theo pháp luật về bảo vệ dữ liệu cá nhân ([mục 5.7](05-bao-mat.md#57-khung-pháp-lý-việt-nam)). Pháp chế cần xác nhận trước khi ký với trường thứ hai.
Giấy phép tài liệu mua của nhà xuất bản thường theo từng trường: **không tự chia sẻ tài liệu giữa các trường**.

## 9.8. Đã kiểm chứng

[`database/verify/`](database/verify) chạy bằng tài khoản ứng dụng `unilib_app` trên PostgreSQL 18.7: **149/149 kiểm tra đạt**. Phần ranh giới giữa các trường gồm:

- trường 2 đếm **mọi** bảng nghiệp vụ và không thấy dòng nào của trường 1; quên đặt trường cũng thấy 0 dòng;
- trường 2 không mượn được sách hay tài liệu số của trường 1 dù biết đúng mã;
- không ghi được dòng mang mã trường khác, không chuyển được dòng sang trường khác, không tắt được RLS;
- mọi khoá ngoại và chỉ mục duy nhất đều có `tenant_id`; bảng mới quên bảo vệ bị phát hiện;
- xoá trường 1 không để sót dòng nào ở mọi bảng (gồm lần nhập MARC, phiên đọc, trang đang đọc) và trường 2 còn nguyên;
- chưa xuất sổ phí phạt và nhật ký thì không xoá được trường; API không liệt kê được các trường.

Bộ kiểm tra này đã bắt được một lỗi thật khi chuyển lược đồ: chỉ mục `one_open_loan_per_item` thiếu `tenant_id`, đủ để trường này dò ra sách của trường kia đang được mượn.

**Tốc độ**, 20 trường, mỗi trường 50.000 cuốn và 30.000 bạn đọc, máy 4 vCPU, 16 kết nối, 25 giây: khoảng **1.500 giao dịch mượn trả/giây**, không lỗi, không cuốn nào có hai lượt mượn mở, không lượt nào lẫn trường.
Tra theo email, mã sinh viên, mã vạch, mã tài liệu và sách quá hạn đều dùng chỉ mục, dưới 0,1 ms. Đây là phép đo ngắn, chưa thay cho kiểm thử tải.

**Trong NestJS**, [bài thử gọi chéo trường](../apps/api/test/cross-tenant.test.ts) chạy trong CI ở mỗi lần đẩy mã, trên PostgreSQL 18 thật:

- 2.000 yêu cầu xen kẽ của hai trường trên 3 kết nối, không yêu cầu nào nhận nhầm dữ liệu; 200 yêu cầu ghi đều vào đúng trường;
- giả mạo `X-Forwarded-Host`, mã trường trong header, cookie, tham số hay thân yêu cầu đều vô hiệu;
- giao dịch lỗi, kết nối đứt giữa chừng, mã quên `await` hay đặt trường cho cả phiên đều không lây sang yêu cầu sau;
- API từ chối khởi động nếu tài khoản CSDL bỏ qua được RLS.

**Đăng nhập**, [ở API](../apps/api/test/auth.test.ts), [ở phần phiên](../packages/auth/test/login.test.ts) và [qua bản build của cổng web](../apps/web/test/thu-cong-web.mjs):

- token của trường này bị từ chối ở trường khác, kể cả khi hai trường dùng chung một máy chủ định danh;
- chép cookie sang tên miền trường khác, hoặc bắt đầu đăng nhập ở trường này rồi kết thúc ở trường kia, đều không vào được;
- cùng một mã sinh viên ở hai trường là hai người khác nhau; đăng xuất từ xa ở một trường không đụng tới trường kia;
- 200 trang xen kẽ của hai trường trên cổng web, không trang nào lẫn nhận diện hay người dùng.

**Tải tệp lên**, [với PostgreSQL, SeaweedFS và ClamAV thật](../apps/api/test/upload.test.ts) và [bằng trình duyệt thật](../apps/admin/test/ban-doc-online.mjs): người trường khác không xem, tải, đổi quyền hay huỷ được gì dù biết đúng mã; worker của trường này không nhận việc của trường kia. Bài thử cũng gồm tệp nhiễm, tệp giả đuôi, quá cỡ, đứt giữa chừng, worker chết, hai người cùng đổi quyền và ngừng cho đọc khi đang có người đọc.

**Tìm kiếm**, [với OpenSearch thật](../apps/api/test/search.test.ts): 300 lượt tìm xen kẽ hai trường không lẫn kết quả hay số đếm; cố tình đặt tài liệu của trường B vào chỉ mục trường A thì nội dung vẫn không hiện; mở mã tài liệu của trường khác qua cổng web nhận 404.

**Đọc online**, [với SeaweedFS và ClamAV thật](../apps/media-gateway/test/media.test.ts) và [bằng trình duyệt thật](../apps/web/test/doc-online.mjs):

- vé của trường này không dùng được ở tên miền phát tệp của trường khác; vé của người khác, vé hết hạn, vé chép sang trình duyệt khác đều bị từ chối;
- embargo, giấy phép hết hạn, sai nhóm, ngoài mạng thư viện: từ chối kèm lý do; gỡ tài liệu khi đang đọc thì dải kế tiếp đã bị chặn;
- tài liệu giới hạn N người không bao giờ có quá N lượt đọc cùng lúc; mỗi trường chỉ có khoá S3 của mình.

**Giao diện cho LMS**, [DSpace và OAI-PMH](../apps/api/test/dspace.test.ts) và [đóng vai LMS với bản build thật](../apps/web/test/lms.mjs): mã tài liệu, mã tệp, handle và định danh OAI của trường này mang sang tên miền trường khác đều như không tồn tại; tệp hạn chế không phát byte nào; địa chỉ lạ gửi vào ô hỏi quyền không được gọi tới.

**Trọn luồng**, [bằng trình duyệt thật](../apps/admin/test/tron-luong.mjs): thủ thư nhập sách và bản in, công bố, nạp PDF; bạn đọc tìm không dấu, thấy bản in, đăng nhập và đọc; thủ thư gỡ thì trình đọc dừng và kết quả tìm biến mất.

Tên miền phát tệp (`tenancy.domain`, `app = 'media'`) phải cùng tên miền gốc với cổng web của trường.

**Chưa kiểm:** PgBouncer, nhiều bucket trên cụm SeaweedFS thật, phân quyền tài khoản OpenSearch, xuất và khôi phục riêng một trường. Các phần này chưa có mã. Cổng web hiện không lưu cache trang nào; khi thêm cache phải thử lại.

SeaweedFS cần thử sớm: nhiều bucket có thể làm tăng số volume, ảnh hưởng tới cách tính dung lượng ở [mục 7.2](07-luu-tru-seaweedfs.md#72-cụm-và-dung-lượng).
