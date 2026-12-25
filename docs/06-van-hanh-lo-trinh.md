# 6. Vận hành và lộ trình

## 6.1. Triển khai

Bắt đầu bằng container trên máy ảo. Chuyển sang Kubernetes khi trường **đã có** đội vận hành nó cho hệ thống khác; UniLib không đủ lớn để tự nó là lý do dựng Kubernetes.

```mermaid
flowchart TB
  net[Internet] --> waf[CDN / WAF]
  waf --> lb1[Proxy 1]
  waf --> lb2[Proxy 2]
  subgraph app[Vùng ứng dụng]
    a1[Node A<br/>web, admin, api, worker, media]
    a2[Node B<br/>web, admin, api, worker, media]
    p1[Node xử lý tệp<br/>cách ly, không Internet]
  end
  subgraph db[Vùng dữ liệu]
    d1[(PostgreSQL chính)]
    d2[(PostgreSQL dự phòng<br/>kiêm bản đọc báo cáo)]
    o[(OpenSearch x3)]
    v[(Valkey)]
    s[(SeaweedFS x4)]
  end
  bk[(Sao lưu bất biến<br/>địa điểm khác)]
  lb1 --> a1
  lb1 --> a2
  lb2 --> a1
  lb2 --> a2
  app --> db
  d1 --> d2
  d1 --> bk
  s --> bk
```

Cấu hình khởi điểm cho quy mô giả định. Đây là ước lượng để lập dự toán; chốt sau kiểm thử tải:

