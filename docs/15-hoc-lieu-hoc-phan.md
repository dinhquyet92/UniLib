# 15. Học liệu theo học phần: đặc tả

Đặc tả chi tiết cho [mục 2.5](02-chuc-nang.md#25-học-liệu-theo-học-phần). Tài liệu này nói phần nào làm ở bản đầu, phần nào để sau, và chỗ nào là **giả định** chờ nhà trường xác nhận.

## 15.1. Mục tiêu và phạm vi

Đề cương mỗi học phần liệt kê giáo trình và tài liệu tham khảo. Thư viện cần biết, cho từng học phần: tài liệu nào **đã có** trong kho, tài liệu nào **chưa có** để bổ sung, và chỗ nào **không đủ bản** so với số người học. Sinh viên cần thấy học liệu của các học phần mình đang học, xếp theo tuần, mở được ngay.

| Việc | Bản đầu | Ghi chú |
|---|---|---|
| Nhận học phần, lớp học phần, danh sách lớp từ Quản lý đào tạo | **Có**, bằng tệp CSV | Sau này thay bằng API ([15.4](#154-nguồn-dữ-liệu-csv-trước-api-sau)) |
| Nhận đề cương (danh mục tài liệu của học phần) | **Có**, bằng tệp CSV | |
| Đối chiếu với kho, báo đã có, gợi ý, chưa có | **Có** | [15.5](#155-đối-chiếu-với-kho) |
| Thủ thư xác nhận gợi ý, chọn biểu ghi khác, đánh dấu chưa có | **Có** | |
| Cảnh báo thiếu bản so với số người học | **Có** | [15.6](#156-cảnh-báo-thiếu-bản) |
| Tải danh sách tài liệu chưa có (để bổ sung) | **Có**, CSV | |
| "Học liệu của tôi" cho sinh viên, giảng viên | **Có**, chỉ xem | Cổng bạn đọc |
| Giảng viên tự sắp theo tuần, thêm từ ô tìm kiếm | Chưa | Cần màn hình sửa trên cổng bạn đọc |
| Mức sử dụng dạng tổng hợp cho giảng viên | Chưa | Ẩn khi nhóm dưới 5 người |
| Webhook `readinglist.updated` cho LMS | Chưa | [Mục 4.6](04-tich-hop.md#46-sự-kiện-và-webhook) |
| Báo cáo độ phủ theo chương trình đào tạo | Chưa | Cần `GET /programmes/{id}/courses` |

## 15.2. Vai trò và quyền

| Ai | Làm được | Kiểm ở đâu |
|---|---|---|
| Thủ thư học liệu, vai trò `course_reserves` | Nhập tệp, xem mọi học phần, xác nhận đối chiếu, tải danh sách chưa có | `@Access({ roles: ['course_reserves'] })`, chỉ ở ứng dụng quản trị (có bước hai) |
| Sinh viên, giảng viên, trợ giảng có tên trong lớp học phần đang mở | Xem học liệu của các lớp mình đang ở | `@Access('member')`, lọc theo `course.enrolment` của chính người gọi |
| Người khác, kể cả `cataloger` và quản trị trường | Không thấy gì của phần này | Vai trò quản trị không kèm quyền nghiệp vụ ([mục 9.5](09-nhieu-truong.md#95-ai-quản-lý)) |

Vai trò `course_reserves` là **giả định**: trường có thể muốn gộp với `cataloger`. Vai trò là dữ liệu, nên cấp cả hai cho một người là đủ, không phải sửa mã.

Sinh viên chỉ thấy tài liệu đã công bố. Thủ thư thấy cả biểu ghi còn là bản nháp, có nhãn "chưa công bố".

## 15.3. Quy trình

```mermaid
flowchart TD
  qldt[Quản lý đào tạo xuất CSV] --> a[1. Nhập học phần và lớp học phần]
  a --> b[2. Nhập danh sách lớp]
  de[Đề cương các học phần] --> c[3. Nhập danh mục tài liệu]
  a --> c
  c --> d{Đối chiếu với kho}
  d -->|trùng ISBN| ok[Đã có]
  d -->|nhan đề gần giống| g[Gợi ý, chờ thủ thư]
  d -->|không thấy| m[Chưa có]
  g -->|xác nhận| ok
  g -->|không phải| m
  m -->|biên mục sách mới rồi đối chiếu lại| d
  m --> x[Tải danh sách chưa có để bổ sung]
  ok --> w{Đủ bản so với sĩ số?}
  w -->|không| canh[Cảnh báo thiếu bản]
  ok --> sv[Sinh viên thấy trong Học liệu của tôi]
```

Mỗi lần nhập đi qua hai bước như nhập MARC: **xem trước** (không ghi gì, báo lỗi từng dòng) rồi **nhập** đúng tệp đã xem. Nhập lại cùng tệp không sinh dòng trùng.

## 15.4. Nguồn dữ liệu: CSV trước, API sau

Quản lý đào tạo là nguồn chuẩn của học phần, lớp và danh sách lớp ([mục 4.4](04-tich-hop.md#44-quản-lý-đào-tạo)). Chưa có API, nên bản đầu nhận tệp CSV do phòng đào tạo xuất ra. Mã được chia hai lớp:

- **Đọc nguồn** (`TrainingFeed`): biến tệp CSV, hoặc sau này câu trả lời của API, thành danh sách bản ghi đã chuẩn hoá. Lỗi gắn với số dòng.
- **Áp dụng** (`CourseSync`): ghi các bản ghi chuẩn hoá vào `course.*`. Không biết dữ liệu đến từ đâu.

Khi có API, chỉ cần viết thêm một bộ đọc nguồn gọi `GET /sections?term=` và `GET /enrolments?term=`; phần áp dụng, đối chiếu và màn hình giữ nguyên.

### Quy ước chung của tệp

- UTF-8, có hay không có BOM. Dấu phân cách là dấu phẩy hoặc chấm phẩy (Excel tiếng Việt hay xuất chấm phẩy), tự nhận ra từ dòng tiêu đề. Ô có dấu phân cách hoặc xuống dòng thì đặt trong ngoặc kép.
- Dòng đầu là tiêu đề cột, không phân biệt hoa thường, có dấu hay không dấu đều được (`ma_hoc_phan`, `Mã học phần`). Cột thừa bị bỏ qua và được báo.
- Tối đa 5 MB và 20.000 dòng mỗi tệp. Ngày viết `YYYY-MM-DD` hoặc `DD/MM/YYYY`.
- Tệp có bảng mã TCVN3 hay VNI thì bị từ chối kèm lời dặn lưu lại dạng "CSV UTF-8".

### Tệp 1: học phần và lớp học phần

| Cột | Bắt buộc | Ý nghĩa |
|---|---|---|
| `ma_hoc_phan` | Có | Mã học phần, ví dụ `MAT101` |
| `ten_hoc_phan` | Có | Tên tiếng Việt |
| `ten_tieng_anh` | | |
| `khoa` | | Mã khoa hoặc viện phụ trách |
| `ma_lop_hoc_phan` | Có | Khoá của lớp trong Quản lý đào tạo, không đổi giữa các lần xuất |
| `hoc_ky` | Có | Ví dụ `2026-2027.1` |
| `tu_ngay`, `den_ngay` | Có | Thời gian học |
| `si_so` | | Sĩ số dự kiến. Dùng khi chưa nhập danh sách lớp |

Một học phần có nhiều lớp thì lặp lại các cột học phần. Mã học phần đã có thì cập nhật tên và khoa; mã lớp đã có thì cập nhật học kỳ, thời gian, sĩ số. Không xoá học phần hay lớp nào không có trong tệp.

### Tệp 2: danh sách lớp

| Cột | Bắt buộc | Ý nghĩa |
|---|---|---|
| `ma_lop_hoc_phan` | Có | Phải đã có từ tệp 1 |
| `ma_so` | Có | Mã sinh viên hoặc cán bộ, khớp `iam.person.external_id` |
| `ho_ten` | Có | Dùng khi hồ sơ chưa có |
| `email` | | Dùng khi hồ sơ chưa có |
| `vai_tro` | | `sinh_vien` (mặc định), `giang_vien`, `tro_giang` |

- Với **mỗi lớp có trong tệp**, danh sách trong tệp là danh sách đầy đủ: người có trong hệ thống mà không có trong tệp bị bỏ khỏi lớp. Lớp không có trong tệp giữ nguyên. Bước xem trước nói rõ bao nhiêu người được thêm và bao nhiêu bị bỏ, theo từng lớp.
- **Cầu dao:** một lần nhập định bỏ hơn 20% người khỏi một lớp đã có từ 10 người trở lên thì dừng, và chỉ chạy tiếp khi thủ thư tích ô "Tôi đã kiểm tra, danh sách này đúng". Lỗi xuất tệp thiếu dòng là sự cố hay gặp nhất của loại tích hợp này.
- Người chưa có hồ sơ thì được tạo hồ sơ (`source = 'sis'`), để lần đầu đăng nhập qua WSO2 là nối được theo mã. Hồ sơ đã có thì **không** bị sửa họ tên hay email: việc đồng bộ người dùng là phần riêng ([mục 10.4](10-lien-thong-he-sinh-thai.md#104-đồng-bộ-người-dùng-và-lớp-học)). Tên trong tệp khác tên trong hệ thống thì chỉ cảnh báo.
- Hồ sơ đã ngừng hoạt động vẫn được ghi vào lớp, có cảnh báo.

### Tệp 3: danh mục tài liệu (đề cương)

| Cột | Bắt buộc | Ý nghĩa |
|---|---|---|
| `ma_hoc_phan` | Có | Phải đã có từ tệp 1 |
| `loai` | | `giao_trinh`, `bat_buoc` (mặc định), `tham_khao` |
| `tuan` | | Số tuần, 1 tới 60 |
| `nhan_de` | Có | Như ghi trong đề cương |
| `tac_gia` | | Nhiều tác giả cách nhau bằng dấu chấm phẩy |
| `nam` | | Năm xuất bản |
| `nha_xuat_ban` | | |
| `isbn` | | ISBN-10 hoặc ISBN-13, có gạch hay không đều được |
| `vi_tri` | | Chương, trang: "Chương 3, tr. 45–78" |

Mỗi dòng có một khoá đối chiếu tính từ mã học phần, nhan đề đã bỏ dấu, năm và ISBN. Nhập lại tệp đã sửa: dòng cùng khoá được cập nhật loại, tuần, vị trí; dòng mới được thêm; dòng có trong hệ thống mà không có trong tệp **được giữ** và được liệt kê ở bước xem trước, để thủ thư tự gỡ nếu cần. Lý do: một tệp đề cương thiếu dòng không được xoá mất phần thủ thư đã đối chiếu.

ISBN sai số kiểm tra thì cảnh báo và đối chiếu bằng nhan đề.

## 15.5. Đối chiếu với kho

Chạy khi nhập tệp 3, và chạy lại khi thủ thư bấm "Đối chiếu lại" (sau khi biên mục thêm sách).

| Kết quả | Khi nào | Thủ thư làm gì |
|---|---|---|
| **Đã có** | Trùng ISBN với một biểu ghi, hoặc thủ thư đã xác nhận | Không cần làm gì. Có thể đổi sang biểu ghi khác |
| **Gợi ý** | Không trùng ISBN, nhưng nhan đề giống từ 85% trở lên theo cách so của [cảnh báo trùng khi biên mục](02-chuc-nang.md#biên-mục-phần-đã-làm) | Bấm "Đúng" hoặc "Không phải". Không bao giờ tự xác nhận |
| **Chưa có** | Không thấy gì | Bổ sung; hoặc tìm và chọn biểu ghi bằng tay |

- "Tập 1" và "Tập 2" không bao giờ được coi là giống nhau.
- Đối chiếu tìm trong mọi biểu ghi của trường, kể cả bản nháp. Biểu ghi chưa công bố thì gắn nhãn, và sinh viên chưa thấy.
- Gợi ý bị từ chối được nhớ lại: lần đối chiếu sau không gợi ý lại đúng biểu ghi đó.
- Thủ thư đã xác nhận hay chọn tay thì đối chiếu lại không đè lên.
- Một biểu ghi chỉ xuất hiện một lần trong danh mục của một học phần. Hai dòng đề cương cùng trỏ tới một cuốn thì dòng sau báo "đã có ở dòng …".
- Biểu ghi đã gắn vào học phần thì không xoá được bằng "Hoàn tác" lần nhập MARC (lỗi đã có sẵn ở phần biên mục).

## 15.6. Cảnh báo thiếu bản

Cho mỗi tài liệu **đã có**, loại giáo trình hoặc bắt buộc:

- **Số người học** = số sinh viên trong các lớp đang mở của học phần. Lớp chưa nhập danh sách thì dùng sĩ số dự kiến.
- **Cần** = làm tròn lên (số người học × ngưỡng ÷ 1.000), tối thiểu 1. Ngưỡng mặc định **50 bản trên 1.000 người học** cho giáo trình và **20** cho tài liệu bắt buộc. Đây là **giả định**: con số 50 lấy từ một nguồn thứ cấp về Thông tư 14/2023 ([mục 2.5](02-chuc-nang.md#25-học-liệu-theo-học-phần)), phải đối chiếu văn bản gốc. Ngưỡng nằm trong một hằng số của module để sau chuyển thành cấu hình theo trường.
- **Có** = số bản in đang lưu hành (không tính bản mất, đang sửa, thanh lý) + số lượt đọc đồng thời của bản số đọc được hôm nay. Bản số đọc online không giới hạn số người thì coi là đủ. Bản số chỉ đọc tại thư viện, hoặc giới hạn cho học phần khác, không tính. Giới hạn theo nhóm người dùng chưa được xét: con số là mức trần.
- Cảnh báo khi Có < Cần. Màn hình ghi rõ cả ba con số để thủ thư tự đánh giá.

## 15.7. API

Mọi đường dẫn dưới `/v1/course-reserves` cần vai trò `course_reserves`. Lỗi theo quy ước chung: 422 kèm `fields` khi sai dữ liệu, 409 khi xung đột.

| Phương thức, đường dẫn | Việc |
|---|---|
| `POST imports/preview?kind=sections\|enrolments\|readings` | Thân là tệp (`application/octet-stream`). Trả `digest`, tổng hợp và từng dòng: trạng thái, lỗi, cảnh báo. Không ghi gì |
| `POST imports?kind=&digest=&name=&confirm=1` | Gửi lại đúng tệp đã xem. `confirm=1` khi cầu dao danh sách lớp bật. Trả số dòng thêm, sửa, bỏ qua |
| `GET imports` | 10 lần nhập gần nhất |
| `GET courses?q=&status=missing\|suggested\|short` | Học phần có lớp đang mở hoặc sắp mở, kèm số tài liệu theo từng kết quả và số cảnh báo thiếu bản |
| `GET courses/:id` | Học phần, các lớp, sĩ số, danh mục theo tuần, kết quả đối chiếu, số bản |
| `PUT items/:id/match` | `{ "instanceId": "…" }` để xác nhận hoặc chọn biểu ghi; `{ "instanceId": null, "reject": "…" }` để báo gợi ý không đúng |
| `POST courses/:id/rematch` | Đối chiếu lại các dòng chưa có và gợi ý |
| `GET records?q=` | Tìm biểu ghi (cả bản nháp) để chọn tay: nhan đề không dấu, tác giả, ISBN; 10 kết quả |
| `GET missing.csv?course=` | Danh sách chưa có, một học phần hoặc tất cả, UTF-8 có BOM để Excel mở đúng |

Cho bạn đọc:

| Phương thức, đường dẫn | Ai | Việc |
|---|---|---|
| `GET /v1/me/courses` | `member` | Các lớp đang mở của người gọi, mỗi lớp kèm danh mục đã công bố theo tuần, có hay không bản đọc online |

Mọi thay đổi của thủ thư ghi `platform.audit_log` trong cùng giao dịch.

## 15.8. Dữ liệu

Các bảng `course.course`, `course.section`, `course.enrolment`, `course.reading_item` đã có từ đầu. Bản này thêm:

| Thay đổi | Lý do |
|---|---|
| `course.course.title_en`, `synced_at` | Tên tiếng Anh; lần cuối nhận từ nguồn |
| `course.section.planned_size`, `synced_at` | Sĩ số dự kiến khi chưa có danh sách lớp |
| Bảng `course.feed_import` | Mỗi lần nhập một dòng: loại, tệp, người nhập, tổng hợp. Lần đồng bộ bằng API sau này cũng ghi vào đây |
| `course.reading_item.instance_id` cho phép rỗng | Tài liệu chưa có trong kho vẫn phải nằm trong danh mục |
| `reading_item.citation` (JSONB), `citation_key` | Nguyên văn đề cương; khoá để nhập lại không trùng |
| `reading_item.suggested_id`, `rejected_ids`, `matched_by` | Gợi ý chờ thủ thư; gợi ý đã bị từ chối; ai gắn biểu ghi (`isbn`, `librarian`) |
| Chỉ mục duy nhất một phần trên `(course_id, section_id, instance_id)` | Một biểu ghi một lần trong một danh mục |

Ràng buộc trong CSDL, đều có kiểm tra trong `docs/database/verify/50-course.sql`: dòng không có biểu ghi thì phải có nguyên văn đề cương; đã gắn biểu ghi thì không còn gợi ý; `citation_key` duy nhất trong một học phần.

## 15.9. Màn hình

Theo phong cách A ([mục 9.4](09-nhieu-truong.md#94-nhận-diện-thương-hiệu)), dùng lại các thành phần sẵn có của ứng dụng thủ thư và cổng bạn đọc.

**Ứng dụng thủ thư, mục "Học liệu":**

1. **Danh sách học phần** (`/hoc-lieu`). Ô tìm theo mã hoặc tên; bộ lọc "Còn gợi ý chờ xem", "Còn tài liệu chưa có", "Thiếu bản". Mỗi dòng: mã, tên, khoa, số lớp, số người học, và ba con số đã có / gợi ý / chưa có; nhãn đỏ nếu có tài liệu thiếu bản. Cuối trang: tải danh sách chưa có của mọi học phần.
2. **Một học phần** (`/hoc-lieu/[id]`). Đầu trang: các lớp, học kỳ, số người học. Danh mục xếp theo tuần, mỗi dòng ghi nguyên văn đề cương, loại, vị trí, và kết quả:
   - Đã có: biểu ghi được gắn, số bản in, bản số, "Đủ" hoặc "Thiếu: cần 5, có 2"; nút "Đổi biểu ghi".
   - Gợi ý: biểu ghi gợi ý cạnh nguyên văn để so; nút "Đúng" và "Không phải".
   - Chưa có: nút "Tìm biểu ghi" mở ô tìm ngay tại dòng.
   Nút "Đối chiếu lại" và "Tải danh sách chưa có".
3. **Nhập tệp** (`/hoc-lieu/nhap`). Ba thẻ cho ba loại tệp, mỗi thẻ có bảng cột và tệp mẫu để tải. Xem trước: tổng hợp rồi từng dòng có lỗi hoặc cảnh báo; với danh sách lớp thì thêm bảng theo lớp (thêm, bỏ). Cầu dao hiện thành một ô phải tích. Dưới cùng là các lần nhập gần đây.

**Cổng bạn đọc:** trang **Học liệu của tôi** (`/hoc-lieu`, có liên kết ở trang tài khoản). Mỗi lớp đang học là một khối; trong khối xếp theo tuần, rồi theo loại. Mỗi tài liệu: nhan đề dẫn tới trang tài liệu, tác giả, năm, vị trí cần đọc, nhãn "Đọc online" nếu có. Tài liệu thư viện chưa có thì ghi "Thư viện đang bổ sung", không có liên kết. Chưa học lớp nào thì nói rõ và gợi ý hỏi phòng đào tạo.

Ảnh chụp các màn hình thật, lấy từ lần chạy `scripts/thu-chay.sh`, nằm ở trang "Học liệu theo học phần: màn hình" ngoài kho mã ([mục 12.5](12-tien-do.md#125-ở-ngoài-kho-mã)). Chạy lại với `SHOTS_DIR` để có ảnh mới.

Tài liệu đã gắn nhưng biểu ghi chưa công bố thì sinh viên thấy như tài liệu chưa có: nguyên văn đề cương, nhãn "Thư viện đang bổ sung", không có liên kết.

## 15.10. Trường hợp lỗi

| Tình huống | Hệ thống làm gì |
|---|---|
| Tệp không phải UTF-8, rỗng, thiếu cột bắt buộc, quá lớn | Từ chối cả tệp, nói rõ vì sao và cột nào thiếu |
| Dòng thiếu ô bắt buộc, ngày sai, tuần ngoài 1–60, vai trò lạ | Dòng đó lỗi; các dòng khác vẫn nhập được |
| Mã học phần hay mã lớp chưa có | Dòng lỗi "chưa có học phần … , hãy nhập tệp học phần trước" |
| Cùng mã lớp xuất hiện hai lần với thông tin khác nhau | Dòng sau lỗi |
| Tệp đổi giữa xem trước và nhập | 422, yêu cầu xem trước lại |
| Cầu dao danh sách lớp bật mà chưa tích xác nhận | 409, không ghi gì |
| Hai thủ thư cùng xác nhận một dòng | Người sau thắng, cả hai lần có trong nhật ký; xác nhận một biểu ghi đã có ở dòng khác của học phần thì 409 |
| Biểu ghi đã gắn bị xoá | Không xoá được khi còn gắn (khoá ngoại); thủ thư gỡ khỏi học phần trước |
| Đứt mạng giữa lúc nhập | Mỗi lần nhập một giao dịch; gửi lại thì nhận ra phần đã có |

## 15.11. Tiêu chí nghiệm thu

1. Nhập ba tệp mẫu theo thứ tự: học phần có lớp, lớp có người, danh mục có ba kết quả đúng như mong đợi (trùng ISBN thành đã có, nhan đề gần giống thành gợi ý, còn lại chưa có).
2. Nhập lại nguyên ba tệp: không thêm dòng nào, không đổi kết quả đối chiếu.
3. Xác nhận một gợi ý, từ chối một gợi ý, chọn tay một dòng chưa có; đối chiếu lại không đè lên ba việc đó và không gợi ý lại biểu ghi đã bị từ chối.
4. Học phần có 200 sinh viên và một giáo trình 3 bản in thì có cảnh báo "cần 10, có 3"; thêm bản số không giới hạn thì hết cảnh báo.
5. Danh sách lớp bỏ quá 20% người của lớp đông thì dừng cho tới khi xác nhận.
6. Sinh viên trong lớp thấy đúng các tài liệu đã công bố của học phần, không thấy bản nháp, không thấy học phần mình không học. Người không thuộc lớp nào thấy trang trống có lời giải thích.
7. Người không có vai trò `course_reserves`, kể cả `cataloger` và quản trị trường, bị chặn ở mọi đường dẫn thủ thư. Trường B không đọc hay sửa được gì của trường A.
8. Tải danh sách chưa có mở được bằng Excel, đúng dấu tiếng Việt.

## 15.12. Giả định chờ nhà trường xác nhận

- Tên và tập cột của các tệp CSV do phòng đào tạo xuất. Bộ đọc chấp nhận tiêu đề có dấu và không dấu để dễ khớp.
- Ngưỡng bản trên 1.000 người học ([15.6](#156-cảnh-báo-thiếu-bản)).
- Vai trò `course_reserves` tách khỏi `cataloger`.
- Ngưỡng cầu dao 20% cho danh sách lớp.
- Đề cương áp dụng chung cho mọi lớp của học phần. Cột `section_id` vẫn có, cho trường hợp từng lớp dùng danh mục riêng về sau.
