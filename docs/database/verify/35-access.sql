-- Mượn số
CREATE TEMP TABLE got AS
  SELECT n, access.borrow_digital('00000000-0000-0000-0000-0000000000d1',
         ('00000000-0000-0000-0000-00000000000' || n)::uuid, interval '7 days') AS loan
    FROM generate_series(1, 3) n;
SELECT pg_temp.must_be('Giấy phép 2 bản: hai người đầu mượn được, người thứ ba phải chờ',
  (SELECT array_agg(loan IS NOT NULL ORDER BY n) FROM got) = ARRAY[true, true, false]);
SELECT pg_temp.must_be('Gọi lại không tạo lượt mượn thứ hai',
  access.borrow_digital('00000000-0000-0000-0000-0000000000d1',
    '00000000-0000-0000-0000-000000000001', interval '7 days') = (SELECT loan FROM got WHERE n = 1));
UPDATE access.digital_loan SET starts_at = now() - interval '9 days', due_at = now() - interval '2 days'
 WHERE id = (SELECT loan FROM got WHERE n = 1);
SELECT pg_temp.must_be('Lượt quá hạn tự nhả chỗ cho người thứ ba',
  access.borrow_digital('00000000-0000-0000-0000-0000000000d1',
    '00000000-0000-0000-0000-000000000003', interval '7 days') IS NOT NULL);
SELECT pg_temp.must_fail('Tài liệu không có chính sách thì bị từ chối', $q$
  SELECT access.borrow_digital('00000000-0000-0000-0000-0000000000d2',
    '00000000-0000-0000-0000-000000000001', interval '7 days') $q$, 'P0001');
SELECT pg_temp.must_be('Lượt bị từ chối không để lại bản ghi',
  (SELECT count(*) FROM access.digital_loan
    WHERE digital_object_id = '00000000-0000-0000-0000-0000000000d2') = 0);

-- Trình đọc
INSERT INTO repository.file (digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
VALUES ('00000000-0000-0000-0000-0000000000d1', 1, 'original', 'goc', 'application/pdf', 1, sha256('x'), 'clean');
SELECT pg_temp.must_be('Chỉ có bản gốc thì chưa coi là đọc online được', 
  NOT EXISTS (SELECT FROM access.online_object WHERE digital_object_id = '00000000-0000-0000-0000-0000000000d1'));
INSERT INTO access.read_session (digital_object_id, file_id, person_id, onsite, ticket_hash, ticket_expires_at) VALUES
  ('00000000-0000-0000-0000-0000000000d1', uuidv7(), '00000000-0000-0000-0000-000000000001', false, sha256('ve'), now());

-- Đọc thử khi duyệt
INSERT INTO access.review_grant (person_id, instance_id, expires_at)
SELECT person_id, o.instance_id, now() + interval '1 hour'
  FROM (VALUES ('00000000-0000-0000-0000-000000000001'::uuid)) p(person_id)
 CROSS JOIN (SELECT instance_id FROM repository.digital_object WHERE id = '00000000-0000-0000-0000-0000000000d1') o;
SELECT pg_temp.must_fail('Mỗi người một giấy phép đọc thử cho một biểu ghi', $q$
  INSERT INTO access.review_grant SELECT * FROM access.review_grant $q$, '23505');
