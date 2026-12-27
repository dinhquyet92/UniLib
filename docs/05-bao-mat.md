# 5. Bảo mật và tuân thủ

Chuẩn đích: OWASP ASVS mức 2; các chức năng quản trị và truy cập nội dung theo mức 3.

## 5.1. Tài sản và mối đe doạ

| Mối đe doạ | Khả năng | Biện pháp chính |
|---|---|---|
| Lấy cắp tài khoản sinh viên để tải hàng loạt bài báo. Nhà xuất bản có thể cắt truy cập **cả trường** | Cao | Phát hiện tải bất thường, hạn mức, khoá phiên tự động, xác thực lại |
| Tệp nộp chứa mã độc | Cao | Quét, xử lý trong container không mạng, phát lại từ bản đã chuẩn hoá |
| Xem dữ liệu người khác bằng cách đổi id (IDOR) | Cao | Kiểm quyền theo từng đối tượng ở một chỗ, test tự động, RLS cho dữ liệu riêng tư |
| Lộ dữ liệu từ trường này sang trường khác | Trung bình, hậu quả rất lớn | RLS bắt buộc trên mọi bảng, khoá ngoại gồm mã trường, tài khoản ứng dụng không bỏ qua được RLS, trường suy ra từ tên miền, test gọi chéo trường trong CI ([mục 9.3](09-nhieu-truong.md#93-tách-những-gì)) |
| Nội bộ lạm quyền, tra xem ai đọc gì | Trung bình | Tối thiểu quyền, nhật ký chỉ thêm, ẩn danh hoá sớm |
| Chạm được cổng nội bộ SeaweedFS rồi xoá tệp, bỏ qua Object Lock | Cao nếu để mặc định | JWT, mTLS, tường lửa; bản sao ở nơi khác ([mục 7.4](07-luu-tru-seaweedfs.md#74-bảo-mật)) |
| Mã độc tống tiền | Trung bình | Sao lưu bất biến, tài khoản tách biệt, diễn tập khôi phục |
| Chèn lệnh qua tài liệu vào trợ lý AI | Trung bình | Coi tài liệu là dữ liệu, trợ lý không có công cụ ghi, lọc quyền trước truy xuất |
| Gói phụ thuộc bị cài mã độc | Trung bình | Khoá phiên bản, chờ 7 ngày trước khi nâng, SBOM, quét CI, ký ảnh container |
| Bot cào dữ liệu làm nghẽn hệ thống | Cao | Giới hạn tốc độ, cache tại biên, OAI-PMH cho bên cần dữ liệu hợp pháp; hạn mức riêng cho IP của LMS |

## 5.2. Xác thực và phân quyền

**Phiên làm việc.** Next.js đóng vai BFF: token OIDC ở phía máy chủ, trình duyệt chỉ giữ cookie `HttpOnly; Secure; SameSite=Lax`. Lỗi XSS không lấy được token.
`web` và `admin` là hai ứng dụng Next.js với hai cookie phiên tách biệt, nên đăng nhập ở cổng bạn đọc không mở được phần quản trị. Yêu cầu ghi kiểm `Origin`; ở `admin` còn phải có header riêng `x-unilib` mà trang khác không gửi được nếu không qua kiểm tra CORS.

Phiên nằm ở Valkey, theo từng trường và từng ứng dụng: hết hạn sau 2 giờ không dùng, tối đa 12 giờ. Valkey chỉ giữ băm của mã phiên và nội dung mã hoá bằng chính mã đó, nên đọc trộm được Valkey cũng không lấy được phiên hay token.
Tên cookie có tiền tố `__Host-`: trình duyệt không gửi cookie của trường này cho tên miền của trường khác.

**Quyết định quyền** ở một nơi duy nhất, trả về kết quả kèm lý do:

```ts
decide(subject, action, resource, context): { allow: boolean; reason: ReasonCode; obligations: Obligation[] }
```

- **RBAC có phạm vi** cho nghiệp vụ: "thủ thư quầy *tại cơ sở 2*".
- **ABAC** cho nội dung số, kiểm theo thứ tự; sai một bước là từ chối: tài liệu còn công bố → giấy phép còn hạn → qua embargo → đúng nhóm → đúng học phần → đúng địa điểm → còn bản.
- **`obligations`** nói cách thực thi: `watermark`, `no_download`, `max_pages_per_hour`.

Hàm này là [`decide.ts`](../apps/api/src/modules/access/decide.ts), không đụng CSDL. View `access.online_object` dùng cho tìm kiếm phải khớp với nó; bài thử so hai bên trên 800 tổ hợp chính sách.

Hệ thống quan hệ kiểu Google Zanzibar không cần thiết: quan hệ ở đây chỉ sâu hai tầng, truy vấn SQL có chỉ mục là đủ.

**Mặc định từ chối ở tầng framework**: guard toàn cục chặn mọi endpoint chưa khai báo `@Access(...)`, và API không khởi động nếu có endpoint quên khai báo.

**Hành động nhạy cảm** (đổi chính sách truy cập hàng loạt, xuất dữ liệu cá nhân, cấp quyền quản trị) cần xác thực lại, và người thứ hai duyệt.

## 5.3. Bảo vệ nội dung số

Nói thẳng về giới hạn: **không công nghệ web nào ngăn được chụp màn hình**. Mục tiêu là làm việc sao chép hàng loạt trở nên tốn công và truy được nguồn.

| Lớp | Áp dụng cho | Cách làm |
|---|---|---|
| Vé đọc ngắn hạn | Mọi tài liệu | 5 phút, gắn người, tài liệu, trường và trình duyệt; không lộ địa chỉ SeaweedFS |
| Giới hạn nhịp đọc | Mọi tài liệu cần đăng nhập | Theo trang/giờ, mặc định 1000, cần chỉnh theo hành vi thật; vượt ngưỡng thì chậm lại rồi mới chặn |
| Watermark nhìn thấy | Mọi tài liệu cần đăng nhập | Mã bạn đọc rút gọn, thời gian; không in họ tên, email |
| Phát ảnh trang mã hoá | Mọi tài liệu không cho tải (`no_download`) | Không gửi PDF gốc. Ảnh từng trang mã hoá AES-256-GCM, khoá riêng từng tệp bọc bằng khoá chủ có phiên bản; giải mã và đóng dấu pixel theo người đọc ở máy chủ. Chữ từng trang cho trình đọc màn hình qua lớp riêng. Chi tiết: [đặc tả](dac-ta/bao-ve-noi-dung.md) |
| DRM Readium LCP | `controlled_loan` cần đọc ngoại tuyến | Mã hoá tệp, giấy phép có hạn, gia hạn và trả sớm. Chuẩn mở do EDRLab quản lý, cần ký điều khoản để nhận chứng thư, khoá [1] |

**Đã làm:** vé đọc, giới hạn nhịp, watermark và phát ảnh trang mã hoá, cho PDF. Vé là chuỗi ngẫu nhiên, CSDL chỉ giữ băm; lần dùng đầu gắn vé với một cookie `HttpOnly` trên tên miền phát tệp, nên vé chép sang máy khác là vô dụng.
Tài liệu không cho tải (`read_online`, `controlled_loan`, `authenticated` không tải) **không còn PDF nào trên đường truyền**: Media Gateway từ chối `/v1/content` và `/v1/download` (`403 protected`), chỉ phát `/v1/page/<n>` là ảnh WebP đã giải mã và đóng dấu mã bạn đọc, giờ, mã phiên vào điểm ảnh. Khoá bọc (KEK) chỉ nằm ở worker và gateway, API chỉ giữ khoá dữ liệu đã bọc; xoay KEK không phải mã hoá lại ảnh, thu hồi khoá thì ngừng phát ngay.
Quyền được hỏi lại trước **mỗi trang**: gỡ tài liệu, hết giấy phép, khoá tài khoản hay hết hạn mượn có hiệu lực ngay với trang chưa tải; trang đã nằm trong trình duyệt bị xoá ở lần gia hạn vé kế tiếp, chậm nhất khoảng 5 phút. Ngưỡng bùng nổ (mặc định 150 trang một tài liệu trong 20 phút) chặn việc kéo cả cuốn bằng script. `controlled_loan` giữ chỗ 15 phút, kéo dài khi đang đọc và nhả ngay khi đóng trình đọc.
Khoá bọc là tệp `content-kek-<phiên bản>.key` (32 byte ngẫu nhiên, `head -c 32 /dev/urandom`) trong `SECRETS_DIR` của worker và gateway; **không đặt trong thư mục API đọc được**. Thiếu khoá thì worker không dựng trang và trình đọc báo "đang chuẩn bị".

**Chưa chống được:**

- Chụp màn hình, ghi hình, chụp bằng điện thoại. Người kiên nhẫn lật từng trang rồi chụp vẫn có bản sao, nhưng bản sao mang dấu bạn đọc và thời điểm, và việc kéo hàng loạt bị ngưỡng bùng nổ cùng lịch sử phiên làm chậm và để lại dấu vết.
- OCR từ ảnh đã kéo: làm được nếu kéo đủ trang trong giới hạn nhịp.
- Tìm kiếm không tô sáng chữ trên ảnh (chưa có toạ độ từ); chữ cho trợ năng tính vào cùng hạn mức.
- Tệp tải về (tài liệu cho phép tải) chưa được đóng dấu.
- Tài liệu mở, khách đọc không đăng nhập: không giới hạn nhịp ở ứng dụng, để tầng biên lo.

LCP dùng cho ứng dụng đọc cài trên máy. Trên web, giải mã ở phía máy chủ rồi phát qua Media Gateway. Chỉ đầu tư LCP khi hợp đồng ebook thật sự yêu cầu.

**Số hoá sách in rồi cho mượn số.** Không mặc định là hợp pháp chỉ vì trường sở hữu bản in. Tại Mỹ, vụ *Hachette v. Internet Archive* (toà phúc thẩm khu vực 2, 09/2024) bác lập luận fair use cho mô hình
này [2]. Phán quyết đó không ràng buộc Việt Nam, nhưng cho thấy rủi ro. UniLib buộc mỗi tài liệu có `licence.basis`; nhóm `statutory_exception` cần pháp chế duyệt từng loại theo Luật Sở hữu trí tuệ đang có hiệu lực.

## 5.4. Xử lý tệp nộp

1. Trình duyệt gửi tệp qua API, từng phần 8 MB, vào bucket cách ly `unilib-quarantine`. API duyệt cỡ tệp trước khi nhận, từ chối phần thừa hay thiếu, kiểm chữ ký nhị phân thay vì đuôi tệp. Trình duyệt không bao giờ nhận địa chỉ, khoá hay URL ký sẵn của SeaweedFS.
2. Container dùng một lần: không mạng, không quyền root, hệ tệp chỉ đọc, giới hạn CPU, RAM, thời gian.
3. Quét virus; loại JavaScript, tệp đính kèm, hành động tự chạy trong PDF; dựng lại thành bản đọc.
4. Bản đọc sang `unilib-serving`. Bản gốc sang `unilib-originals` (khoá chống xoá), chỉ thủ thư tải được, kèm cảnh báo.
5. Nội dung phát từ **tên miền riêng**, `Content-Disposition` và CSP chặt, để tệp độc không chạy trong ngữ cảnh của cổng thư viện.

**Hiện có** màn hình tải PDF cho thủ thư và lệnh cho kỹ thuật viên, cùng một đường xử lý. API chỉ có khoá ghi vào khu cách ly; worker mới đọc được khu cách ly và ghi vào kho. Worker kiểm chữ ký tệp, quét ClamAV, tính SHA-256, đọc thử PDF trong tiến trình con bị cắt quyền và giới hạn bộ nhớ, thời gian. PDF có JavaScript, tệp đính kèm hay hành động tự chạy bị **từ chối**, chưa tự làm sạch và dựng lại.
Mỗi lần đọc lại tệp từ khu cách ly đều băm lại và so với bản đã quét. Chỉ khi cất xong mới ghi CSDL, trong một giao dịch, nên tệp chưa sạch không có đường nào tới bạn đọc. Worker giữ việc theo hạn 60 giây: chết giữa chừng thì worker khác làm lại, không sinh hai phiên bản.
Lượt gửi dở quá 1 giờ tự huỷ và được dọn; tệp nhiễm giữ ở khu cách ly 7 ngày để xem lại.
**Có thêm bộ xử lý cách ly** ([tài liệu 16](16-ocr-toan-van.md)): mỗi tệp đi qua hai container dùng một lần, không mạng, không root, hệ tệp chỉ đọc. Bước một gỡ JavaScript, đính kèm, hành động tự chạy rồi dựng lại tệp bằng qpdf; bước hai OCR tiếng Việt các trang chỉ có ảnh. Bản đọc là tệp đã xử lý, bản gốc giữ nguyên. Chưa cài bộ xử lý thì như trước: tệp có các phần đó bị từ chối, bản quét vào kho không có lớp chữ.

## 5.5. Hạ tầng và phát triển an toàn

- TLS 1.3 bên ngoài; mã hoá cả kết nối nội bộ tới CSDL và SeaweedFS. Mã hoá ổ đĩa và bản sao lưu.
- Ba vùng mạng: công khai, ứng dụng, dữ liệu. CSDL và SeaweedFS không có đường ra Internet; các cổng nội bộ của SeaweedFS cần khoá riêng ([mục 7.4](07-luu-tru-seaweedfs.md#74-bảo-mật)). Quản trị qua VPN hoặc zero-trust, MFA.
- Mỗi module có tài khoản CSDL riêng, chỉ ghi được schema của mình và luôn qua RLS; migration dùng tài khoản khác. **Hiện có** hai nhóm quyền: `unilib_app` cho API và `unilib_worker` cho worker, lệnh vận hành; chưa tách theo module.
- Bí mật trong Vault hoặc tương đương, xoay tự động; không nằm trong mã nguồn hay ảnh container.
- CI: kiểm kiểu, test, SAST, quét phụ thuộc, quét bí mật, quét ảnh, SBOM. Lỗ hổng nghiêm trọng chặn phát hành.
- CSP dùng nonce, HSTS, `frame-ancestors` chỉ cho phép miền LMS đã đăng ký.
- Thuê kiểm thử xâm nhập trước khi mở cho toàn trường và hằng năm; có kênh nhận báo lỗ hổng.

## 5.6. Ứng phó sự cố

| Mức | Ví dụ | Phản hồi |
|---|---|---|
| 1 | Lộ dữ liệu cá nhân, mã độc tống tiền | 15 phút; lập đội ứng cứu; tính giờ báo cáo cơ quan chức năng |
| 2 | Tải hàng loạt tài liệu có bản quyền | 1 giờ; hệ thống tự khoá phiên trước, người xử lý sau |
| 3 | Lỗi quyền một tài liệu | Trong ngày; chuyển `closed` ngay bằng một nút |

Kịch bản được diễn tập mỗi học kỳ, gồm cả bài "khôi phục toàn bộ từ bản sao lưu".

## 5.7. Khung pháp lý Việt Nam

Bảng này để đội dự án biết cần hỏi pháp chế điều gì, **không phải tư vấn pháp lý**. Tôi tra qua công cụ tìm kiếm và chưa đọc toàn văn; phải đối chiếu văn bản gốc.

| Văn bản | Hiệu lực | Ảnh hưởng tới thiết kế |
|---|---|---|
| Luật Bảo vệ dữ liệu cá nhân 91/2025/QH15, Nghị định 356/2025/NĐ-CP [3] | 01/01/2026 | Hồ sơ đánh giá tác động; quyền xem, sửa, xoá, rút đồng ý; báo vi phạm trong 72 giờ; chuyển dữ liệu ra nước ngoài |
| Nghị định 330/2026/NĐ-CP | Ban hành 08/2026 | Mức xử phạt về dữ liệu cá nhân |
| Luật An ninh mạng 116/2025/QH15 [4] | 01/07/2026 | Thay Luật An toàn thông tin mạng 2015 và Luật An ninh mạng 2018 |
| Nghị định 331/2026/NĐ-CP [5] | Ban hành 08/2026 | Bảo vệ hệ thống thông tin. Cần xác định cấp độ, và quan hệ với Nghị định 85/2016 |
| Luật Sở hữu trí tuệ, sửa đổi bởi Luật 131/2025/QH15; Nghị định 134/2026/NĐ-CP [6] | 01/04/2026; 09/04/2026 | Ngoại lệ cho thư viện (Điều 25) và người khuyết tật (Điều 25a) |
| Luật Trí tuệ nhân tạo 134/2025/QH15 [7] | 01/03/2026 | Minh bạch, ghi nhãn nội dung AI; có thể có thời hạn chuyển tiếp riêng cho giáo dục |
| Thông tư 14/2023/TT-BGDĐT, 01/2024/TT-BGDĐT | 01/09/2023; 22/03/2024 | Tiêu chuẩn thư viện, báo cáo kiểm định |

**Hệ quả đã đưa vào thiết kế:**

- Dữ liệu cá nhân lưu tại Việt Nam. Gọi dịch vụ AI nước ngoài thì loại thông tin nhận dạng trước khi gửi, và lập hồ sơ chuyển dữ liệu nếu pháp chế yêu cầu.
- Trang "Dữ liệu của tôi": xem, xuất, xoá, rút đồng ý. Mỗi yêu cầu có hạn xử lý và nhật ký.
- Đăng nhập không đồng nghĩa đồng ý mọi thứ: cá nhân hoá, giữ lịch sử, thông báo là ba lựa chọn riêng.

## Nguồn

1. [Readium LCP specifications](https://readium.org/lcp-specs), [EDRLab](https://www.edrlab.org/)
2. [Tóm tắt của U.S. Copyright Office](https://www.copyright.gov/fair-use/summaries/Hachette%20Book%20Grp.%20Inc%20v.%20Internet%20Archive,%20115%20F.%204th%20163%20(2d%20Cir.%202024).pdf), [Ropes & Gray](https://ropesgray.com/en/insights/alerts/2024/11/controlled-digital-lending-after-hachette-book-group-inc-v-internet-archive)
3. [Nghị định 356/2025/NĐ-CP](https://thuvienphapluat.vn/van-ban/Quyen-dan-su/Nghi-dinh-356-2025-ND-CP-huong-dan-Luat-Bao-ve-du-lieu-ca-nhan-687428.aspx), [VnEconomy về điểm mới của luật](https://vneconomy.vn/nhung-diem-moi-trong-luat-bao-ve-du-lieu-ca-nhan-tu-112026.htm), [EY về Nghị định 330](https://www.ey.com/content/dam/ey-unified-site/ey-com/vi-vn/technical/tax/documents/ey-vn-decree-330-providing-sanctions-for-personal-data-protection.pdf)
4. [Luật An ninh mạng 2025](https://thuvienphapluat.vn/van-ban/cong-nghe-thong-tin/Luat-An-ninh-mang-2025-so-116-2025-QH15-666020.aspx)
5. [Bộ Xây dựng: Biện pháp bảo vệ an ninh mạng đối với hệ thống thông tin](https://moc.gov.vn/vn/tin-tuc/1305/96479/bien-phap-bao-ve-an-ninh-mang-doi-voi-he-thong-thong-tin.aspx)
6. [Luật 131/2025/QH15](https://thuvienphapluat.vn/van-ban/so-huu-tri-tue/luat-so-huu-tri-tue-sua-doi-2025-so-131-2025-qh15-675267.aspx), [Nghị định 134/2026/NĐ-CP](https://thuvienphapluat.vn/van-ban/So-huu-tri-tue/Decree-134-2026-ND-CP-amendment-to-Decree-17-2023-ND-CP-elaborating-Law-on-Intellectual-Property-704845.aspx?tab=1)
7. [Luật Trí tuệ nhân tạo 2025](https://thuvienphapluat.vn/van-ban/Cong-nghe-thong-tin/Luat-Tri-tue-nhan-tao-2025-so-134-2025-QH15-679013.aspx?tab=2)
8. [Thông tư 14/2023/TT-BGDĐT](https://hoatieu.vn/phap-luat/thong-tu-14-2023-tt-bgddt-221961), [Thông tư 01/2024/TT-BGDĐT](https://thuvienphapluat.vn/van-ban/giao-duc/thong-tu-01-2024-tt-bgddt-chuan-co-so-giao-duc-dai-hoc-598459.aspx)
