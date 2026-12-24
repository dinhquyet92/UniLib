-- Công bố và liên thông
SELECT pg_temp.must_be('Biểu ghi mới không tự công khai',
  (SELECT visibility FROM catalog.instance WHERE id = '00000000-0000-0000-0000-0000000000b1') = 'staff');
SELECT pg_temp.must_fail('Công bố phải ghi thời điểm, để khi gỡ báo được cho bên thu thập', $q$
  UPDATE catalog.instance SET visibility = 'public' WHERE id = '00000000-0000-0000-0000-0000000000b1' $q$, '23514');
INSERT INTO catalog.instance (id, kind, title) VALUES
  ('00000000-0000-0000-0000-0000000000b2', 'thesis', 'Luận văn khác');
INSERT INTO catalog.identifier (instance_id, scheme, value) VALUES
  ('00000000-0000-0000-0000-0000000000b1', 'handle', '20.500.99999/1');
SELECT pg_temp.must_fail('Một handle không trỏ tới hai tài liệu', $q$
  INSERT INTO catalog.identifier (instance_id, scheme, value) VALUES
  ('00000000-0000-0000-0000-0000000000b2', 'handle', '20.500.99999/1') $q$, '23505');
SELECT pg_temp.must_fail('Một tài liệu không có hai handle', $q$
  INSERT INTO catalog.identifier (instance_id, scheme, value) VALUES
  ('00000000-0000-0000-0000-0000000000b1', 'handle', '20.500.99999/2') $q$, '23505');
-- Từng công bố rồi gỡ: phải còn trong luồng thu thập. Bản nháp: không được lộ ra.
UPDATE catalog.instance SET visibility = 'withdrawn', first_public_at = now()
 WHERE id = '00000000-0000-0000-0000-0000000000b1';
SELECT pg_temp.must_be('Luồng OAI có tài liệu đã gỡ, không có bản nháp',
  (SELECT array_agg(id) FROM catalog.instance WHERE first_public_at IS NOT NULL
      AND id IN ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b2'))
  = ARRAY['00000000-0000-0000-0000-0000000000b1']::uuid[]);

-- Biên mục
SELECT pg_temp.must_be('Khoá dò trùng bỏ qua dấu, dấu câu và chữ hoa',
  catalog.title_key('ĐẠI SỐ: tuyến tính.') = catalog.title_key('Dai so tuyen tinh'));
UPDATE catalog.instance SET title = 'Nhan đề mới', title_key = 'sai'
 WHERE id = '00000000-0000-0000-0000-0000000000b2';
SELECT pg_temp.must_be('Khoá dò trùng luôn theo nhan đề, không ghi tay lệch được',
  (SELECT title_key = 'nhan de moi' AND title_tail = 'iom ed nahn' FROM catalog.instance
    WHERE id = '00000000-0000-0000-0000-0000000000b2'));
SELECT pg_temp.must_fail('Nhập lại cùng một biểu ghi MARC không sinh bản thứ hai', $q$
  INSERT INTO catalog.instance (kind, title, import_key) VALUES
  ('book', 'x', sha256('a')), ('book', 'x', sha256('a')) $q$, '23505');

-- Bộ sưu tập (docs/17)
INSERT INTO catalog.collection (id, code, name) VALUES
  ('00000000-0000-0000-0000-0000000000c1', 'goc', '{"vi":"Gốc"}'),
  ('00000000-0000-0000-0000-0000000000c2', 'con', '{"vi":"Con"}');
UPDATE catalog.collection SET parent_id = '00000000-0000-0000-0000-0000000000c1' WHERE id = '00000000-0000-0000-0000-0000000000c2';
SELECT pg_temp.must_fail('Bộ sưu tập không là cha của chính nó, kể cả qua bộ con', $q$
  UPDATE catalog.collection SET parent_id = '00000000-0000-0000-0000-0000000000c2'
   WHERE id = '00000000-0000-0000-0000-0000000000c1' $q$, '23514');

-- Khoa của tài liệu
INSERT INTO iam.org_unit (code, name) VALUES ('K20', '{"vi":"Khoa chỉ có ở trường 1"}');
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_fail('Tài liệu trường 2 không gắn được khoa chỉ có ở trường 1', $q$
  INSERT INTO catalog.instance (kind, title, org_unit) VALUES ('book', 'x', 'K20') $q$, '23503');
