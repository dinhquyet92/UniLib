-- CSDL tự giữ hạn chế công bố, kể cả với thao tác từ biên mục (docs/dac-ta/phap-ly-vn.md, mục 3.6)
INSERT INTO catalog.instance (id, kind, title) VALUES ('37000000-0000-0000-0000-0000000000b1', 'thesis', 'Đề tài thử chặn');
INSERT INTO repository.digital_object (id, instance_id, label) VALUES
  ('37000000-0000-0000-0000-0000000000d1', '37000000-0000-0000-0000-0000000000b1', 'Toàn văn'),
  ('37000000-0000-0000-0000-0000000000d2', '37000000-0000-0000-0000-0000000000b1', 'Phụ lục');
INSERT INTO access.licence (id, name, basis, valid) VALUES ('37000000-0000-0000-0000-0000000000e1', 'Thử', 'author_grant', '[2020-01-01,)');
INSERT INTO access.policy (digital_object_id, licence_id, level) VALUES
  ('37000000-0000-0000-0000-0000000000d1', '37000000-0000-0000-0000-0000000000e1', 'open');
SELECT pg_temp.must_fail('Còn tệp đang mở thì chưa đặt được hạn chế', $q$
  INSERT INTO repository.restriction (instance_id, kind, state, basis, document_ref, review_on, requested_by, decided_by, decided_at) VALUES
  ('37000000-0000-0000-0000-0000000000b1', 'fulltext', 'active', 'Thử', 'QĐ', '2030-01-01', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000002', now()) $q$, 'P0001');
UPDATE access.policy SET level = 'closed' WHERE digital_object_id = '37000000-0000-0000-0000-0000000000d1';
INSERT INTO repository.restriction (id, instance_id, kind, state, basis, document_ref, review_on, requested_by, decided_by, decided_at) VALUES
  ('37000000-0000-0000-0000-000000000001', '37000000-0000-0000-0000-0000000000b1', 'fulltext', 'active', 'Thử', 'QĐ', '2030-01-01',
   '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', now());
SELECT pg_temp.must_fail('Đang hạn chế thì không mở lại được quyền đọc', $q$
  UPDATE access.policy SET level = 'authenticated' WHERE digital_object_id = '37000000-0000-0000-0000-0000000000d1' $q$, 'P0001');
SELECT pg_temp.must_fail('Đang hạn chế thì tệp mới cũng không mở được', $q$
  INSERT INTO access.policy (digital_object_id, licence_id, level) VALUES
  ('37000000-0000-0000-0000-0000000000d2', '37000000-0000-0000-0000-0000000000e1', 'read_online') $q$, 'P0001');
INSERT INTO access.policy (digital_object_id, licence_id, level) VALUES
  ('37000000-0000-0000-0000-0000000000d2', '37000000-0000-0000-0000-0000000000e1', 'closed');
UPDATE catalog.instance SET visibility = 'public', first_public_at = now() WHERE id = '37000000-0000-0000-0000-0000000000b1';
SELECT pg_temp.must_fail('Biểu ghi còn công khai thì chưa ẩn được', $q$
  UPDATE repository.restriction SET kind = 'hidden' WHERE id = '37000000-0000-0000-0000-000000000001' $q$, 'P0001');
UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = '37000000-0000-0000-0000-0000000000b1';
UPDATE repository.restriction SET kind = 'hidden' WHERE id = '37000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_fail('Biểu ghi bị ẩn không công khai được, kể cả từ biên mục', $q$
  UPDATE catalog.instance SET visibility = 'public' WHERE id = '37000000-0000-0000-0000-0000000000b1' $q$, 'P0001');
SELECT pg_temp.must_fail('Hạn chế đang có hiệu lực không huỷ được, chỉ gỡ', $q$
  UPDATE repository.restriction SET state = 'cancelled' WHERE id = '37000000-0000-0000-0000-000000000001' $q$, 'P0001');
SELECT pg_temp.must_fail('Hạn chế không xoá được', $q$
  DELETE FROM repository.restriction WHERE id = '37000000-0000-0000-0000-000000000001' $q$, 'P0001');
UPDATE repository.restriction SET state = 'lifted', lift_requested_by = '00000000-0000-0000-0000-000000000001', lift_requested_at = now(),
       lift_reason = 'Thử', lifted_by = '00000000-0000-0000-0000-000000000002', lifted_at = now()
 WHERE id = '37000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_be('Gỡ hạn chế không tự mở lại',
  (SELECT bool_and(level = 'closed') FROM access.policy WHERE digital_object_id IN
    ('37000000-0000-0000-0000-0000000000d1', '37000000-0000-0000-0000-0000000000d2'))
  AND (SELECT visibility = 'withdrawn' FROM catalog.instance WHERE id = '37000000-0000-0000-0000-0000000000b1'));
UPDATE access.policy SET level = 'open' WHERE digital_object_id = '37000000-0000-0000-0000-0000000000d1';
