-- Trợ lý AI: tài liệu nào được dùng
INSERT INTO course.course (id, code, title) VALUES ('85000000-0000-0000-0000-0000000000f1', 'AI85', '{"vi":"Học phần 85"}');
INSERT INTO course.section (id, course_id, external_id, term, valid) VALUES
  ('85000000-0000-0000-0000-0000000000f2', '85000000-0000-0000-0000-0000000000f1', 'AI85-1', 'HK1', daterange(access.today() - 10, access.today() + 10));
INSERT INTO catalog.instance (id, kind, title, visibility, first_public_at) VALUES
  ('85000000-0000-0000-0000-0000000000b1', 'thesis', 'Tài liệu 85', 'public', now());
INSERT INTO course.reading_item (course_id, instance_id, requirement, matched_by) VALUES
  ('85000000-0000-0000-0000-0000000000f1', '85000000-0000-0000-0000-0000000000b1', 'required', 'librarian');
INSERT INTO repository.digital_object (id, instance_id, label) VALUES
  ('85000000-0000-0000-0000-0000000000d1', '85000000-0000-0000-0000-0000000000b1', 'Toàn văn');
INSERT INTO repository.file (id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status) VALUES
  ('85000000-0000-0000-0000-000000000001', '85000000-0000-0000-0000-0000000000d1', 1, 'reading', '85/1', 'application/pdf', 1, sha256('a'), 'clean'),
  ('85000000-0000-0000-0000-000000000002', '85000000-0000-0000-0000-0000000000d1', 2, 'reading', '85/2', 'application/pdf', 1, sha256('b'), 'clean');
INSERT INTO repository.page_text (file_id, page, body) VALUES ('85000000-0000-0000-0000-000000000002', 1, 'Chữ của trang một');
INSERT INTO access.licence (id, name, basis, valid) VALUES
  ('85000000-0000-0000-0000-0000000000e1', 'Giấy phép 85', 'author_grant', '[2020-01-01,2099-01-01)');
INSERT INTO access.policy (digital_object_id, licence_id, level) VALUES
  ('85000000-0000-0000-0000-0000000000d1', '85000000-0000-0000-0000-0000000000e1', 'open');

CREATE FUNCTION pg_temp.eligible_85() RETURNS uuid LANGUAGE sql AS
  $$ SELECT file_id FROM assistant.eligible_object WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1' $$;
SELECT pg_temp.must_be('Mặc định không tài liệu nào được đưa vào trợ lý AI, kể cả tài liệu mở', pg_temp.eligible_85() IS NULL);
UPDATE access.licence SET allow_ai = true WHERE id = '85000000-0000-0000-0000-0000000000e1';
SELECT pg_temp.must_be('Giấy phép cho phép thì dùng bản đọc mới nhất', pg_temp.eligible_85() = '85000000-0000-0000-0000-000000000002');

