# Cơ sở dữ liệu mua

Hợp đồng cơ sở dữ liệu, ngày hết hạn, số liệu sử dụng COUNTER 5.1 và chi phí mỗi lượt dùng. Cùng cờ `acquisitions` với [mua bổ sung](acquisition.md). Vai trò `eresource_manager` (toàn trường).

## 1. Dữ liệu

- **Cơ sở dữ liệu:** tên (không trùng), nhà cung cấp, địa chỉ.
- **Hợp đồng:** số hợp đồng, từ ngày, đến ngày, giá trị (đồng, số nguyên).
- **Số liệu:** số đếm theo cơ sở dữ liệu, mã báo cáo (PR, DR, TR, IR...), tháng và loại số đo.

## 2. Nhập báo cáo COUNTER 5.1

Tệp JSON hoặc TSV, tối đa 10 MB. Chỉ nhận `Release` 5.1.

- JSON: đọc mọi khối `Performance` trong `Report_Items`, kể cả lồng trong `Items`.
- TSV: phần đầu `Tên<tab>Giá trị`, một dòng trống, dòng tên cột có `Metric_Type` và các cột tháng `Jan-2025`.
- `Access_Method = TDM` bị bỏ qua.
- Cộng theo (mã báo cáo, tháng, loại số đo), rồi **thay toàn bộ** số cũ của cùng mã báo cáo và tháng. Nhập lại cùng tệp hay tệp đã sửa đều không nhân đôi.
- Một tệp chỉ thuộc một cơ sở dữ liệu do người nhập chọn.

## 3. Chi phí mỗi lượt dùng

Giá trị hợp đồng chia số `Unique_Item_Requests` của các tháng nằm trong hợp đồng (không có thì `Total_Item_Requests`). Một tháng có nhiều mã báo cáo thì lấy mã có tổng lớn nhất, để không cộng trùng. Chưa có số liệu thì để trống.

## 4. Sắp hết hạn

Việc nền mỗi 6 giờ: hợp đồng còn từ 60 ngày trở xuống, chưa có hợp đồng nối tiếp muộn hơn, phát một lần `vn.edu.unilib.eresource.expiring.v1` (subject `eresources/<mã>`, `data`: `resourceId`, `endsOn`, `daysLeft`). Gửi được qua webhook. Màn hình đánh dấu các hợp đồng này.

## 5. API

| Gọi | Việc |
|---|---|
| `GET /v1/eresources` | Danh sách kèm hợp đồng, số liệu, chi phí mỗi lượt |
| `POST /v1/eresources`, `PUT /v1/eresources/:id` | `{ name, provider, url }` |
| `POST /v1/eresources/:id/subscriptions` | `{ contractNo, startsOn, endsOn, cost }` |
| `DELETE /v1/eresources/subscriptions/:id` | Xoá hợp đồng nhập sai |
| `POST /v1/eresources/:id/usage` | Thân là tệp (`application/octet-stream`) |

## 6. Trạng thái

**Đã làm:** mục 1 đến 5, màn hình `/csdl-mua`.

**Chưa làm:** tự lấy báo cáo qua COUNTER API (SUSHI); thư nhắc hết hạn; báo cáo theo nhan đề.

**Chưa kiểm tra được:** tệp COUNTER thật của nhà cung cấp; bài thử dùng tệp tự dựng theo đặc tả.