| Vai trò | Số lượng | Cấu hình mỗi máy |
|---|---|---|
| Ứng dụng | 2 | 8 vCPU, 32 GB |
| Xử lý tệp | 1, thêm khi số hoá hàng loạt | 16 vCPU, 32 GB |
| PostgreSQL | 2 | 8 vCPU, 64 GB, 1 TB NVMe |
| OpenSearch | 3 | 8 vCPU, 32 GB, 1 TB NVMe |
| Valkey, giám sát | 2 | 4 vCPU, 16 GB |
| SeaweedFS | 4 | 4 vCPU, 16 GB, 3 × 4 TB HDD, SSD nhỏ cho chỉ mục ([cách tính](07-luu-tru-seaweedfs.md#72-cụm-và-dung-lượng)) |
| Bản sao tệp ở địa điểm khác | 1 | Từ 20 TB khả dụng |

Môi trường: `dev`, `staging` (dữ liệu tổng hợp, không chép dữ liệu thật), `production`. Hạ tầng khai báo bằng Terraform hoặc Ansible.

**Phát hành.** Nhánh chính luôn phát hành được. Triển khai cuốn chiếu, migration theo kiểu mở rộng rồi thu gọn (thêm cột → ghi cả hai → chuyển đọc → bỏ cột cũ) để quay lại được
bất cứ lúc nào. Tính năng mới bật dần bằng cờ: nội bộ → một khoa → toàn trường. Không phát hành trong hai tuần đầu học kỳ và mùa thi.

## 6.2. Mục tiêu dịch vụ

| Chỉ số | Mục tiêu |
|---|---|
| Cổng bạn đọc sẵn sàng | 99,9% mỗi tháng (tối đa khoảng 43 phút gián đoạn) |
| Tìm kiếm | p95 < 500 ms |
| Mượn hoặc trả tại quầy | p95 < 300 ms ở API |
| Mở trang đầu của tài liệu số | p95 < 2 s |
| Tài liệu nộp có thể tìm được | 95% trong 30 phút |
| Sự kiện tới hệ thống ngoài | p99 < 2 phút |

Khi tiêu hết ngân sách lỗi trong tháng, dừng tính năng mới để sửa độ ổn định.

**Quan sát.** OpenTelemetry cho trace, metric, log; một `traceId` xuyên từ trình duyệt tới CSDL. Cảnh báo theo triệu chứng người dùng thấy, không theo CPU. Log không chứa truy vấn tìm kiếm gắn với danh tính.

## 6.3. Sao lưu và khôi phục

| Dữ liệu | Cách làm | RPO | RTO |
|---|---|---|---|
| PostgreSQL | pgBackRest, lưu WAL liên tục, thêm bản dự phòng nóng | 5 phút | 1 giờ |
| Tệp số | SeaweedFS: khoá chống xoá 30 ngày cho bản gốc, `weed filer.backup` liên tục sang địa điểm khác | 1 giờ | 24 giờ; ưu tiên học liệu đang dùng |
| OpenSearch | Snapshot hằng ngày; dựng lại từ nguồn nếu cần | — | 4 giờ |
| Cấu hình, bí mật | Git; bản sao lưu Vault | 24 giờ | 1 giờ |

Các mốc trên áp dụng cho cả cụm. Khôi phục riêng một trường lâu hơn, chưa có con số vì chưa thử ([mục 9.6](09-nhieu-truong.md#96-thêm-khôi-phục-và-gỡ-một-trường)).

Quy tắc 3-2-1 với ít nhất một bản không sửa xoá được. **Bản sao lưu chưa từng khôi phục thử thì coi như không có**: khôi phục tự động vào môi trường riêng hằng tháng và đối chiếu số lượng bản ghi.

## 6.4. Kiểm thử

| Loại | Trọng tâm |
|---|---|
| Đơn vị | Luật mượn, tính hạn, tính phí, quyết định quyền. Đủ trường hợp biên: ngày lễ, múi giờ, nhiều vai trò |
| Tích hợp | PostgreSQL thật trong container, không giả lập; các bài tranh chấp như `docs/database/verify/` |
| Hợp đồng | Adapter đào tạo, LMS, tài chính; giao diện DSpace kiểm bằng chính bộ đọc của LMS |
| Phân quyền | Ma trận vai trò × endpoint, sinh tự động |
| Đầu cuối | Playwright cho khoảng 15 hành trình chính, không hơn |
| Tải | k6 mô phỏng tuần đầu học kỳ, gấp 3 lần đỉnh dự kiến |
| Tiếp cận | axe trong CI, và người dùng trình đọc màn hình thật mỗi giai đoạn |

## 6.5. Lộ trình

Ước lượng cho nhóm khoảng 8 người toàn thời gian: 1 trưởng nhóm/kiến trúc, 3 backend, 2 frontend Next.js, 1 DevOps/bảo mật, 1 BA/kiểm thử, cùng **một thủ thư tham gia nửa thời gian**. Vị trí cuối quyết định thành bại nhiều hơn mọi lựa chọn công nghệ.

| Giai đoạn | Thời gian | Kết quả dùng được | Điều kiện qua giai đoạn |
|---|---|---|---|
| **0. Khảo sát** | 1,5 tháng | Nhập thử 500 cuốn, thống nhất API với Quản lý đào tạo, thử nối WSO2 và LMS, dựng thử cụm SeaweedFS 4 máy, thiết kế giao diện, khung dự án + CI, ngữ cảnh nhiều trường | Đăng nhập qua WSO2, đồng bộ một lớp thật từ Quản lý đào tạo, LMS tìm và mở được một tài liệu mẫu mà không đăng nhập lại; SeaweedFS qua bài thử tắt một máy và khôi phục; hai trường thử không gọi chéo được sang nhau; chốt câu hỏi ở mục 6.7 |
| **1. Thư viện số** | 5 tháng | Tìm kiếm, biên mục, kho số, nộp luận văn, trình đọc, học liệu trong LMS, nhận diện theo trường | Một khoa dùng thật trong 4 tuần; đạt SLO; qua kiểm thử xâm nhập |
| **2. Thư viện hợp nhất** | 5 tháng | Mượn trả, đặt trước, phí, RFID, đặt phòng, xác nhận không nợ, ghi chú | Thủ thư được đào tạo; thí điểm một quầy 4 tuần, kiểm kê khớp với hệ thống |
| **3. Thông minh** | 4 tháng | Trợ lý AI, bổ sung, CSDL mua, phân tích, hồ sơ nghiên cứu | Trợ lý đạt ngưỡng trên bộ đánh giá |
| **4. Liên kết** | Liên tục | Chia sẻ với trường khác, ứng dụng di động gốc, đọc ngoại tuyến | Theo nhu cầu |

Thời gian trên được ước lượng khi chỉ có một trường và **chưa tính lại** cho nhiều trường. Ngữ cảnh trường phải có từ giai đoạn 0, vì thêm về sau là sửa mọi module. Chỉ nhận trường thứ hai sau khi trường đầu qua giai đoạn 1.

Nếu chỉ có 4 người, làm giai đoạn 0 và 1 rồi dừng lại đánh giá, thay vì kéo dài cả bốn.

## 6.6. Rủi ro chính

| Rủi ro | Dấu hiệu sớm | Cách giảm |
|---|---|---|
| Nhập dữ liệu ban đầu chậm hơn dự kiến | Tốc độ thật thấp hơn kết quả đo thử 500 cuốn | Ưu tiên giáo trình đang dùng, biên mục khi mượn, huy động sinh viên làm thêm |
| Hệ thống đào tạo không cấp API | Không có tài liệu sau 4 tuần | Bắt đầu bằng tệp CSV qua SFTP, chuyển sang API sau mà không đổi phần còn lại |
| Chưa rõ bản quyền giáo trình | Thủ thư không trả lời được "căn cứ nào" | Mặc định `closed`; bắt đầu từ luận văn và tài liệu mở |
| Đánh giá thấp nghiệp vụ mượn trả | Danh sách ngoại lệ dài ra mỗi tuần | Chốt quy chế bằng văn bản trước; luật là dữ liệu cấu hình; thủ thư nghiệm thu từng tuần |
| Người chủ chốt nghỉ | Chỉ một người hiểu một module | Mỗi module hai người; ghi lại quyết định (ADR) |
| Chi phí AI tăng | Chi phí mỗi câu hỏi tăng theo tuần | Hạn mức, cache câu hỏi chung, mô hình nhỏ cho việc đơn giản |

## 6.7. Cần nhà trường trả lời

Xếp theo mức ảnh hưởng tới thiết kế:

1. Quản lý đào tạo do trường tự phát triển hay mua? Nhóm nào cấp được API ở [mục 4.4](04-tich-hop.md#44-quản-lý-đào-tạo)? Đang dùng NestJS và ORM phiên bản nào?
2. Ai quản trị WSO2, và có môi trường thử để đăng ký hai ứng dụng UniLib không? Tài khoản WSO2 đã có mã sinh viên/cán bộ chưa? *(Trường đã chốt dùng WSO2.)*
3. Quy mô thật: người học, số cuốn sách in, số tệp số hoá, số cơ sở?
4. Danh mục sách hiện ghi ở đâu: Excel, sổ giấy hay chưa có? Sách đã có mã vạch chưa? *(Quyết định khối lượng nhập liệu.)*
5. IP máy chủ LMS: nhà trường gửi khi LMS chạy thật, không chặn việc phát triển. Gửi riêng cho nhóm hạ tầng, không ghi vào kho mã nguồn. Các điểm khác với LMS [đã chốt](08-tuong-thich-dspace.md#89-kết-quả-xác-nhận-với-nhóm-lms).
6. Máy chủ tại trường hay cloud trong nước? Đã có Kubernetes chưa?
7. Tài liệu số hiện có dựa trên căn cứ bản quyền nào?
8. Dự kiến bao nhiêu trường dùng chung, và đơn vị nào vận hành, ký hợp đồng xử lý dữ liệu với các trường?
