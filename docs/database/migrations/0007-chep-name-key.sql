-- phase: contract
-- Chép khoá tên tác giả cho các dòng có trước migration 0004 (dòng mới đã có nhờ trigger). Chạy sau khi mọi máy đã lên
-- bản có mã duyệt kho. Bảng rất lớn thì chia đợt bằng việc nền thay vì một câu UPDATE (xem README).
UPDATE catalog.contribution SET name_key = catalog.title_key(display_name) WHERE name_key IS NULL;
