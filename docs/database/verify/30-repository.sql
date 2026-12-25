-- Tải tệp lên
INSERT INTO repository.upload (id, instance_id, digital_object_id, is_new, file_name, byte_size, part_size, state, version)
VALUES ('00000000-0000-0000-0000-000000000a01', '00000000-0000-0000-0000-0000000000b1',
        '00000000-0000-0000-0000-0000000000d1', false, 'a.pdf', 1, 1, 'storing', 9);
SELECT pg_temp.must_fail('Hai lượt tải lên không giữ chung một số phiên bản', $q$
  INSERT INTO repository.upload (instance_id, digital_object_id, is_new, file_name, byte_size, part_size, state, version)
  VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d1', false, 'b.pdf', 1, 1, 'storing', 9) $q$, '23505');
SELECT pg_temp.must_fail('Chưa giữ số phiên bản thì chưa được cất vào kho', $q$
  UPDATE repository.upload SET version = NULL WHERE id = '00000000-0000-0000-0000-000000000a01' $q$, '23514');

-- Nộp và duyệt luận văn (docs/13)
INSERT INTO catalog.collection (id, code, name) VALUES
  ('00000000-0000-0000-0000-000000000c01', 'thesis', '{"vi":"Luận văn"}');
SELECT pg_temp.must_fail('Không nộp được khi chưa đồng ý thoả thuận bản quyền', $q$
  INSERT INTO repository.submission (submitter_id, collection_id, metadata, state) VALUES
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000c01', '{}', 'submitted') $q$, '23514');
INSERT INTO catalog.instance (id, kind, title) VALUES
  ('00000000-0000-0000-0000-0000000000b9', 'thesis', 'Luận văn đang duyệt');
INSERT INTO repository.submission (id, submitter_id, instance_id, collection_id, metadata) VALUES
  ('00000000-0000-0000-0000-000000000e01', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-0000000000b9', '00000000-0000-0000-0000-000000000c01', '{}');
SELECT pg_temp.must_fail('Nộp rồi thì phải có giảng viên hướng dẫn', $q$
  UPDATE repository.submission SET state = 'advisor_review', licence_agreed_at = now(), submitted_at = now()
   WHERE id = '00000000-0000-0000-0000-000000000e01' $q$, '23514');
SELECT pg_temp.must_fail('Không tự làm giảng viên hướng dẫn cho mình', $q$
  UPDATE repository.submission SET advisor_id = submitter_id WHERE id = '00000000-0000-0000-0000-000000000e01' $q$, '23514');
SELECT pg_temp.must_fail('Một biểu ghi chỉ thuộc một bản nộp', $q$
  INSERT INTO repository.submission (submitter_id, instance_id, collection_id, metadata) VALUES
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000b9', '00000000-0000-0000-0000-000000000c01', '{}') $q$, '23505');
UPDATE repository.submission SET advisor_id = '00000000-0000-0000-0000-000000000002', state = 'library_review',
       licence_agreed_at = now(), submitted_at = now() WHERE id = '00000000-0000-0000-0000-000000000e01';
SELECT pg_temp.must_fail('Biểu ghi của bản nộp chưa duyệt không công khai được, kể cả từ biên mục', $q$
  UPDATE catalog.instance SET visibility = 'public', first_public_at = now() WHERE id = '00000000-0000-0000-0000-0000000000b9' $q$, 'P0001');
SELECT pg_temp.must_fail('Duyệt thì phải có quyền đọc do thủ thư đặt', $q$
  UPDATE repository.submission SET state = 'approved' WHERE id = '00000000-0000-0000-0000-000000000e01' $q$, '23514');
SELECT pg_temp.must_fail('Trả lại mà không ghi chú thì bị từ chối', $q$
  INSERT INTO repository.submission_event (submission_id, actor_id, from_state, to_state, note) VALUES
  ('00000000-0000-0000-0000-000000000e01', '00000000-0000-0000-0000-000000000002', 'library_review', 'changes_requested', ' ') $q$, '23514');
INSERT INTO repository.submission_event (submission_id, actor_id, from_state, to_state, note) VALUES
  ('00000000-0000-0000-0000-000000000e01', '00000000-0000-0000-0000-000000000002', 'library_review', 'rejected', 'Nộp nhầm');
SELECT pg_temp.must_fail('Lịch sử duyệt không sửa được', $q$
  UPDATE repository.submission_event SET note = 'khác' $q$, 'P0001');
SELECT pg_temp.must_fail('Lịch sử duyệt không xoá được', $q$
  DELETE FROM repository.submission_event $q$, 'P0001');
UPDATE repository.submission SET state = 'rejected' WHERE id = '00000000-0000-0000-0000-000000000e01';
SELECT pg_temp.must_fail('Đã từ chối thì không quay lại trạng thái khác', $q$
  UPDATE repository.submission SET state = 'library_review' WHERE id = '00000000-0000-0000-0000-000000000e01' $q$, 'P0001');
