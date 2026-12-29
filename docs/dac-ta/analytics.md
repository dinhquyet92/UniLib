# Thống kê và báo cáo kiểm định

Phần T10 ([chia thread](../ke-hoach/chia-thread.md)). Yêu cầu gốc: [mục 2.5](../02-chuc-nang.md#25-học-liệu-theo-học-phần) và [mục 2.7](../02-chuc-nang.md#27-quản-trị-và-phân-tích).

Ba việc: bảng điều khiển, báo cáo kiểm định, số liệu sử dụng tài liệu do trường phát hành theo dạng COUNTER 5.1.

## 1. Ai dùng, bật thế nào

Vai trò `analyst`, chỉ ở ứng dụng quản trị. Cờ `analytics`, mặc định tắt. Cờ chỉ ẩn màn hình và báo cáo; việc gom lượt đọc online vẫn chạy, vì phiên đọc bị xoá sau 30 ngày và không dựng lại được.

## 2. Lấy số liệu ở đâu

Module chỉ **đọc** bảng của module khác (ngoại lệ dành cho `analytics` ở [mục 1.5](../01-kien-truc.md#15-các-module-trong-lõi)), mỗi câu lệnh một schema, không `JOIN` xuyên schema. Ghi chỉ vào schema `analytics`.

| Số liệu | Nguồn | Giữ được bao lâu |
|---|---|---|
| Lượt mượn | `circulation.loan` | Lâu dài (chỉ mã người bị ẩn danh) |
| Lượt đọc online | `access.read_session`, gom vào `analytics.reading_daily` | Phiên đọc 30 ngày; bảng gom lâu dài |
| Lượt tìm, tìm không ra | `discovery.search_log`, `search_weekly`; `unmetSearches()` | Lâu dài |
| Đầu sách, bản in | `catalog.instance`, `catalog.item` | Lâu dài |
| Độ phủ học liệu | `courseCoverage()` ở `course/public/coverage.ts`, cùng cách tính với màn hình học liệu | Tại thời điểm xem |
| Chi bổ sung theo khoa | `spendByUnit()` (T8) | Lâu dài |

Không nhận sự kiện: sự kiện mượn không mang mã biểu ghi, chỉ có từ lúc cài và bị xoá sau 30 ngày, nên đọc bảng nguồn chính xác hơn.

**Gom lượt đọc** (việc nền, mỗi giờ): tính lại 28 ngày gần nhất theo giờ Việt Nam, ghi đè theo (ngày, tài liệu số), số chỉ tăng. Cùng một người mở cùng tệp trong 30 giây tính một lượt (`requests`). `unique_requests` tính một lượt cho mỗi người, mỗi tệp, mỗi giờ. Khách chưa đăng nhập không phân biệt được nên mỗi phiên là một lượt.

**Hợp đồng cho T12:** `Analytics.record({ name })` ở `modules/analytics/public/record.ts` đếm theo ngày, ví dụ `assistant.question`. Không nhận mã người hay nội dung.

## 3. Ẩn nhóm nhỏ

Số của một nhóm người từ 1 đến 4 thì không hiện.

- Lượt tìm theo nhóm bạn đọc: ẩn nhóm dưới 5; nếu chỉ một nhóm bị ẩn thì ẩn thêm nhóm nhỏ nhất kế tiếp, để không trừ ra được từ tổng.
- Tài liệu dùng nhiều: chỉ liệt kê tài liệu có từ 5 lượt mượn hoặc đọc; số còn lại dưới 5 thì ghi "dưới 5".
- Câu tìm không ra: chỉ câu từ 5 lượt.
- Không có số liệu nào theo từng người.

Báo cáo COUNTER giữ số thật vì đếm theo tài liệu, không chia theo người hay nhóm người.

## 4. Bảng điều khiển

Kỳ xem: 3, 6, 12 (mặc định), 24 hoặc 36 tháng gần nhất, tính cả tháng này.

- Tổng lượt mượn, đọc online, tìm kiếm, tìm không ra; theo từng tháng.
- Vòng quay = lượt mượn trong kỳ ÷ số bản đang lưu hành hiện nay, chung và theo loại tài liệu.
- Tài liệu dùng nhiều; câu tìm không ra; lượt tìm theo nhóm bạn đọc.
- Tài liệu không ai dùng: có bản in hoặc bản số, biểu ghi tạo trước kỳ xét, không lượt mượn và không lượt đọc trong kỳ (mặc định 12 tháng, cấu hình được). Tải CSV.
- Chi bổ sung theo khoa trong năm nay.

## 5. Báo cáo kiểm định

Xét học phần có lớp đang mở hoặc sắp mở.

| Con số | Cách tính |
|---|---|
| Có | Giáo trình, tài liệu bắt buộc, tham khảo đã gắn biểu ghi và có ít nhất một bản in hoặc bản số |
| Đủ | Bản in + lượt đọc đồng thời ≥ số cần; số cần = làm tròn lên (người học × ngưỡng ÷ 1.000). Tham khảo dùng cùng ngưỡng với bắt buộc, chỉ để xem, không tính vào kết luận của học phần |
| Học phần đạt | Có giáo trình hoặc tài liệu bắt buộc, và tỷ lệ "đủ" trong số đó ≥ tỷ lệ yêu cầu |
| Bản trên người học | Tổng bản in đang lưu hành ÷ số sinh viên có tên trong lớp đang mở |

Gộp theo đơn vị của học phần (`course.org_unit`), vì chưa có dữ liệu chương trình đào tạo.

**Ngưỡng là giả định**, chưa đối chiếu văn bản gốc Thông tư 14/2023 và 01/2024; sửa ở màn hình:

| Tham số | Mặc định |
|---|---|
| Bản giáo trình trên 1.000 người học | 50 |
| Bản tài liệu bắt buộc, tham khảo trên 1.000 người học | 20 |
| Tỷ lệ đầu tài liệu phải đủ để học phần đạt | 100% |
| Số tháng không dùng thì coi là không ai đọc | 12 |

Ngưỡng ở màn hình "Học liệu" (hằng số trong module `course`) chưa đọc cấu hình này.

## 6. COUNTER

Item Report (IR) dạng tab theo [COUNTER 5.1](https://cop5.countermetrics.org/en/5.1/04-reports/04-item-reports.html), một năm, hai chỉ số `Total_Item_Requests` và `Unique_Item_Requests`.

"Do trường phát hành": luận văn (`kind = 'thesis'`), tài liệu có bản nộp qua UniLib, hoặc bản số theo thoả thuận của tác giả (`author_grant`).

**Chưa đạt chuẩn để công bố ra ngoài**: chỉ đếm mở đọc trên trang; chưa đếm tải tệp mở, lượt xem trang biểu ghi (`*_Investigations`); chưa lọc robot theo danh sách COUNTER; chưa đăng ký COUNTER Registry.

## 7. API

Dưới `/v1/analytics`, vai trò `analyst`. Cờ tắt: `GET` tổng quan và kiểm định trả `{ enabled: false }`, đường dẫn khác trả 409 `feature_off`.

| Gọi | Việc |
|---|---|
| `GET /?months=12` | Bảng điều khiển |
| `GET /unused` | CSV tài liệu không ai dùng |
| `GET /accreditation` | Báo cáo kiểm định và tham số |
| `GET /accreditation/export` | CSV theo học phần |
| `PUT /settings` | Sửa tham số, có nhật ký |
| `GET /counter?year=2026` | Tệp TSV |

## 8. Trạng thái

**Đã làm:** mục 1 đến 7. Bài thử ở `apps/api/test/analytics.test.ts`, `docs/database/verify/80-analytics.sql`, `apps/admin/test/tinh-nang/thong-ke.mjs`.

**Làm tiếp ở nơi khác:** đếm lượt tải tệp và lượt xem trang biểu ghi, lọc robot, báo cáo IR/TR/PR/DR và SUSHI ở [bao-quan-thong-ke](bao-quan-thong-ke.md#33-ghi-lượt-dùng-không-làm-chậm-đường-đọc). Báo cáo IR của mục 6 giữ nguyên cách tính cũ.

**Chưa làm:**
- Chia độ phủ theo chương trình đào tạo, diện tích và chỗ ngồi: chưa có dữ liệu.
- Màn hình học liệu dùng chung ngưỡng đã cấu hình.

**Chưa kiểm tra được:** đối chiếu ngưỡng với văn bản gốc; kiểm tệp COUNTER bằng công cụ của COUNTER; tốc độ với kho lớn (báo cáo đọc thẳng CSDL chính, chưa có bản chỉ đọc).
