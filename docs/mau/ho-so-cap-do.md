# Khung hồ sơ đề xuất cấp độ hệ thống thông tin

Khung làm việc theo Nghị định 331/2026/NĐ-CP Điều 21. **Chưa xác minh:** nghị định mới đọc qua nguồn thứ cấp ([đặc tả](../dac-ta/phap-ly-vn.md), mục 2). Phải đối chiếu văn bản gốc trước khi dùng. Tệp này không kết luận hệ thống ở cấp độ nào.

**[TỰ ĐỘNG]** là số lấy từ hệ thống; **[NGƯỜI VIẾT ĐIỀN]** là phần của trường và đơn vị vận hành. Không đưa bản đã điền, sơ đồ mạng thật hay địa chỉ máy chủ vào kho mã.

## 1. Số chủ thể dữ liệu

Ứng dụng thủ thư, mục **Báo cáo > Bảng kê hồ sơ dữ liệu**.

| Mục | Giá trị |
|---|---|
| Hồ sơ chưa xoá của trường, ngày đếm | [TỰ ĐỘNG] |
| Đã tới mốc 100.000 (dữ liệu cơ bản) chưa | [TỰ ĐỘNG] |
| Đã tới mốc 10.000 (dữ liệu nhạy cảm) chưa | [TỰ ĐỘNG]. Hệ thống so tổng số hồ sơ; có dữ liệu nhạy cảm hay không do người viết xác định |
| Tổng của mọi trường dùng chung cơ sở dữ liệu | [NGƯỜI VIẾT ĐIỀN: đơn vị vận hành cộng số của từng trường] |

Hai mốc trên lấy từ đặc tả (Điều 12, 13), **chưa xác minh**. Nhiều trường dùng chung một cơ sở dữ liệu thì tính gộp hay tính riêng: [NGƯỜI VIẾT ĐIỀN: ý kiến pháp chế].

## 2. Mô tả hệ thống

| Mục | Nội dung |
|---|---|
| Chủ quản, đơn vị vận hành | [NGƯỜI VIẾT ĐIỀN] |
| Chức năng, người dùng | Tham khảo [chức năng](../02-chuc-nang.md). [NGƯỜI VIẾT ĐIỀN: phần trường thật sự dùng] |
| Thành phần phần mềm | Tham khảo [kiến trúc](../01-kien-truc.md) |
| Hệ thống kết nối | Tham khảo [tích hợp](../04-tich-hop.md). [NGƯỜI VIẾT ĐIỀN: kết nối đang bật] |
| Ngày đưa vào dùng | [NGƯỜI VIẾT ĐIỀN]. Có trước 01/7/2026 thì xem quy định chuyển tiếp ở Điều 39, **chưa xác minh** |

## 3. Thiết kế

[NGƯỜI VIẾT ĐIỀN]: sơ đồ vật lý, sơ đồ logic, vùng mạng, danh mục máy chủ và thiết bị, vị trí đặt máy, đường truyền.

## 4. Thuyết minh cấp độ

[NGƯỜI VIẾT ĐIỀN]: loại thông tin xử lý, phạm vi phục vụ, hậu quả khi bị phá hoại, tiêu chí áp dụng, cấp độ đề xuất và lý do.

## 5. Phương án bảo đảm

| Nhóm | Phần mềm đã có | Người viết điền |
|---|---|---|
| Xác thực, phân quyền | Đăng nhập chung, vai trò theo việc ([bảo mật](../05-bao-mat.md)) | Chính sách mật khẩu, xác thực nhiều lớp ở WSO2 |
| Nhật ký | Nhật ký thao tác chỉ thêm | Nơi lưu nhật ký máy chủ, thời hạn, người xem |
| Sao lưu, khôi phục | Công cụ và hướng dẫn ở [vận hành](../dac-ta/van-hanh.md) | Lịch chạy thật, nơi giữ, kết quả diễn tập |
| Mạng, máy chủ, vật lý | Không thuộc phần mềm | Toàn bộ |
| Quy chế, nhân sự, ứng cứu sự cố | Sổ sự cố dữ liệu cá nhân | Quy chế, quyết định phân công, kế hoạch ứng cứu |

## 6. Ký duyệt

Người lập, đơn vị vận hành, chủ quản, ngày: [NGƯỜI VIẾT ĐIỀN]
