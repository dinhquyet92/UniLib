# Kế hoạch giai đoạn 2, 3, 4 (rà soát và điều chỉnh)

Viết ngày 24/12/2026, đối chiếu với `develop` ở commit `943d0d9`. Gốc là [lộ trình mục 6.5](../06-van-hanh-lo-trinh.md#65-lộ-trình) và [chức năng mục 2.4 đến 2.7](../02-chuc-nang.md). Cách chia việc và cách tránh conflict: [chia thread](chia-thread.md) và [làm song song](lam-song-song.md).

## 1. Hiện trạng thật trên `develop`

| Kiểm tra (máy phát triển, 24/12/2026) | Kết quả |
|---|---|
| `pnpm typecheck` | Đạt |
| `verify.sql` trên PostgreSQL 18.7 | 149 kiểm tra OK, không FAIL |
| `pnpm test` phần `api` | 239 bài đạt, 45 bị bỏ qua; 3 tệp (`fulltext`, `submission`, `upload`) cần `file-processor` và SeaweedFS nên chưa chạy được ở máy kiểm |
| PR #16 (học liệu) và #17 (tối ưu CI) | Đã gộp vào `develop`; không còn PR nào mở |

Module đã có: `access`, `accounts`, `brand`, `catalog`, `circulation`, `discovery`, `engagement` (mới là phần đọc), `fulltext`, `integration`, `repository`, `settings`, `tenant-admin`, `course`. Chưa có: `notification`, `acquisition`, `analytics`, `assistant`, `space`, `inventory`. Bảng `space.*` và `engagement.annotation` đã có trong lược đồ nhưng chưa có mã.

## 2. Điều chỉnh so với lộ trình cũ

| # | Điều chỉnh | Lý do |
|---|---|---|
| 1 | **Thêm "giai đoạn 2.0": nền song song và nền sự kiện** trước mọi thứ khác | Sáu PR gần nhất conflict vì danh sách đăng ký tập trung ([làm song song, mục 1](lam-song-song.md#1-nguyên-nhân-conflict-ở-pr-11-đến-16)). Và `platform.outbox` đã được ghi nhưng **chưa có relay đọc ra**: thông báo, không nợ, webhook, phân tích đều phụ thuộc vào đó |
| 2 | **Chia giai đoạn 2 thành 2A, 2B, 2C.** 2A (lõi mượn trả) đã xong. 2B: thông báo, không nợ, thanh toán, lịch nghỉ lễ, mượn liên cơ sở, ghi đè có duyệt. 2C: SIP2, RFID, kiểm kê, mất mạng | 2C cần thiết bị thật để nghiệm thu; làm sau 2B để 2B chạy thật ở quầy trước. Phần mềm vẫn viết được bằng trình giả lập SIP2 |
| 3 | **Bắt đầu ghi nhật ký tìm kiếm ẩn danh ngay** (trong nền sự kiện), dù phân tích làm ở giai đoạn 3 | Dữ liệu "tìm không ra kết quả" là đầu vào tốt nhất cho bổ sung ([mục 2.7](../02-chuc-nang.md)) và không dựng lại được sau này |
| 4 | **Cờ tính năng theo trường** vào nền sự kiện | Trợ lý AI mặc định tắt vì giấy phép (`allow_ai`), đặt phòng tuỳ trường; cờ thay cho nhánh mở lâu |
| 5 | **Trợ lý AI tách hai thread: nền rồi ứng dụng.** Nền = cổng nhà cung cấp, hạn mức chi phí, lọc quyền trước truy xuất, chỉ mục vector theo trường, bộ đánh giá. Chỉ khi nền đạt bộ đánh giá mới làm giao diện | Rủi ro lớn nhất là rò quyền hoặc vi phạm giấy phép, không phải giao diện. Bộ đánh giá cần thủ thư gán nhãn (khoảng 150 câu hỏi và 200 truy vấn), việc chờ người nên bắt đầu bằng bộ tổng hợp |
| 6 | **Giai đoạn 4 "chia sẻ với trường khác" làm bằng giao diện công khai, không đổi lõi.** Trường B đọc kho của trường A qua giao diện DSpace/OAI-PMH đã có, theo thoả thuận hai bên. **Không** nới RLS để truy vấn chéo trường | Ranh giới giữa các trường là bảo đảm cốt lõi ([mục 9.3](../09-nhieu-truong.md)); mở lỗ trong đó để chia sẻ là sai hướng. Bây giờ chỉ viết quyết định kiến trúc (ADR) |
| 7 | **Migration**: đóng băng lược đồ gốc ngay trước lần cài đầu tiên (cổng cuối giai đoạn 1), sau đó mới có migration | AGENTS.md nói đúng là chưa cài ở đâu; làm sớm chỉ thêm gánh nặng |
| 8 | **Kiểm tra không dựa CI GitHub**: một lệnh `pnpm kiem-tra` | CI hay không khởi động được vì hạn mức; người dùng đã dặn tự kiểm kỹ |
| 9 | **Quy mô nhiều trường chưa tính lại** (ghi sẵn ở mục 6.5) | Giữ điều kiện: trường thứ hai chỉ nhận sau khi trường đầu qua giai đoạn 1 |

Không đổi: modular monolith, một CSDL có RLS, Next.js cho mọi giao diện, SeaweedFS, WSO2, giao diện DSpace cho LMS ([AGENTS.md](../../AGENTS.md)).

## 3. Phạm vi từng giai đoạn sau điều chỉnh

**Giai đoạn 1 (tồn đọng, chưa đóng).** Xem trước toàn văn khi duyệt luận văn, xử lý lại tài liệu vào kho trước khi có OCR, tải logo và ảnh trang chủ, màn hình thêm loại nhận nộp. Email luận văn đi theo thread Thông báo. Cổng đóng: một khoa dùng thật 4 tuần, đạt SLO, qua kiểm thử xâm nhập (cần nhà trường, ngoài mã).

**Giai đoạn 2.**
- *2A (đã xong)*: mượn, trả, gia hạn, đặt trước, phí, xác nhận không nợ ở mức dữ liệu ([tài liệu 14](../14-muon-tra.md)).
- *2B*: nền sự kiện + thông báo (email trước; Zalo, web push sau); API không nợ cho Quản lý đào tạo và đồng bộ qua CSV/SFTP rồi API; thanh toán VietQR và đối soát; lịch nghỉ lễ, mượn liên cơ sở, ghi đè chặn có người duyệt, lựa chọn "giữ lịch sử mượn của tôi"; đặt phòng, ghi chú và tủ sách.
- *2C*: cầu nối SIP2, RFID, kiểm kê, chế độ mất mạng ở quầy.

**Giai đoạn 3.** Bổ sung và theo dõi ngân sách; cơ sở dữ liệu mua và số liệu COUNTER 5.1; phân tích và báo cáo kiểm định; trợ lý AI (nền, rồi ứng dụng); hồ sơ nghiên cứu.

**Giai đoạn 4.** Chia sẻ liên trường qua giao diện công khai; ứng dụng di động và đọc ngoại tuyến (LCP, cột `lcp_licence_id` đã có). Chỉ viết ADR và đặc tả bây giờ, mở thread triển khai sau khi có trường dùng thật.

## 4. Thứ tự và cổng gộp

```mermaid
flowchart LR
  P[PR 16, 17<br/>đã gộp] --> N[Nền: N1 đăng ký, N2 tách lược đồ, N3 quy trình]
  N --> S[Sự kiện, cờ, nhật ký tìm kiếm, thông báo]
  N --> W1[Mượn trả nâng cao]
  N --> W2[Tồn đọng GĐ1]
  N --> W3[Vận hành, chất lượng]
  N --> W4[Phòng, ghi chú]
  S --> K[Không nợ và đồng bộ đào tạo]
  W1 --> K
  W1 --> TT[Thanh toán]
  K --> SS[Tự phục vụ, SIP2, kiểm kê]
  W1 --> OFF[Mất mạng ở quầy]
  S --> AN[Phân tích, báo cáo]
  S --> AI1[AI nền] --> AI2[AI ứng dụng]
  N --> ACQ[Bổ sung, CSDL mua]
```

1. **Làm ngay: thread Nền** (N1 đến N3). Đóng băng các tệp dùng chung trong thời gian đó (khoảng một ngày).
2. **Khi N1 và N2 đã vào `develop`**: mở đợt 1 (Sự kiện và thông báo, Mượn trả nâng cao, Tồn đọng giai đoạn 1, Vận hành và chất lượng; Đặt phòng và ghi chú nếu còn chỗ).
3. **Khi relay sự kiện (N4) đã vào `develop`**: mở các thread có consumer (Không nợ, Phân tích, AI nền). Phần không dùng sự kiện của chúng có thể bắt đầu sớm hơn.
4. **Mỗi lần gộp vào `develop`** chạy lại toàn bộ kiểm tra; `develop` vào `main` khi một đợt xong và người dùng đồng ý.

Số thread chạy cùng lúc: **tối đa 4 đến 5**. Giới hạn là thời gian người dùng duyệt và gộp tuần tự, không phải xung đột mã (đã giải bằng vùng sở hữu).

## 5. Việc chờ bên ngoài, tách khỏi việc làm được ngay

| Cần từ trường hoặc bên ngoài | Chặn gì | Làm gì trong lúc chờ |
|---|---|---|
| Quy chế mượn: số cuốn, số ngày, mức phạt, miễn giảm, số biên lai | Mượn trả chạy thật | Luật mặc định đề xuất (đã có), luật là dữ liệu cấu hình |
| API Quản lý đào tạo và quy ước ORM | Đồng bộ người học, học phần, trả lời không nợ | Cổng (port) chung có hai bản: CSV/SFTP và API; viết hợp đồng dữ liệu trước |
| Cổng thanh toán của trường | Thu phí trực tuyến | VietQR tĩnh và nhập tệp sao kê để đối soát |
| Thiết bị RFID, trạm tự mượn, đầu đọc mã vạch | Nghiệm thu 2C | Trình giả lập SIP2, bài thử với thiết bị giả |
| Nhà cung cấp mô hình AI, đồng ý của nhà xuất bản về `allow_ai` | Bật trợ lý AI thật | Cổng nhà cung cấp, bản giả cho bài thử; mặc định tắt |
| Thủ thư gán nhãn bộ đánh giá (150 câu hỏi, 200 truy vấn) | Ngưỡng nghiệm thu AI và tìm kiếm | Bộ tổng hợp ban đầu, thay dần |
| IP máy chủ LMS (gửi riêng, **không ghi vào kho**), tiền tố handle thật | Chạy thật với LMS, OAI-PMH | Đã có phần mềm; chỉ còn cấu hình |
| Hạn mức hoặc thanh toán GitHub Actions | CI tự động | `pnpm kiem-tra` chạy trên máy |

## 6. Rủi ro chính của kế hoạch

| Rủi ro | Dấu hiệu | Giảm |
|---|---|---|
| Phần nền kéo dài, đợt 1 chờ | N1 đến N3 quá hai ngày | Cắt N3 (quy trình) ra sau; chỉ N1 và N2 chặn đợt 1 |
| Cắt lược đồ làm mất ràng buộc | `pg_dump` trước và sau khác nhau | Nghiệm thu bằng so sánh `pg_dump` ([làm song song, mục 4.2](lam-song-song.md#42-n2-tách-lược-đồ-và-kiểm-tra-theo-module)) |
| Người dùng quá tải duyệt nhiều PR | Hàng PR chờ quá hai ngày | Giữ tối đa 4 đến 5 thread; mỗi PR một lát cắt nhỏ; PR có mục "Đã chạy" để duyệt nhanh |
| AI rò quyền hoặc vi phạm giấy phép | Bài thử "lọc quyền trước truy xuất" đỏ | Thread AI nền do model mạnh nhất làm; mặc định tắt; bài thử bắt buộc trước khi gộp |
| Hợp đồng giữa các thread lệch | Thread B gọi hàm thread A chưa gộp | Hợp đồng ghi ở [chia thread](chia-thread.md); thread cung cấp gộp phần `public/` **trước**, thread dùng bắt đầu sau |
| Người chủ chốt nghỉ ([mục 6.6](../06-van-hanh-lo-trinh.md#66-rủi-ro-chính)) | | Mỗi tính năng có đặc tả riêng ở `docs/dac-ta/` |