-- Mỗi thay đổi một mình cũng đủ loại tài liệu ra; đổi xong trả lại như cũ.
CREATE FUNCTION pg_temp.excluded_85(label text, change text, undo text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE change;
  PERFORM pg_temp.must_be(label, pg_temp.eligible_85() IS NULL);
  EXECUTE undo;
  PERFORM pg_temp.must_be(label || ' (trả lại)', pg_temp.eligible_85() IS NOT NULL);
END $$;
SELECT pg_temp.excluded_85('Trợ lý AI: giấy phép hết hạn',
  $q$ UPDATE access.licence SET valid = daterange('2020-01-01', access.today()) WHERE id = '85000000-0000-0000-0000-0000000000e1' $q$,
  $q$ UPDATE access.licence SET valid = '[2020-01-01,2099-01-01)' WHERE id = '85000000-0000-0000-0000-0000000000e1' $q$);
SELECT pg_temp.excluded_85('Trợ lý AI: chưa hết embargo',
  $q$ UPDATE access.policy SET embargo_until = access.today() + 1 WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1' $q$,
  $q$ UPDATE access.policy SET embargo_until = access.today() WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1' $q$);
SELECT pg_temp.excluded_85('Trợ lý AI: chỉ đọc tại chỗ',
  $q$ UPDATE access.policy SET onsite_only = true WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1' $q$,
  $q$ UPDATE access.policy SET onsite_only = false WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1' $q$);
SELECT pg_temp.excluded_85('Trợ lý AI: mượn số có giới hạn người đọc',
  $q$ UPDATE access.policy SET level = 'controlled_loan' WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1' $q$,
  $q$ UPDATE access.policy SET level = 'read_online' WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1' $q$);
SELECT pg_temp.excluded_85('Trợ lý AI: ngừng cho đọc',
  $q$ UPDATE access.policy SET level = 'closed' WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1' $q$,
  $q$ UPDATE access.policy SET level = 'open' WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1' $q$);
SELECT pg_temp.excluded_85('Trợ lý AI: biểu ghi đã gỡ',
  $q$ UPDATE catalog.instance SET visibility = 'withdrawn' WHERE id = '85000000-0000-0000-0000-0000000000b1' $q$,
  $q$ UPDATE catalog.instance SET visibility = 'public' WHERE id = '85000000-0000-0000-0000-0000000000b1' $q$);
SELECT pg_temp.excluded_85('Trợ lý AI: lớp học phần đã kết thúc',
  $q$ UPDATE course.section SET valid = daterange(access.today() - 10, access.today()) WHERE id = '85000000-0000-0000-0000-0000000000f2' $q$,
  $q$ UPDATE course.section SET valid = daterange(access.today() - 10, access.today() + 10) WHERE id = '85000000-0000-0000-0000-0000000000f2' $q$);

-- Bản nộp đang duyệt: kể cả khi biểu ghi vì lý do nào đó đã ở trạng thái công khai.
INSERT INTO catalog.collection (id, code, name) VALUES ('85000000-0000-0000-0000-0000000000c1', 'lv85', '{"vi":"Luận văn 85"}');
INSERT INTO repository.submission (id, submitter_id, advisor_id, instance_id, collection_id, metadata, state, licence_agreed_at, submitted_at) VALUES
  ('85000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002',
   '85000000-0000-0000-0000-0000000000b1', '85000000-0000-0000-0000-0000000000c1', '{}', 'advisor_review', now(), now());
SELECT pg_temp.must_be('Trợ lý AI: luận văn đang duyệt không được dùng', pg_temp.eligible_85() IS NULL);
UPDATE repository.submission SET state = 'published', access = '{}', published_at = now() WHERE id = '85000000-0000-0000-0000-0000000000a1';
SELECT pg_temp.must_be('Trợ lý AI: luận văn đã công bố thì dùng được', pg_temp.eligible_85() IS NOT NULL);

INSERT INTO assistant.document (digital_object_id, file_id, model) VALUES
  ('85000000-0000-0000-0000-0000000000d1', '85000000-0000-0000-0000-000000000002', 'thu');
SELECT pg_temp.must_fail('Chưa có đủ vector thì chưa thể ở trong chỉ mục',
  $q$ UPDATE assistant.document SET indexed_at = now() WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1' $q$, '23514');
SELECT pg_temp.must_fail('Đoạn văn phải thuộc một trang có thật', $q$
  INSERT INTO assistant.chunk (digital_object_id, file_id, page, start_at, length, embedding) VALUES
  ('85000000-0000-0000-0000-0000000000d1', '85000000-0000-0000-0000-000000000002', 9, 0, 5, '{1}') $q$, '23503');
INSERT INTO assistant.chunk (digital_object_id, file_id, page, start_at, length, embedding) VALUES
  ('85000000-0000-0000-0000-0000000000d1', '85000000-0000-0000-0000-000000000002', 1, 0, 5, '{1}');
DELETE FROM repository.page_text WHERE file_id = '85000000-0000-0000-0000-000000000002';
SELECT pg_temp.must_be('Chữ của trang bị xoá thì đoạn văn mất theo',
  NOT EXISTS (SELECT FROM assistant.chunk WHERE file_id = '85000000-0000-0000-0000-000000000002'));
INSERT INTO assistant.spend_day (day, purpose, cost) VALUES ('2026-01-01', 'question', 1.5);
INSERT INTO assistant.spend_person (day, person_id, cost) VALUES ('2026-01-01', '00000000-0000-0000-0000-000000000001', 1.5);
SELECT pg_temp.must_fail('Chi tiêu không âm', $q$ UPDATE assistant.spend_day SET cost = -1 WHERE day = '2026-01-01' $q$, '23514');
INSERT INTO assistant.budget (person_daily, school_daily, index_daily) VALUES (1, 2, 3);

INSERT INTO assistant.course_off (course_id, off_by) VALUES ('85000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_fail('Mỗi học phần chỉ có một dòng tắt trợ lý AI',
  $q$ INSERT INTO assistant.course_off (course_id, off_by) VALUES ('85000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000001') $q$, '23505');
SELECT pg_temp.must_be('Tắt học phần không xoá tài liệu khỏi phần được lập chỉ mục',
  EXISTS (SELECT FROM assistant.eligible_object WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1'));
UPDATE catalog.instance SET visibility = 'staff' WHERE id = '85000000-0000-0000-0000-0000000000b1';
UPDATE repository.submission SET state = 'published' WHERE id = '85000000-0000-0000-0000-0000000000a1';
SELECT pg_temp.must_be('Gợi ý biên mục dùng được bản chưa công bố mà giấy phép cho AI',
  EXISTS (SELECT FROM assistant.licensed_object WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1')
  AND NOT EXISTS (SELECT FROM assistant.eligible_object WHERE digital_object_id = '85000000-0000-0000-0000-0000000000d1'));
UPDATE catalog.instance SET visibility = 'public' WHERE id = '85000000-0000-0000-0000-0000000000b1';
