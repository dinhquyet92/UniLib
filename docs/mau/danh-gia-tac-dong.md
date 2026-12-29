# Khung hồ sơ đánh giá tác động xử lý dữ liệu cá nhân

Khung làm việc cho trường, theo Nghị định 356/2025/NĐ-CP Điều 19 và Mẫu 10. **Chưa xác minh:** cách chia mục dưới đây dựa trên [đặc tả](../dac-ta/phap-ly-vn.md) (mục 2, 3.9), chưa đối chiếu từng chữ với Mẫu 10 và chưa biết Nghị định 392/2026 sửa gì. Trước khi nộp phải chép sang đúng mẫu đang có hiệu lực. Tệp này không thay ý kiến pháp chế.

- **[TỰ ĐỘNG]**: lấy từ bảng kê do hệ thống xuất. Ứng dụng thủ thư, mục **Báo cáo > Bảng kê hồ sơ dữ liệu**, nút **Tải Excel để điền tiếp**. Vai trò: Báo cáo và gửi dữ liệu, hoặc Phụ trách dữ liệu cá nhân. Đừng gõ tay lại từ tài liệu này: bảng kê đổi theo phiên bản phần mềm.
- **[NGƯỜI VIẾT ĐIỀN]**: hệ thống không biết và không đoán.

Không đưa bản đã điền vào kho mã.

## 1. Bên lập hồ sơ

| Mục | Nội dung |
|---|---|
| Tên trường, địa chỉ, người đại diện | [NGƯỜI VIẾT ĐIỀN] |
| Vai trò: bên kiểm soát, bên xử lý, hay cả hai | [NGƯỜI VIẾT ĐIỀN: theo hợp đồng giữa trường và đơn vị vận hành] |
| Nhân sự bảo vệ dữ liệu, văn bản chỉ định | [NGƯỜI VIẾT ĐIỀN] |
| Ngày bắt đầu xử lý, ngày lập hồ sơ | [NGƯỜI VIẾT ĐIỀN] |

## 2. Dữ liệu, mục đích, căn cứ, hạn lưu

[TỰ ĐỘNG: trang tính "Dữ liệu cá nhân"]. Mỗi dòng là một nguồn mà phần mềm khai qua `declarePersonalData`.

- Cột "Căn cứ (phần mềm khai)" là giá trị của người viết phần mềm. [NGƯỜI VIẾT ĐIỀN: pháp chế xác nhận hay sửa từng dòng]
- Loại nào là dữ liệu nhạy cảm: [NGƯỜI VIẾT ĐIỀN]
- Dữ liệu xử lý ngoài UniLib (giấy tờ ở quầy, bảng tính riêng, camera): [NGƯỜI VIẾT ĐIỀN]

## 3. Số lượng chủ thể dữ liệu

[TỰ ĐỘNG: trang tính "Thông tin", dòng "Số chủ thể dữ liệu"]. Đếm hồ sơ chưa xoá của riêng trường này, vào ngày xuất.

## 4. Bên nhận dữ liệu

[TỰ ĐỘNG: trang tính "Bên nhận"]: nơi nhận webhook, nhà cung cấp trợ lý AI, máy chủ thư, Thư viện Quốc gia.

Hệ thống chỉ biết nơi đã cấu hình trong UniLib. [NGƯỜI VIẾT ĐIỀN: đơn vị vận hành máy chủ, nơi giữ bản sao lưu, WSO2, LMS, hệ thống Quản lý đào tạo, cổng thanh toán, cơ quan nhà nước]

Với từng bên nhận: hợp đồng hay thoả thuận, địa điểm xử lý, có ra ngoài lãnh thổ không: [NGƯỜI VIẾT ĐIỀN]. Có chuyển ra nước ngoài thì cần hồ sơ riêng.

## 5. Biện pháp bảo vệ

Những điều phần mềm đang làm, để người viết kiểm rồi đưa vào hồ sơ:

| Biện pháp | Xem ở |
|---|---|
| Mỗi trường chỉ thấy dữ liệu của mình (RLS ở PostgreSQL) | [Nhiều trường](../09-nhieu-truong.md) |
| Vai trò quản trị không kèm quyền xem dữ liệu nghiệp vụ | [Nhiều trường, mục 9.5](../09-nhieu-truong.md) |
| Nhật ký thao tác chỉ thêm, không sửa | [Bảo mật](../05-bao-mat.md) |
| Xem, xuất, sửa, xoá dữ liệu theo yêu cầu; sổ sự cố với đồng hồ 72 giờ | [Pháp lý, mục 3](../dac-ta/phap-ly-vn.md) |

Biện pháp ở hạ tầng và tổ chức (mã hoá ổ đĩa, sao lưu, tường lửa, tập huấn, cam kết bảo mật): [NGƯỜI VIẾT ĐIỀN]

## 6. Đánh giá rủi ro

[NGƯỜI VIẾT ĐIỀN]. Cột cuối của trang tính "Dữ liệu cá nhân" để trống cho việc này.

| Rủi ro | Khả năng | Mức ảnh hưởng tới chủ thể | Biện pháp giảm | Rủi ro còn lại |
|---|---|---|---|---|
| | | | | |

## 7. Kết luận

- Kết luận và ý kiến của nhân sự bảo vệ dữ liệu: [NGƯỜI VIẾT ĐIỀN]
- Người ký, ngày ký: [NGƯỜI VIẾT ĐIỀN]
- Ngày gửi cơ quan chuyên trách, số biên nhận: [NGƯỜI VIẾT ĐIỀN]. Đặc tả ghi hạn 60 ngày, **chưa xác minh** tính từ mốc nào.

## 8. Cập nhật

Đặc tả ghi cập nhật định kỳ 6 tháng khi có thay đổi (**chưa xác minh**). UniLib chưa nhắc hạn này: [NGƯỜI VIẾT ĐIỀN: người phụ trách và ngày xem lại kế tiếp]. Mỗi lần xem lại, tải bảng kê mới và so với bản đã nộp.
