# 2. Chức năng

Cột **GĐ** là giai đoạn triển khai trong [lộ trình](06-van-hanh-lo-trinh.md#65-lộ-trình).

## 2.1. Vai trò

| Vai trò | Nhu cầu chính |
|---|---|
| Khách | Tìm kiếm, đọc tài liệu mở |
| Sinh viên, học viên | Đọc học liệu theo môn, mượn sách, đặt phòng, nộp khoá luận |
| Giảng viên | Lập danh mục học liệu, đề nghị mua, duyệt luận văn, chia sẻ ghi chú |
| Cựu sinh viên | Quyền đọc hạn chế, tra cứu tại chỗ |
| Thủ thư quầy | Mượn, trả, thu phí, xử lý đặt trước |
| Biên mục viên | Tạo và làm giàu biểu ghi, kiểm soát tên tác giả, đề mục |
| Quản lý kho số | Số hoá, duyệt tài liệu nộp, chính sách truy cập |
| Bổ sung | Đơn hàng, hợp đồng, CSDL mua, ngân sách |
| Lãnh đạo thư viện, nhà trường | Báo cáo sử dụng, số liệu kiểm định |
| Quản trị trường | Nhận diện, cấu hình, tích hợp, nhật ký của trường mình |
| Quản trị nền tảng | Thêm, tạm dừng trường; tên miền, hạn mức. Không xem được dữ liệu của trường |

## 2.2. Cổng bạn đọc

| Chức năng | Mô tả | GĐ |
|---|---|---|
| Tìm kiếm hợp nhất | Có và không dấu, sửa lỗi gõ, gợi ý, lọc theo loại, năm, khoa, ngôn ngữ, "đọc được ngay" | 1 |
| Trang tài liệu | Mọi hình thức của cùng tác phẩm trên một trang: còn mấy bản in, ở kệ nào, đọc online được không | 1 |
| Trình đọc | PDF, EPUB, audio, video có phụ đề; đồng bộ vị trí đọc giữa các thiết bị; tìm trong tài liệu | 1 |
| Ghi chú và tô sáng | Riêng tư mặc định, chia sẻ theo lớp; xuất Markdown. Lưu theo W3C Web Annotation | 2 |
| Trích dẫn | APA, MLA, Chicago, IEEE; xuất BibTeX, RIS; kéo thẳng vào Zotero, EndNote | 1 |
| Học liệu của tôi | Tự hiện theo học phần đang đăng ký, xếp theo tuần | 1 |
| Trang cá nhân | Đang mượn, gia hạn, đặt trước, phí, tủ sách, lưu tìm kiếm và nhận báo tài liệu mới | 2 |
| Đặt phòng, chỗ ngồi | Xem sơ đồ, đặt, nhận chỗ bằng QR; tự huỷ sau 15 phút không đến | 2 |
| Mượn liên cơ sở | Yêu cầu sách từ cơ sở khác, nhận tại quầy gần nhất | 2 |
| Hỏi thủ thư | Trợ lý AI trả lời trước, chuyển người thật kèm ngữ cảnh | 3 |
| Đề nghị mua | Bạn đọc đề nghị, theo dõi trạng thái đến khi có sách | 3 |
| Ứng dụng di động | PWA trước. Ứng dụng gốc chỉ khi cần đọc ngoại tuyến tài liệu có DRM | 1 / 4 |

**Tiếp cận:** WCAG 2.2 mức AA là tiêu chí nghiệm thu, gồm điều hướng bằng bàn phím, trình đọc màn hình, phóng 200%, chế độ
tối. Tài liệu quét phải có lớp văn bản OCR; người khiếm thị được yêu cầu bản chuyển đổi.

## 2.3. Kho tài liệu số

| Chức năng | Mô tả | GĐ |
|---|---|---|
| Nộp khoá luận, luận văn, công trình | Quy trình duyệt nhiều cấp, cấu hình theo khoa; tự điền thông tin từ hệ thống đào tạo | 1 |
| Xử lý tệp tự động | Quét virus → chuẩn hoá PDF → OCR tiếng Việt → tách trang → ảnh bìa → chỉ mục | 1 |
| Nhập hàng loạt | Excel/CSV + ZIP; chạy thử, báo lỗi từng dòng trước khi ghi | 1 |
| Phiên bản, định danh | Không ghi đè tệp; handle cho mọi tài liệu công bố; DOI (DataCite) cho tài liệu nội sinh | 1 |
| Embargo | Hẹn ngày công bố; hiện tóm tắt trong lúc chờ | 1 |
| Kiểm tra trùng lặp | Kết nối Turnitin, DoiT hoặc dịch vụ trường đang dùng; UniLib lưu báo cáo, người duyệt quyết định | 2 |
| Bảo quản lâu dài | Kiểm toàn vẹn SHA-256 định kỳ, đóng gói BagIt, theo mô hình OAIS | 2 |
| Hồ sơ nghiên cứu | Trang tác giả nối ORCID, danh mục công bố của khoa | 3 |
| Tạp chí của trường | Kết nối OJS qua OAI-PMH, không xây lại hệ thống phản biện | 3 |
| Dữ liệu nghiên cứu | Loại tài liệu `dataset`, siêu dữ liệu DataCite | 3 |
| Bộ sưu tập ảnh, sách cổ | IIIF, phóng to cực lớn, so sánh hai bản | 3 |

**Các mức truy cập** (chi tiết bảo vệ nội dung ở [tài liệu 5](05-bao-mat.md#53-bảo-vệ-nội-dung-số)):

| Mức | Ai đọc | Tải về | Ví dụ |
|---|---|---|---|
| `open` | Mọi người | Có | Bài báo truy cập mở, giáo trình CC BY |
| `authenticated` | Thành viên, có thể giới hạn khoa hoặc học phần | Theo giấy phép | Luận văn nội bộ |
| `read_online` | Như trên | Không | Giáo trình NXB cho phép đọc online |
| `controlled_loan` | N người cùng lúc | Bản có thời hạn nếu có DRM | Ebook mua theo số bản |
| `closed` | Chỉ thủ thư phụ trách | Không | Đang tranh chấp, chưa rõ bản quyền |

## 2.4. Nghiệp vụ thư viện

| Chức năng | Mô tả | GĐ |
|---|---|---|
| Biên mục | MARC 21, giữ nguyên biểu ghi gốc; biểu mẫu đơn giản cho người mới; quét ISBN để lấy biểu ghi có sẵn từ thư viện khác qua Z39.50/SRU | 1 |
| Kiểm soát nhất quán | Gộp tác giả, đề mục trùng; xem trước ảnh hưởng, hoàn tác được | 2 |
| Mượn trả | Quét liên tục, dùng phím, dưới 2 giây mỗi cuốn | 2 |
| Chính sách mượn | Bảng luật theo cơ sở × nhóm × loại sách; có công cụ "thử": người này mượn cuốn này sẽ ra sao | 2 |
| Đặt trước | Hàng đợi công bằng theo ấn bản; tự báo người kế tiếp | 2 |
| Phí, phạt | Sổ cái chỉ thêm; thanh toán qua cổng của trường hoặc VietQR | 2 |
| Xác nhận không nợ | Tự trả lời hệ thống đào tạo khi xét tốt nghiệp, thôi học | 2 |
| RFID, tự phục vụ | Trạm tự mượn, cổng an ninh, tủ trả sách qua SIP2 | 2 |
| Kiểm kê | Quét bằng điện thoại hoặc đầu đọc RFID; báo sách sai kệ, thất lạc | 2 |
| Mất mạng | Ứng dụng thủ thư ghi nhận mượn trả vào hàng đợi cục bộ, đồng bộ khi có mạng, liệt kê xung đột để xử lý | 2 |
| Bổ sung | Đề nghị → duyệt → đơn hàng → nhận → biên mục; theo dõi ngân sách theo khoa | 3 |
| CSDL mua | Hợp đồng, ngày hết hạn, thử nghiệm, số liệu COUNTER 5.1 tự lấy, **chi phí mỗi lượt dùng** | 3 |

### Biên mục: phần đã làm

- Vai trò `cataloger` toàn trường hoặc theo cơ sở. Biểu ghi dùng chung cả trường nên biên mục viên nào cũng sửa được; bản in thì chỉ người phụ trách cơ sở đó. Gỡ tài liệu cần phụ trách mọi cơ sở đang giữ bản in.
- Nháp → công bố → gỡ → công bố lại. Đã công bố thì không quay về nháp.
- Trùng ISBN, DOI hoặc gần trùng nhan đề thì hỏi trước khi lưu. Hai người cùng sửa thì người lưu sau thấy các mục khác nhau rồi tự quyết. Mọi thay đổi có trong lịch sử của biểu ghi.
- Nhập ISO 2709 hoặc MARCXML: xem trước, báo lỗi từng biểu ghi, vào dưới dạng nháp, hoàn tác được cả lần nhập. Gửi lại cùng tệp không sinh bản trùng.
- Sửa bằng biểu mẫu chỉ thay những trường MARC liên quan lúc xuất; cột `marc` gốc không đổi. Sửa MARC trực tiếp là chế độ nâng cao và thay bản gốc.

**Chưa làm:**

- Bản in trong trường 852 không tự thành bản in khi nhập, và không được ghi vào tệp xuất.
- Tệp bảng mã MARC-8 bị từ chối, phải đổi sang UTF-8 trước. Mỗi tệp tối đa 10 MB và 1.000 biểu ghi.
- Z39.50; công bố nhiều biểu ghi một lần; xoá một bản nháp lẻ (chỉ hoàn tác được theo lần nhập). Hoàn tác giữ lại biểu ghi đã gắn tệp số.
- Công bố thì cấp handle ngay nếu trường đã có tiền tố; gỡ rồi công bố lại vẫn giữ handle cũ. Chưa phát sự kiện cho webhook. Cổng bạn đọc mới hiện tóm tắt tiếng Việt.
- Tìm gần trùng dựa vào đầu và cuối nhan đề, nên bỏ sót nhan đề gõ sai ở cả hai đầu.

### Bản đọc online: phần đã làm

- Trong trang sửa biểu ghi, thủ thư kéo thả hoặc chọn PDF (tối đa 200 MB), xem tiến độ, huỷ được. Đứt mạng thì tự gửi tiếp phần dở. Gửi xong có thể đóng trang, máy chủ quét virus và cất vào kho sau.
- Tệp bị từ chối thì nói rõ vì sao: nhiễm virus, không phải PDF, có mật khẩu, hỏng, quá lớn. JavaScript, tệp đính kèm, hành động tự chạy được gỡ khỏi bản đọc; bản quét được OCR tiếng Việt ([tài liệu 16](16-ocr-toan-van.md)). OCR không xong thì vẫn nhận nhưng có cảnh báo.
- Quyền đọc đặt bằng lời thường và có câu “Kết quả” nói rõ ai đọc được. Mặc định là chưa cho ai đọc. Căn cứ bản quyền và tên giấy phép là bắt buộc khi mở cho đọc.
- Đổi quyền và ngừng cho đọc có hiệu lực ngay với người đang đọc. Tải phiên bản mới thì người đang đọc giữ bản cũ tới khi mở lại; quyền không đổi. Mọi thay đổi có trong lịch sử của biểu ghi.
- Hai người cùng đổi quyền thì người lưu sau được báo và tải lại, không đè lên nhau. “Ngừng cho đọc” luôn thắng.
- Tài liệu số không thuộc cơ sở nào, nên chỉ `cataloger` toàn trường được tải và đổi quyền; người phụ trách một cơ sở chỉ xem.
- Hạn mức dung lượng của trường (`storage_bytes`) được kiểm lúc bắt đầu tải: hết chỗ thì thủ thư được báo đã dùng bao nhiêu trên bao nhiêu và còn chỗ cho tệp cỡ nào ([mục 18.2](18-viec-nho-con-no.md#182-hạn-mức-dung-lượng-theo-trường)).

**Chưa làm:**

- EPUB, âm thanh, video. OCR, làm sạch PDF và tìm trong toàn văn đã làm ([tài liệu 16](16-ocr-toan-van.md)); tài liệu vào kho trước đó chưa được xử lý lại.
- Giới hạn theo học phần chưa sửa được trên màn hình; quyền cũ có giới hạn này vẫn được giữ và hiện ra.
- Đóng thẻ khi đang gửi thì phải gửi lại từ đầu. Chưa tải nhiều tệp một lượt, chưa xoá được tài liệu số (chỉ ngừng cho đọc), chưa quay lại phiên bản cũ.

## 2.5. Học liệu theo học phần

Phần nối thư viện với giảng dạy, tương đương Leganto hoặc Talis Aspire. Đặc tả chi tiết và phần đã làm: [tài liệu 15](15-hoc-lieu-hoc-phan.md).

1. Đề cương học phần được đồng bộ hoặc nhập vào. Hệ thống so với kho và báo tài liệu nào đã có, chưa có.
2. Giảng viên sắp danh mục theo tuần, thêm từ ô tìm kiếm của UniLib. Trong LMS, giảng viên tìm và gắn từng tài liệu vào bài học qua [giao diện tương thích DSpace](08-tuong-thich-dspace.md).
3. Hệ thống cảnh báo thủ thư khi số bản in hoặc số lượt đọc đồng thời không đủ so với sĩ số thật.
4. Sinh viên mở từ LMS và đọc ngay; không phải đăng nhập lại vì LMS và UniLib dùng chung WSO2.
5. Giảng viên xem mức sử dụng **ở dạng tổng hợp**. Nhóm dưới 5 người thì ẩn số liệu, để không suy ra được cá nhân.

**Báo cáo kiểm định:** độ phủ giáo trình và tài liệu tham khảo theo từng chương trình đào tạo, số bản trên đầu người học, diện tích và
chỗ ngồi, đối chiếu Thông tư 14/2023/TT-BGDĐT và chuẩn cơ sở giáo dục đại học theo Thông tư 01/2024/TT-BGDĐT. Một nguồn thứ cấp nêu ngưỡng
50 bản/1.000 người học cho mỗi tên giáo trình. Các ngưỡng là **tham số cấu hình** và phải được đối chiếu với văn bản gốc trước khi dùng,
vì thông tư về thư viện đang có đề xuất cập nhật.

## 2.6. Trợ lý AI

| Chức năng | GĐ |
|---|---|
| Tìm bằng câu hỏi tự nhiên, giải thích vì sao tài liệu phù hợp | 3 |
| Hỏi đáp trên học liệu của môn, **dẫn nguồn đến từng trang** | 3 |
| Gợi ý đề mục, tóm tắt, từ khoá cho biên mục viên; người duyệt mới ghi | 3 |
| Tìm tài liệu tiếng Anh bằng câu hỏi tiếng Việt | 3 |

Nguyên tắc bắt buộc:

- **Lọc quyền trước khi truy xuất.** Đoạn văn người dùng không được đọc thì không bao giờ vào ngữ cảnh của mô hình.
- **Tôn trọng giấy phép.** Chỉ tài liệu có `allow_ai = true` mới được chỉ mục. Nhiều hợp đồng với nhà xuất bản cấm đưa nội dung vào AI; mặc định là `false`.
- **Không có nguồn thì nói không biết**, rồi gợi ý hỏi thủ thư. Mỗi trích dẫn được kiểm tra máy là trang đó có thật trong ngữ cảnh.
- **Không làm hộ bài.** Trợ lý dẫn tới tài liệu, giảng viên có thể tắt cho từng học phần.
- **Đổi được nhà cung cấp** qua một interface; có hạn mức chi phí theo người và theo ngày; ghi nhãn rõ nội dung do AI tạo.
- **Có bộ đánh giá** khoảng 150 câu hỏi, chạy lại mỗi lần đổi mô hình hoặc prompt: tỷ lệ trích dẫn đúng, tỷ lệ từ chối đúng.

## 2.7. Quản trị và phân tích

- Bảng điều khiển: lượt dùng, vòng quay sách, tài liệu không ai đọc, tìm kiếm không ra kết quả (đầu vào tốt nhất cho việc bổ sung).
- Xuất báo cáo COUNTER cho tài liệu do trường phát hành.
- **Nhận diện theo trường** (GĐ 1): tên, logo, màu, kiểu chữ, ảnh trang chủ; có bản nháp, xem thử, công bố, quay lại bản cũ ([mục 9.4](09-nhieu-truong.md#94-nhận-diện-thương-hiệu)).
- Cấu hình chính sách, mẫu thông báo, quy trình duyệt qua giao diện, có lịch sử thay đổi và hoàn tác.
- Song ngữ Việt/Anh cho cả giao diện và siêu dữ liệu; cấu trúc sẵn cho ngôn ngữ khác.
- Thông báo qua email, web push, và Zalo OA nếu trường dùng; người dùng chọn kênh và giờ yên lặng.

## 2.8. Không làm

Phạm vi rõ ràng quan trọng ngang danh sách tính năng:

- Không xây LMS, hệ thống phản biện tạp chí hay công cụ kiểm tra đạo văn: tích hợp.
- Không chấm điểm sinh viên dựa trên lịch sử đọc.
- Không trộn dữ liệu hay tìm kiếm chung giữa các trường trên cùng bản cài. Liên kết giữa các trường làm bằng chuẩn mở (OAI-PMH, SRU), do từng trường tự bật.
- Không cho trường nhập CSS, HTML hay đổi bố cục riêng: chỉ đổi nhận diện trong khuôn khổ có sẵn.
