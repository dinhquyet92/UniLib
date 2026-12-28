-- Duyệt kho theo tác giả, nhan đề, năm (docs/dac-ta/repo-chuan.md, mục 3.2). Tầng 21: sau catalog, trước repository.

-- Khoá sắp xếp của tên tác giả: bỏ dấu, dấu câu, chữ hoa (cùng cách với nhan đề). Trigger tự ghi, không ghi tay lệch được.
-- Cho phép NULL trong lúc triển khai: dòng cũ được chép ở migration thu gọn, mã duyệt chỉ thấy dòng đã có khoá.
ALTER TABLE catalog.contribution ADD COLUMN name_key text COLLATE "C";

CREATE FUNCTION catalog.set_name_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.name_key := catalog.title_key(NEW.display_name);
  RETURN NEW;
END $$;
CREATE TRIGGER name_key BEFORE INSERT OR UPDATE OF display_name, name_key ON catalog.contribution
  FOR EACH ROW EXECUTE FUNCTION catalog.set_name_key();

-- Danh sách tác giả theo chữ cái, rồi tài liệu của một tác giả.
CREATE INDEX contribution_browse ON catalog.contribution (tenant_id, role, name_key, instance_id);
-- Tài liệu theo năm xuất bản, mới trước, không rõ năm cuối cùng; chỉ tài liệu công khai.
CREATE INDEX instance_year ON catalog.instance (tenant_id, published_year DESC NULLS LAST, id DESC)
  WHERE visibility = 'public';
-- Danh sách nhan đề theo chữ cái, chỉ tài liệu công khai.
CREATE INDEX instance_title_browse ON catalog.instance (tenant_id, title_key, id)
  WHERE visibility = 'public';
-- Tài liệu của một chủ đề.
CREATE INDEX instance_subject_browse ON catalog.instance_subject (tenant_id, authority_id, instance_id);
