-- Sửa metadata hàng loạt. Người làm: Bạn đọc 1; biểu ghi thử: 33000000-...
INSERT INTO catalog.instance (id, kind, title) VALUES
  ('33000000-0000-0000-0000-000000000001', 'book', 'Sách sửa hàng loạt 1'),
  ('33000000-0000-0000-0000-000000000002', 'book', 'Sách sửa hàng loạt 2');
INSERT INTO preservation.bulk_edit (id, created_by, selection, operations, instance_ids) VALUES
  ('33000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000001', '{"ids":2}',
   '[{"type":"set_language","value":"en"}]',
   ARRAY['33000000-0000-0000-0000-000000000001','33000000-0000-0000-0000-000000000002']::uuid[]);
SELECT pg_temp.must_be('Lượt sửa mới ở trạng thái nháp', (SELECT state = 'draft' FROM preservation.bulk_edit WHERE id = '33000000-0000-0000-0000-0000000000e1'));
SELECT pg_temp.must_fail('Trạng thái không có trong danh sách bị từ chối', $q$
  UPDATE preservation.bulk_edit SET state = 'xong' WHERE id = '33000000-0000-0000-0000-0000000000e1' $q$, '23514');
SELECT pg_temp.must_fail('Lượt sửa phải có ít nhất một biểu ghi', $q$
  INSERT INTO preservation.bulk_edit (selection, operations, instance_ids) VALUES ('{}', '[{"type":"x"}]', ARRAY[]::uuid[]) $q$, '23514');
SELECT pg_temp.must_fail('Tối đa 5.000 biểu ghi một lượt', $q$
  INSERT INTO preservation.bulk_edit (selection, operations, instance_ids)
  SELECT '{}', '[{"type":"x"}]', array_agg(uuidv7()) FROM generate_series(1, 5001) $q$, '23514');
SELECT pg_temp.must_fail('Thao tác phải là danh sách có từ một đến mười mục', $q$
  INSERT INTO preservation.bulk_edit (selection, operations, instance_ids) VALUES ('{}', '[]', ARRAY[uuidv7()]) $q$, '23514');
SELECT pg_temp.must_fail('Đã áp dụng thì phải có thời điểm áp dụng', $q$
  UPDATE preservation.bulk_edit SET state = 'applying', snapshot = '{}' WHERE id = '33000000-0000-0000-0000-0000000000e1' $q$, '23514');
SELECT pg_temp.must_fail('Đang áp mà thiếu ảnh chụp lúc xem trước thì bị từ chối', $q$
  UPDATE preservation.bulk_edit SET state = 'applying', applied_at = now() WHERE id = '33000000-0000-0000-0000-0000000000e1' $q$, '23514');

INSERT INTO preservation.bulk_change (bulk_edit_id, instance_id, seen_at) VALUES
  ('33000000-0000-0000-0000-0000000000e1', '33000000-0000-0000-0000-000000000001', now());
SELECT pg_temp.must_be('Dòng thay đổi mới chờ áp', (SELECT state = 'pending' FROM preservation.bulk_change WHERE instance_id = '33000000-0000-0000-0000-000000000001'));
SELECT pg_temp.must_fail('Một biểu ghi chỉ có một dòng trong một lượt', $q$
  INSERT INTO preservation.bulk_change (bulk_edit_id, instance_id, seen_at) VALUES
  ('33000000-0000-0000-0000-0000000000e1', '33000000-0000-0000-0000-000000000001', now()) $q$, '23505');
SELECT pg_temp.must_fail('Đã áp thì phải giữ trước và sau để hoàn tác', $q$
  UPDATE preservation.bulk_change SET state = 'applied', applied_at = now() WHERE instance_id = '33000000-0000-0000-0000-000000000001' $q$, '23514');
UPDATE preservation.bulk_change SET state = 'applied', applied_at = now(), before = '{"language":"vi"}', after = '{"language":"en"}'
 WHERE instance_id = '33000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_be('Áp xong giữ trước và sau', (SELECT before->>'language' = 'vi' AND after->>'language' = 'en' FROM preservation.bulk_change WHERE instance_id = '33000000-0000-0000-0000-000000000001'));
SELECT pg_temp.must_fail('Dòng thay đổi chỉ trỏ tới biểu ghi có thật', $q$
  INSERT INTO preservation.bulk_change (bulk_edit_id, instance_id, seen_at) VALUES
  ('33000000-0000-0000-0000-0000000000e1', '33000000-0000-0000-0000-0000000000ff', now()) $q$, '23503');
SELECT pg_temp.must_fail('Thông điệp tối đa 500 ký tự', $q$
  UPDATE preservation.bulk_change SET message = repeat('x', 501) WHERE instance_id = '33000000-0000-0000-0000-000000000001' $q$, '23514');

SELECT pg_temp.must_be('Lượt sửa của trường 1 hiện ra ở trường 1', (SELECT count(*) FROM preservation.bulk_edit WHERE id = '33000000-0000-0000-0000-0000000000e1') = 1);
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Trường 2 không thấy lượt sửa của trường 1', NOT EXISTS (SELECT FROM preservation.bulk_edit WHERE id = '33000000-0000-0000-0000-0000000000e1'));
SELECT pg_temp.must_be('Trường 2 không thấy dòng thay đổi của trường 1', NOT EXISTS (SELECT FROM preservation.bulk_change WHERE bulk_edit_id = '33000000-0000-0000-0000-0000000000e1'));
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null

-- Xoá lượt sửa thì xoá cả các dòng của nó.
DELETE FROM preservation.bulk_edit WHERE id = '33000000-0000-0000-0000-0000000000e1';
SELECT pg_temp.must_be('Xoá lượt sửa thì xoá các dòng thay đổi', NOT EXISTS (SELECT FROM preservation.bulk_change WHERE bulk_edit_id = '33000000-0000-0000-0000-0000000000e1'));
