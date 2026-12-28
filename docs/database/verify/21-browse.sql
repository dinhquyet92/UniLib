-- Duyệt kho: khoá tên tác giả do trigger ghi, chỉ mục duyệt có mặt.
INSERT INTO catalog.instance (id, kind, title, visibility, first_public_at, published_year) VALUES
  ('21000000-0000-0000-0000-000000000001', 'book', 'Sách duyệt kho', 'public', now(), 2020);
INSERT INTO catalog.contribution (instance_id, position, display_name) VALUES
  ('21000000-0000-0000-0000-000000000001', 0, 'Nguyễn Văn Á');
SELECT pg_temp.must_be('Khoá tên tác giả bỏ dấu và chữ hoa, trigger tự ghi',
  (SELECT name_key FROM catalog.contribution WHERE instance_id = '21000000-0000-0000-0000-000000000001') = 'nguyen van a');
UPDATE catalog.contribution SET name_key = 'sai'
 WHERE instance_id = '21000000-0000-0000-0000-000000000001' AND position = 0;
SELECT pg_temp.must_be('Khoá tên tác giả không ghi tay lệch được',
  (SELECT name_key FROM catalog.contribution WHERE instance_id = '21000000-0000-0000-0000-000000000001') = 'nguyen van a');
UPDATE catalog.contribution SET display_name = 'Trần Thị B'
 WHERE instance_id = '21000000-0000-0000-0000-000000000001' AND position = 0;
SELECT pg_temp.must_be('Đổi tên thì khoá đổi theo',
  (SELECT name_key FROM catalog.contribution WHERE instance_id = '21000000-0000-0000-0000-000000000001') = 'tran thi b');
SELECT pg_temp.must_be('Có chỉ mục duyệt tác giả, năm, nhan đề, chủ đề', (
  SELECT count(*) FROM pg_indexes WHERE schemaname = 'catalog'
     AND indexname IN ('contribution_browse', 'instance_year', 'instance_title_browse', 'instance_subject_browse')) = 4);
