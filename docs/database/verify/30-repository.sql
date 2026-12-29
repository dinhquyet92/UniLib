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

-- Bản dựng trang và khoá của nó (docs/dac-ta/bao-ve-noi-dung.md)
INSERT INTO repository.digital_object (id, instance_id, label) VALUES
  ('00000000-0000-0000-0000-0000000000d8', '00000000-0000-0000-0000-0000000000b1', 'Bản dựng trang');
INSERT INTO repository.file (id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status, page_count)
VALUES ('00000000-0000-0000-0000-0000000000e8', '00000000-0000-0000-0000-0000000000d8', 1, 'page_images', 'trang-1', 'image/webp', 1,
        sha256('t'), 'clean', 2);
INSERT INTO repository.page_image (file_id, page, width, height, byte_size) VALUES ('00000000-0000-0000-0000-0000000000e8', 1, 1240, 1754, 90000);
INSERT INTO repository.file_key (file_id, kek_version, nonce, wrapped)
VALUES ('00000000-0000-0000-0000-0000000000e8', 1, '\x000102030405060708090a0b', decode(repeat('ab', 48), 'hex'));
SELECT pg_temp.must_fail('Khoá đã bọc phải đúng 48 byte', $q$
  UPDATE repository.file_key SET wrapped = '\x00' WHERE file_id = '00000000-0000-0000-0000-0000000000e8' $q$, '23514');
SELECT pg_temp.must_fail('Mỗi tệp chỉ có một khoá', $q$
  INSERT INTO repository.file_key (file_id, kek_version, nonce, wrapped)
  VALUES ('00000000-0000-0000-0000-0000000000e8', 1, '\x000102030405060708090a0b', decode(repeat('cd', 48), 'hex')) $q$, '23505');
SELECT pg_temp.must_fail('Trang ảnh có kích thước dương', $q$
  INSERT INTO repository.page_image (file_id, page, width, height, byte_size) VALUES ('00000000-0000-0000-0000-0000000000e8', 2, 0, 10, 10) $q$, '23514');
SELECT pg_temp.must_fail('Không có ảnh trang cho tệp không tồn tại', $q$
  INSERT INTO repository.page_image (file_id, page, width, height, byte_size) VALUES (uuidv7(), 1, 10, 10, 10) $q$, '23503');
DELETE FROM repository.file WHERE id = '00000000-0000-0000-0000-0000000000e8';
SELECT pg_temp.must_be('Xoá tệp dựng trang thì khoá và ảnh trang đi theo',
  NOT EXISTS (SELECT FROM repository.file_key) AND NOT EXISTS (SELECT FROM repository.page_image));

-- Kiểm toàn vẹn tệp (docs/dac-ta/bao-quan-thong-ke.md, mục 3.1)
INSERT INTO repository.file (id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
VALUES ('00000000-0000-0000-0000-0000000000e7', '00000000-0000-0000-0000-0000000000d1', 7, 'original', 'fixity-1', 'application/pdf', 1,
        sha256('f'), 'clean');
SELECT pg_temp.must_be('Tệp mới chưa được kiểm, chưa có lease',
  (SELECT fixity_state = 'unchecked' AND fixity_checked_at IS NULL AND fixity_lease_until IS NULL
     FROM repository.file WHERE id = '00000000-0000-0000-0000-0000000000e7'));
SELECT pg_temp.must_fail('Trạng thái kiểm toàn vẹn chỉ nhận giá trị đã định', $q$
  UPDATE repository.file SET fixity_state = 'broken' WHERE id = '00000000-0000-0000-0000-0000000000e7' $q$, '23514');
UPDATE repository.file SET fixity_state = 'mismatch', fixity_checked_at = now(), fixity_lease_until = now() + interval '1 hour'
 WHERE id = '00000000-0000-0000-0000-0000000000e7';
SELECT pg_temp.must_be('Chỉ mục chọn lô kiểm có mặt',
  EXISTS (SELECT FROM pg_indexes WHERE schemaname = 'repository' AND indexname = 'file_fixity_due')
  AND EXISTS (SELECT FROM pg_indexes WHERE schemaname = 'repository' AND indexname = 'file_fixity_urgent'));
