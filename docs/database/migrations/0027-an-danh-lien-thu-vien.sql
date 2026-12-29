-- Cho bạn đọc được xoá dữ liệu cá nhân: bỏ liên kết yêu cầu liên thư viện của chính mình (docs/dac-ta/phap-ly-vn.md, mục 3.2).
-- Chính sách owner_only chặn dòng mới không còn person_id, nên thêm một chính sách chỉ cho phép đúng bước ẩn danh.
-- UPDATE đòi cả dòng mới phải qua chính sách đọc, nên dòng đã ẩn danh (không còn người nào) phải đọc được.
CREATE POLICY anonymised_read ON ill.request FOR SELECT USING (person_id IS NULL AND anonymized_at IS NOT NULL);
CREATE POLICY anonymise_own ON ill.request FOR UPDATE
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid)
  WITH CHECK (person_id IS NULL AND anonymized_at IS NOT NULL);
