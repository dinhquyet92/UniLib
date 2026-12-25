-- Trang đang đọc dở
CREATE FUNCTION pg_temp.positions() RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE mine bigint; other bigint;
BEGIN
  PERFORM set_config('app.person_id', '00000000-0000-0000-0000-000000000001', true);
  INSERT INTO engagement.reading_position (person_id, digital_object_id, page)
  VALUES ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', 7);
  SELECT count(*) INTO mine FROM engagement.reading_position;
  PERFORM set_config('app.person_id', '00000000-0000-0000-0000-000000000002', true);
  SELECT count(*) INTO other FROM engagement.reading_position;
  BEGIN
    INSERT INTO engagement.reading_position (person_id, digital_object_id, page)
    VALUES ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000d1', 1);
    RETURN false;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('app.person_id', '', true);
  RETURN mine = 1 AND other = 0;
END $$;

SELECT pg_temp.must_be('Trang đang đọc dở: chỉ chủ nhân thấy và ghi được', pg_temp.positions());

-- Ghi chú riêng tư
INSERT INTO course.course (id, code, title) VALUES ('65000000-0000-0000-0000-000000000001', 'VF65', '{"vi":"x"}');
INSERT INTO course.section (id, course_id, external_id, term, valid) VALUES
  ('00000000-0000-0000-0000-000000000099', '65000000-0000-0000-0000-000000000001', 'VF65-1', '2027-1', '[2027-01-01,2027-06-01)');
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000001', true) \g /dev/null
INSERT INTO engagement.annotation (person_id, digital_object_id, target, body, shared_section_id) VALUES
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', '{}', 'riêng tư', NULL),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', '{}', 'chia sẻ lớp',
   '00000000-0000-0000-0000-000000000099');
CREATE TEMP TABLE seen (who text, n bigint);
SELECT set_config('app.person_id', '', true) \g /dev/null
INSERT INTO seen SELECT 'chưa đặt người dùng', count(*) FROM engagement.annotation;
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000001', true) \g /dev/null
INSERT INTO seen SELECT 'chủ sở hữu', count(*) FROM engagement.annotation;
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000002', true) \g /dev/null
INSERT INTO seen SELECT 'người khác', count(*) FROM engagement.annotation;
SELECT set_config('app.section_ids', '00000000-0000-0000-0000-000000000099', true) \g /dev/null
INSERT INTO seen SELECT 'cùng lớp', count(*) FROM engagement.annotation;
SELECT pg_temp.must_be('Ghi chú: chủ thấy 2, người lạ thấy 0, bạn cùng lớp chỉ thấy bản chia sẻ',
  (SELECT jsonb_object_agg(who, n) FROM seen) =
  '{"chưa đặt người dùng": 0, "chủ sở hữu": 2, "người khác": 0, "cùng lớp": 1}');

-- Tủ sách
SELECT set_config('app.section_ids', '', true) \g /dev/null
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000001', true) \g /dev/null
INSERT INTO engagement.shelf (id, person_id, name) VALUES
  ('65000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', 'Để đọc');
INSERT INTO engagement.shelf_item (shelf_id, person_id, instance_id) VALUES
  ('65000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1');
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000002', true) \g /dev/null
SELECT pg_temp.must_be('Tủ sách: người khác không thấy', NOT EXISTS (SELECT FROM engagement.shelf)
  AND NOT EXISTS (SELECT FROM engagement.shelf_item));
SELECT pg_temp.must_fail('Không lưu vào tủ của người khác', $q$
  INSERT INTO engagement.shelf_item (shelf_id, person_id, instance_id) VALUES
  ('65000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1') $q$, '42501');
SELECT set_config('app.person_id', '', true) \g /dev/null
