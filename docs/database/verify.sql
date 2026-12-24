-- Kiểm tra các bất biến của schema.sql. Chạy trên CSDL trống vừa nạp lược đồ:
--   psql -v ON_ERROR_STOP=1 -f schema.sql && psql -v ON_ERROR_STOP=1 -f verify.sql
-- Toàn bộ dữ liệu thử được rollback ở cuối (riêng hai vai trò nhóm do schema.sql tạo thì ở lại cụm).
\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
BEGIN;

-- Hai trường thử. Từ đây mọi thứ chạy bằng vai trò của ứng dụng, không phải superuser.
INSERT INTO tenancy.tenant (id, slug, name, status, handle_prefix) VALUES
  ('0000000a-0000-0000-0000-000000000000', 'mau1', 'Trường mẫu 1', 'active', '20.500.99999'),
  ('0000000b-0000-0000-0000-000000000000', 'mau2', 'Trường mẫu 2', 'active', '20.500.99998');
INSERT INTO tenancy.domain (domain, tenant_id, app, is_primary, verified_at) VALUES
  ('lib.mau1.example', '0000000a-0000-0000-0000-000000000000', 'web', true, now()),
  ('lib.mau2.example', '0000000b-0000-0000-0000-000000000000', 'web', true, now()),
  ('moi.mau2.example', '0000000b-0000-0000-0000-000000000000', 'web', false, NULL);
INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES
  ('0000000a-0000-0000-0000-000000000000', 'oidc', '{"issuer":"https://idp.mau1.example"}');
SET LOCAL ROLE unilib_app;
SET LOCAL app.tenant_id = '0000000a-0000-0000-0000-000000000000';

CREATE FUNCTION pg_temp.must_fail(label text, stmt text, expected text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = expected THEN RAISE NOTICE 'OK   %', label; RETURN; END IF;
    RAISE EXCEPTION 'SAI  % - mong đợi %, nhận % (%)', label, expected, SQLSTATE, SQLERRM;
  END;
  RAISE EXCEPTION 'SAI  % - lệnh đáng lẽ phải bị từ chối', label;
END $$;

CREATE FUNCTION pg_temp.must_be(label text, ok boolean) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS TRUE THEN RAISE NOTICE 'OK   %', label;
  ELSE RAISE EXCEPTION 'SAI  %', label; END IF;
END $$;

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

INSERT INTO iam.library (id, code, name) VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'MAIN', '{"vi":"Cơ sở chính"}');
INSERT INTO iam.person (id, full_name) VALUES
  ('00000000-0000-0000-0000-000000000001', 'Bạn đọc 1'),
  ('00000000-0000-0000-0000-000000000002', 'Bạn đọc 2'),
  ('00000000-0000-0000-0000-000000000003', 'Bạn đọc 3');
INSERT INTO catalog.instance (id, kind, title) VALUES
  ('00000000-0000-0000-0000-0000000000b1', 'textbook', 'Giải tích 1');
INSERT INTO catalog.item (id, instance_id, library_id, barcode) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1',
   '00000000-0000-0000-0000-0000000000a1', 'BC0001');
INSERT INTO repository.digital_object (id, instance_id, label) VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000b1', 'Toàn văn'),
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000b1', 'Chưa có quyền');
INSERT INTO access.licence (id, name, basis, concurrent_limit, valid) VALUES
  ('00000000-0000-0000-0000-0000000000e1', 'HĐ NXB', 'publisher_contract', 2, '[2020-01-01,2099-01-01)');
INSERT INTO access.policy (digital_object_id, licence_id, level) VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', 'controlled_loan');

-- Bản in ---------------------------------------------------------------
INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-0000000000a1', now() + interval '14 days', '{}');
SELECT pg_temp.must_fail('Một cuốn không cho hai người mượn cùng lúc', $q$
  INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000002',
   '00000000-0000-0000-0000-0000000000a1', now() + interval '14 days', '{}') $q$, '23505');
SELECT pg_temp.must_fail('Không ẩn danh hoá lượt mượn chưa trả', $q$
  UPDATE circulation.loan SET person_id = NULL $q$, '23514');
SELECT pg_temp.must_fail('Trả sách không thể trước lúc mượn', $q$
  UPDATE circulation.loan SET returned_at = checked_out_at - interval '1 day' $q$, '23514');
SELECT pg_temp.must_fail('Số lần gia hạn không âm', $q$
  UPDATE circulation.loan SET renewals = -1 $q$, '23514');
SELECT pg_temp.must_fail('Đóng lượt mượn phải ghi là trả hay mất', $q$
  UPDATE circulation.loan SET returned_at = now() $q$, '23514');
SELECT pg_temp.must_fail('Luật mượn: trần phạt không nhỏ hơn mức phạt một ngày', $q$
  INSERT INTO circulation.rule (priority, max_loans, loan_days, max_renewals, fine_per_day, fine_cap)
  VALUES (1, 5, 14, 2, 5000, 1000) $q$, '23514');
INSERT INTO catalog.item (id, instance_id, library_id, barcode) VALUES
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b1',
   '00000000-0000-0000-0000-0000000000a1', 'BC0002');
SELECT pg_temp.must_fail('Cuốn đang có người mượn thì không giữ cho người đặt trước được', $q$
  INSERT INTO circulation.hold (instance_id, person_id, pickup_library, item_id, state, pickup_until) VALUES
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000002',
   '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'ready', now() + interval '3 days') $q$, 'UL202');
INSERT INTO circulation.hold (instance_id, person_id, pickup_library, item_id, state, pickup_until) VALUES
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000002',
   '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c2', 'ready', now() + interval '3 days');
SELECT pg_temp.must_fail('Cuốn đang giữ cho người đặt trước thì người khác không mượn được', $q$
  INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000003',
   '00000000-0000-0000-0000-0000000000a1', now() + interval '14 days', '{}') $q$, 'UL201');
INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000002',
   '00000000-0000-0000-0000-0000000000a1', now() + interval '14 days', '{}');
SELECT pg_temp.must_be('Chính người đặt trước mượn được cuốn đang giữ cho mình',
  (SELECT count(*) FROM circulation.loan WHERE item_id = '00000000-0000-0000-0000-0000000000c2') = 1);
UPDATE circulation.hold SET state = 'fulfilled' WHERE item_id = '00000000-0000-0000-0000-0000000000c2';
INSERT INTO circulation.ledger (person_id, loan_id, kind, amount)
  SELECT person_id, id, 'fine', 2000 FROM circulation.loan WHERE item_id = '00000000-0000-0000-0000-0000000000c2';
SELECT pg_temp.must_fail('Một lượt mượn chỉ bị phạt quá hạn một lần', $q$
  INSERT INTO circulation.ledger (person_id, loan_id, kind, amount)
  SELECT person_id, id, 'fine', 2000 FROM circulation.loan WHERE item_id = '00000000-0000-0000-0000-0000000000c2' $q$, '23505');

-- Tìm kiếm -------------------------------------------------------------
CREATE FUNCTION pg_temp.queued(change text) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE before uuid; after uuid; changed timestamptz;
BEGIN
  UPDATE catalog.instance SET updated_at = '2020-01-01' WHERE id = '00000000-0000-0000-0000-0000000000b1';
  SELECT token INTO before FROM discovery.index_queue WHERE instance_id = '00000000-0000-0000-0000-0000000000b1';
  EXECUTE change;
  SELECT token INTO after FROM discovery.index_queue WHERE instance_id = '00000000-0000-0000-0000-0000000000b1';
  SELECT updated_at INTO changed FROM catalog.instance WHERE id = '00000000-0000-0000-0000-0000000000b1';
  -- Sửa chính biểu ghi thì ứng dụng tự ghi updated_at cùng số phiên bản.
  RETURN after IS NOT NULL AND after IS DISTINCT FROM before AND (changed = now() OR change ~ 'UPDATE catalog.instance ');
END $$;
SAVEPOINT tim_kiem;
DELETE FROM discovery.index_queue;
INSERT INTO catalog.authority (id, kind, label) VALUES ('00000000-0000-0000-0000-0000000000f1', 'person', 'Tác giả');
INSERT INTO catalog.collection (id, code, name) VALUES ('00000000-0000-0000-0000-000000000c02', 'thu', '{"vi":"Thử"}');
SELECT pg_temp.must_be('Mọi thay đổi ảnh hưởng tìm kiếm đều vào hàng đợi và đổi updated_at: ' || label, pg_temp.queued(change))
  FROM (VALUES
    ('biểu ghi', $q$ UPDATE catalog.instance SET title = 'Giải tích 2' $q$),
    ('tác giả', $q$ INSERT INTO catalog.contribution (instance_id, position, authority_id, display_name)
                    VALUES ('00000000-0000-0000-0000-0000000000b1', 1, '00000000-0000-0000-0000-0000000000f1', 'Tác giả') $q$),
    ('chủ đề', $q$ INSERT INTO catalog.instance_subject (instance_id, authority_id)
                   VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1') $q$),
    ('tên kiểm soát', $q$ UPDATE catalog.authority SET label = 'Tên khác' $q$),
    ('định danh', $q$ INSERT INTO catalog.identifier (instance_id, scheme, value)
                      VALUES ('00000000-0000-0000-0000-0000000000b1', 'isbn', '9780000000002') $q$),
    ('bộ sưu tập', $q$ INSERT INTO catalog.instance_collection (instance_id, collection_id)
                       VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000c02') $q$),
    ('tệp', $q$ INSERT INTO repository.file (digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
                VALUES ('00000000-0000-0000-0000-0000000000d1', 1, 'reading', 'k', 'application/pdf', 1, sha256('x'), 'clean') $q$),
    ('quyền đọc', $q$ UPDATE access.policy SET embargo_until = '2030-01-01' $q$),
    ('giấy phép', $q$ UPDATE access.licence SET valid = '[2020-01-01,2031-01-01)' $q$),
    ('tệp số', $q$ DELETE FROM repository.digital_object WHERE label = 'Chưa có quyền' $q$)
  ) v(label, change);
SELECT pg_temp.must_be('Kiểm toàn vẹn định kỳ không làm tài liệu thành "vừa sửa"',
  NOT pg_temp.queued($q$ UPDATE repository.file SET fixity_checked_at = now() $q$));
SELECT pg_temp.must_be('Khoảng đọc được là giao của giấy phép và ngày hết embargo, mượn số là loại hạn chế',
  (SELECT access = 'restricted' AND ready = '[2030-01-01,2031-01-01)' FROM access.online_object));
UPDATE access.policy SET level = 'open';
SELECT pg_temp.must_be('Tài liệu mở được nhận ra', (SELECT access = 'open' FROM access.online_object));
UPDATE repository.file SET scan_status = 'infected';
SELECT pg_temp.must_be('Tệp chưa sạch virus thì không coi là đọc được', NOT EXISTS (SELECT FROM access.online_object));
UPDATE repository.file SET scan_status = 'clean';
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Trường 2 không thấy tài liệu số hay hàng đợi của trường 1',
  NOT EXISTS (SELECT FROM access.online_object) AND NOT EXISTS (SELECT FROM discovery.index_queue));
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
ROLLBACK TO tim_kiem;

-- Mượn số --------------------------------------------------------------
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

-- Trình đọc ---------------------------------------------------------------
INSERT INTO repository.file (digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
VALUES ('00000000-0000-0000-0000-0000000000d1', 1, 'original', 'goc', 'application/pdf', 1, sha256('x'), 'clean');
SELECT pg_temp.must_be('Chỉ có bản gốc thì chưa coi là đọc online được', NOT EXISTS (SELECT FROM access.online_object));
SELECT pg_temp.must_be('Trang đang đọc dở: chỉ chủ nhân thấy và ghi được', pg_temp.positions());
INSERT INTO access.read_session (digital_object_id, file_id, person_id, onsite, ticket_hash, ticket_expires_at) VALUES
  ('00000000-0000-0000-0000-0000000000d1', uuidv7(), '00000000-0000-0000-0000-000000000001', false, sha256('ve'), now());

-- Toàn văn (docs/16) -------------------------------------------------------------
INSERT INTO repository.digital_object (id, instance_id, label) VALUES
  ('00000000-0000-0000-0000-0000000000d9', '00000000-0000-0000-0000-0000000000b1', 'Bản quét');
INSERT INTO repository.file (id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status, processing)
VALUES ('00000000-0000-0000-0000-0000000000e9', '00000000-0000-0000-0000-0000000000d9', 1, 'reading', 'quet-1', 'application/pdf', 1,
        sha256('q'), 'clean', '{"removed": {}, "ocr": {"tried": 2, "recognised": 2, "skipped": 0}, "ocrProblem": null}');
DELETE FROM discovery.page_queue;
INSERT INTO repository.page_text (file_id, page, body) VALUES
  ('00000000-0000-0000-0000-0000000000e9', 1, 'đồng bằng sông Cửu Long'), ('00000000-0000-0000-0000-0000000000e9', 2, 'tỉnh Đồng Tháp');
SELECT pg_temp.must_be('Ghi chữ của một tệp nhiều trang: hàng đợi chỉ mục trang có đúng một dòng',
  (SELECT count(*) FROM discovery.page_queue WHERE file_id = '00000000-0000-0000-0000-0000000000e9') = 1);
SELECT pg_temp.must_fail('Không lưu trang chữ rỗng', $q$
  INSERT INTO repository.page_text (file_id, page, body) VALUES ('00000000-0000-0000-0000-0000000000e9', 3, '') $q$, '23514');
SELECT pg_temp.must_fail('Không lưu chữ cho tệp không có', $q$
  INSERT INTO repository.page_text (file_id, page, body) VALUES (uuidv7(), 1, 'x') $q$, '23503');
DELETE FROM discovery.page_queue;
DELETE FROM repository.page_text WHERE page = 2;
SELECT pg_temp.must_be('Xoá chữ (có phiên bản mới) cũng báo chỉ mục trang', EXISTS (SELECT FROM discovery.page_queue));
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Trường 2 không thấy chữ hay hàng đợi chỉ mục trang của trường 1',
  NOT EXISTS (SELECT FROM repository.page_text) AND NOT EXISTS (SELECT FROM discovery.page_queue));
SELECT pg_temp.must_fail('Trường 2 không ghi được chữ vào tệp của trường 1', $q$
  INSERT INTO repository.page_text (file_id, page, body) VALUES ('00000000-0000-0000-0000-0000000000e9', 5, 'x') $q$, '23503');
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null

-- Tải tệp lên --------------------------------------------------------------
INSERT INTO repository.upload (id, instance_id, digital_object_id, is_new, file_name, byte_size, part_size, state, version)
VALUES ('00000000-0000-0000-0000-000000000a01', '00000000-0000-0000-0000-0000000000b1',
        '00000000-0000-0000-0000-0000000000d1', false, 'a.pdf', 1, 1, 'storing', 9);
SELECT pg_temp.must_fail('Hai lượt tải lên không giữ chung một số phiên bản', $q$
  INSERT INTO repository.upload (instance_id, digital_object_id, is_new, file_name, byte_size, part_size, state, version)
  VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d1', false, 'b.pdf', 1, 1, 'storing', 9) $q$, '23505');
SELECT pg_temp.must_fail('Chưa giữ số phiên bản thì chưa được cất vào kho', $q$
  UPDATE repository.upload SET version = NULL WHERE id = '00000000-0000-0000-0000-000000000a01' $q$, '23514');

-- Nộp tài liệu ----------------------------------------------------------
INSERT INTO catalog.collection (id, code, name) VALUES
  ('00000000-0000-0000-0000-000000000c01', 'thesis', '{"vi":"Luận văn"}');
SELECT pg_temp.must_fail('Không nộp được khi chưa đồng ý thoả thuận bản quyền', $q$
  INSERT INTO repository.submission (submitter_id, collection_id, metadata, state) VALUES
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000c01', '{}', 'submitted') $q$, '23514');
-- Nộp và duyệt luận văn (docs/13)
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

-- Công bố và liên thông ----------------------------------------------------
SELECT pg_temp.must_be('Biểu ghi mới không tự công khai',
  (SELECT visibility FROM catalog.instance WHERE id = '00000000-0000-0000-0000-0000000000b1') = 'staff');
SELECT pg_temp.must_fail('Công bố phải ghi thời điểm, để khi gỡ báo được cho bên thu thập', $q$
  UPDATE catalog.instance SET visibility = 'public' $q$, '23514');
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
  (SELECT array_agg(id) FROM catalog.instance WHERE first_public_at IS NOT NULL)
  = ARRAY['00000000-0000-0000-0000-0000000000b1']::uuid[]);

-- Biên mục ----------------------------------------------------------------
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

-- Phòng -----------------------------------------------------------------
INSERT INTO space.room (id, library_id, name, capacity) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000a1', 'P.201', 6);
INSERT INTO space.booking (room_id, person_id, slot) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000001',
   '[2027-01-05 08:00+07,2027-01-05 10:00+07)');
SELECT pg_temp.must_fail('Không đặt chồng giờ cùng phòng', $q$
  INSERT INTO space.booking (room_id, person_id, slot) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000002',
   '[2027-01-05 09:00+07,2027-01-05 11:00+07)') $q$, '23P01');
INSERT INTO space.booking (room_id, person_id, slot) VALUES      -- nối tiếp thì được
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000002',
   '[2027-01-05 10:00+07,2027-01-05 11:00+07)');

-- Sổ chỉ thêm -------------------------------------------------------------
INSERT INTO platform.audit_log (actor_kind, action, resource) VALUES ('system', 'test', 'x');
SELECT pg_temp.must_fail('Nhật ký kiểm toán không sửa được',
  'UPDATE platform.audit_log SET action = ''y''', 'P0001');
INSERT INTO circulation.ledger (person_id, kind, amount) VALUES
  ('00000000-0000-0000-0000-000000000001', 'fine', 5000);
SELECT pg_temp.must_fail('Sổ phí phạt không xoá được', 'DELETE FROM circulation.ledger', 'P0001');
SELECT pg_temp.must_fail('Khoản thanh toán không được ghi dương', $q$
  INSERT INTO circulation.ledger (person_id, kind, amount) VALUES
  ('00000000-0000-0000-0000-000000000001', 'payment', 5000) $q$, '23514');

-- Ghi chú riêng tư --------------------------------------------------------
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

-- Thương hiệu ------------------------------------------------------------
CREATE FUNCTION pg_temp.new_brand(v int, p text, a text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO platform.brand (version, school_name, library_name, primary_color, accent_color)
  VALUES (v, '{"vi":"Trường"}', '{"vi":"Thư viện"}', p, a) $$;
CREATE FUNCTION pg_temp.publish(v int) RETURNS void LANGUAGE sql AS $$
  UPDATE platform.brand SET status = 'archived' WHERE status = 'published';
  UPDATE platform.brand SET status = 'published', published_at = now() WHERE version = v $$;
SELECT pg_temp.must_be('Hàm tương phản đúng với hai mốc chuẩn (21 và 4,54)',
  round(platform.contrast('#000000', '#ffffff')::numeric, 2) = 21.00 AND
  round(platform.contrast('#767676', '#ffffff')::numeric, 2) = 4.54);
DO $$ BEGIN
  PERFORM pg_temp.new_brand(1, '#6b1426', '#e8c987'); PERFORM pg_temp.publish(1);
  PERFORM pg_temp.new_brand(2, '#f5d76e', '#e8c987');
END $$;
SELECT pg_temp.must_fail('Màu chính quá nhạt không công bố được', 'SELECT pg_temp.publish(2)', '23514');
SELECT pg_temp.must_be('Công bố hỏng thì bản cũ vẫn dùng',
  (SELECT version FROM platform.brand WHERE status = 'published') = 1);
SELECT pg_temp.must_fail('Mỗi trường một bản nháp',
  $q$ SELECT pg_temp.new_brand(3, '#123a63', '#e8c987') $q$, '23505');
DO $$ BEGIN
  UPDATE platform.brand SET primary_color = '#123a63' WHERE version = 2; PERFORM pg_temp.publish(2);
END $$;
SELECT pg_temp.must_fail('Mỗi trường một bản đang dùng',
  $q$ UPDATE platform.brand SET status = 'published' WHERE version = 1 $q$, '23505');
SELECT pg_temp.must_fail('Bản đã công bố không sửa được',
  $q$ UPDATE platform.brand SET accent_color = '#ffffff' WHERE version = 2 $q$, 'P0001');
DO $$ BEGIN PERFORM pg_temp.publish(1); END $$;
SELECT pg_temp.must_be('Quay lại được bản cũ',
  (SELECT primary_color FROM platform.brand WHERE status = 'published') = '#6b1426');
SELECT pg_temp.must_fail('Mã màu lạ bị từ chối (chống chèn CSS)',
  $q$ SELECT pg_temp.new_brand(9, 'red;}body{', '#e8c987') $q$, '23514');

-- Học liệu theo học phần (docs/15) -----------------------------------------
INSERT INTO course.course (id, code, title) VALUES
  ('00000000-0000-0000-0000-0000000000f1', 'MAT101', '{"vi":"Giải tích 1"}');
INSERT INTO catalog.instance (id, kind, title) VALUES
  ('00000000-0000-0000-0000-0000000000b7', 'book', 'Bài tập giải tích'),
  ('00000000-0000-0000-0000-0000000000b8', 'book', 'Bài tập giải tích, bản khác');
INSERT INTO course.reading_item (course_id, instance_id, requirement, matched_by) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000b1', 'textbook', 'isbn');
INSERT INTO course.reading_item (course_id, requirement, citation, citation_key, suggested_id) VALUES
  ('00000000-0000-0000-0000-0000000000f1', 'required', '{"title":"Bai tap giai tich"}', 'k1', '00000000-0000-0000-0000-0000000000b8');
SELECT pg_temp.must_fail('Dòng học liệu không có biểu ghi thì phải có nguyên văn đề cương',
  $q$ INSERT INTO course.reading_item (course_id, requirement) VALUES ('00000000-0000-0000-0000-0000000000f1', 'required') $q$, '23514');
SELECT pg_temp.must_fail('Đã gắn biểu ghi thì không còn gợi ý',
  $q$ UPDATE course.reading_item SET instance_id = '00000000-0000-0000-0000-0000000000b7', matched_by = 'librarian' WHERE citation_key = 'k1' $q$, '23514');
SELECT pg_temp.must_fail('Gắn biểu ghi thì phải ghi ai gắn',
  $q$ UPDATE course.reading_item SET instance_id = '00000000-0000-0000-0000-0000000000b7', suggested_id = NULL WHERE citation_key = 'k1' $q$, '23514');
SELECT pg_temp.must_fail('Nhập lại cùng dòng đề cương không sinh dòng thứ hai',
  $q$ INSERT INTO course.reading_item (course_id, requirement, citation, citation_key)
      VALUES ('00000000-0000-0000-0000-0000000000f1', 'required', '{"title":"x"}', 'k1') $q$, '23505');
SELECT pg_temp.must_fail('Một biểu ghi chỉ một lần trong danh mục của một học phần',
  $q$ INSERT INTO course.reading_item (course_id, instance_id, requirement, matched_by)
      VALUES ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000b1', 'recommended', 'librarian') $q$, '23505');
SELECT pg_temp.must_fail('Nguyên văn đề cương phải có nhan đề',
  $q$ INSERT INTO course.reading_item (course_id, requirement, citation, citation_key)
      VALUES ('00000000-0000-0000-0000-0000000000f1', 'required', '{"year":2020}', 'k2') $q$, '23514');
SELECT pg_temp.must_fail('Lần nhập tệp phải ghi ai nhập và tên tệp',
  $q$ INSERT INTO course.feed_import (kind, source) VALUES ('readings', 'csv') $q$, '23514');
SELECT pg_temp.must_fail('Biểu ghi đang có trong học phần thì không xoá được',
  $q$ DELETE FROM catalog.instance WHERE id = '00000000-0000-0000-0000-0000000000b1' $q$, '23503');
DELETE FROM catalog.instance WHERE id = '00000000-0000-0000-0000-0000000000b8';
SELECT pg_temp.must_be('Xoá biểu ghi đang được gợi ý chỉ bỏ gợi ý, giữ dòng đề cương',
  (SELECT suggested_id IS NULL AND citation->>'title' = 'Bai tap giai tich' FROM course.reading_item WHERE citation_key = 'k1'));

-- Ranh giới giữa các trường ---------------------------------------------------
-- Đếm dòng ở MỌI bảng nghiệp vụ theo quyền và ngữ cảnh của người gọi.
CREATE FUNCTION pg_temp.visible() RETURNS TABLE (tbl text, n bigint) LANGUAGE plpgsql AS $$
BEGIN
  FOR tbl IN SELECT c.oid::regclass::text FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
              WHERE c.relkind IN ('r','p') AND s.nspname IN ('iam','catalog','repository','access',
                    'circulation','course','space','engagement','platform') LOOP
    EXECUTE format('SELECT count(*) FROM %s', tbl) INTO n; RETURN NEXT;
  END LOOP;
END $$;
SELECT pg_temp.must_be('Hai số handle liên tiếp của trường 1 là 1 và 2',
  catalog.next_handle_suffix() = 1 AND catalog.next_handle_suffix() = 2);
CREATE TEMP TABLE count_a AS SELECT * FROM pg_temp.visible();
SELECT pg_temp.must_be('Trường 1 có dữ liệu thử ở ít nhất 15 bảng',
  (SELECT count(*) FROM count_a WHERE n > 0) >= 15);

SET LOCAL app.tenant_id = '';
SELECT pg_temp.must_be('Quên đặt trường: mọi bảng trả 0 dòng',
  (SELECT sum(n) FROM pg_temp.visible()) = 0);
SELECT pg_temp.must_fail('Quên đặt trường: không ghi được',
  $q$ INSERT INTO iam.person (full_name) VALUES ('x') $q$, '42501');

SET LOCAL app.tenant_id = '0000000b-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Trường 2 không thấy dòng nào của trường 1, ở mọi bảng',
  (SELECT sum(n) FROM pg_temp.visible()) = 0);
SELECT pg_temp.must_fail('Trường 2 không ghi được dòng mang mã trường 1', $q$
  INSERT INTO iam.person (tenant_id, full_name)
  VALUES ('0000000a-0000-0000-0000-000000000000', 'x') $q$, '42501');
INSERT INTO iam.library (id, code, name) VALUES
  ('00000000-0000-0000-0000-0000000000a2', 'MAIN', '{"vi":"Cơ sở chính"}');
INSERT INTO iam.person (id, full_name) VALUES ('00000000-0000-0000-0000-000000000004', 'Bạn đọc trường 2');
INSERT INTO catalog.instance (id, kind, title) VALUES ('00000000-0000-0000-0000-0000000000b3', 'book', 'Sách trường 2');
SELECT pg_temp.must_fail('Trường 2 không mượn được cuốn của trường 1 dù biết đúng id', $q$
  INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000004',
   '00000000-0000-0000-0000-0000000000a2', now() + interval '1 day', '{}') $q$, '23503');
SELECT pg_temp.must_fail('Trường 2 không mượn được tài liệu số của trường 1', $q$
  SELECT access.borrow_digital('00000000-0000-0000-0000-0000000000d1',
    '00000000-0000-0000-0000-000000000004', interval '7 days') $q$, 'P0001');
SELECT pg_temp.must_fail('Không chuyển được dòng sang trường khác', $q$
  UPDATE iam.person SET tenant_id = '0000000a-0000-0000-0000-000000000000' $q$, '42501');
INSERT INTO catalog.item (instance_id, library_id, barcode) VALUES
  ('00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000a2', 'BC0001');
SELECT pg_temp.must_be('Hai trường dùng trùng mã vạch được, handle đếm riêng',
  (SELECT count(*) FROM catalog.item WHERE barcode = 'BC0001') = 1 AND catalog.next_handle_suffix() = 1);
SELECT pg_temp.must_be('Trường 2 không đọc được cấu hình đăng nhập của trường 1',
  (SELECT count(*) FROM tenancy.my_integration) = 0 AND (SELECT slug FROM tenancy.my_tenant) = 'mau2');
SELECT pg_temp.must_fail('Ứng dụng không đọc thẳng được danh bạ trường',
  'SELECT * FROM tenancy.tenant', '42501');
SELECT pg_temp.must_fail('Ứng dụng không tắt được RLS trên bảng',
  'ALTER TABLE iam.person DISABLE ROW LEVEL SECURITY', '42501');
SET LOCAL row_security = off;
SELECT pg_temp.must_fail('Tắt row_security thì truy vấn báo lỗi, không trả dữ liệu',
  'SELECT count(*) FROM iam.person', '42501');
SET LOCAL row_security = on;
SELECT pg_temp.must_be('Tên miền dẫn đúng trường, tên miền chưa xác minh thì không',
  (SELECT slug FROM tenancy.resolve('LIB.mau2.example')) = 'mau2'
  AND NOT EXISTS (SELECT FROM tenancy.resolve('moi.mau2.example')));

RESET ROLE;
SET LOCAL ROLE unilib_platform;
SELECT pg_temp.must_fail('Người vận hành không đọc được bạn đọc', 'SELECT * FROM iam.person', '42501');
UPDATE tenancy.tenant SET status = 'suspended' WHERE slug = 'mau2';
SELECT pg_temp.must_fail('Không đổi được slug',
  $q$ UPDATE tenancy.tenant SET slug = 'khac' WHERE slug = 'mau1' $q$, 'P0001');
SELECT pg_temp.must_fail('Người vận hành không đổi được máy chủ đăng nhập của trường để giả làm thủ thư', $q$
  UPDATE tenancy.integration SET config = '{"issuer":"https://gia.example"}' $q$, '42501');
RESET ROLE;
SELECT pg_temp.must_fail('Không lưu được mật khẩu trong cấu hình', $q$
  INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES
  ('0000000b-0000-0000-0000-000000000000', 'oidc', '{"client_secret":"x"}') $q$, '23514');
SELECT pg_temp.must_fail('Không lưu được mật khẩu lồng trong cấu hình', $q$
  INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES
  ('0000000b-0000-0000-0000-000000000000', 'lms', '{"auth":{"basic":[{"password":"x"}]}}') $q$, '23514');
SELECT pg_temp.must_be('Người vận hành chỉ chạm được danh bạ trường và tên miền, không bảng hay hàm nào khác',
  (SELECT array_agg(c.oid::regclass::text ORDER BY c.relname) = ARRAY['tenancy.domain', 'tenancy.tenant']
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r','p','v','m') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND (has_table_privilege('unilib_platform', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
        OR has_any_column_privilege('unilib_platform', c.oid, 'SELECT, INSERT, UPDATE')))
  AND NOT EXISTS (SELECT FROM pg_proc p WHERE p.prosecdef AND p.pronamespace IN ('tenancy'::regnamespace, 'platform'::regnamespace)
                     AND has_function_privilege('unilib_platform', p.oid, 'EXECUTE'))
  AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = 'unilib_platform'::regrole));
SELECT pg_temp.must_be('Trường tạm dừng không được phục vụ',
  NOT EXISTS (SELECT FROM tenancy.resolve('lib.mau2.example')));

SELECT pg_temp.must_be('Không bảng nào thiếu bảo vệ',
  NOT EXISTS (SELECT FROM tenancy.unprotected_table));
SELECT pg_temp.must_be('Không view nghiệp vụ nào chạy bằng quyền chủ sở hữu, tức bỏ qua RLS',
  NOT EXISTS (SELECT FROM tenancy.unsafe_view));
SELECT pg_temp.must_be('Vai trò ứng dụng không bỏ qua được RLS và không sở hữu bảng nào',
  (SELECT NOT rolsuper AND NOT rolbypassrls FROM pg_roles WHERE rolname = 'unilib_app')
  AND NOT EXISTS (SELECT FROM pg_class WHERE relowner = 'unilib_app'::regrole AND relpersistence = 'p'));
SELECT pg_temp.must_be('Mọi khoá ngoại giữa các bảng nghiệp vụ đều kèm mã trường',
  NOT EXISTS (SELECT FROM pg_constraint f WHERE f.contype = 'f'
    AND f.confrelid <> 'tenancy.tenant'::regclass AND f.conparentid = 0
    AND NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = f.conrelid
                     AND a.attname = 'tenant_id' AND a.attnum = ANY (f.conkey))));
SELECT pg_temp.must_be('Mọi chỉ mục duy nhất đều kèm mã trường, nên không dò được dữ liệu trường khác',
  NOT EXISTS (SELECT FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_namespace s ON s.oid = c.relnamespace
    WHERE i.indisunique AND s.nspname !~ '^pg_' AND s.nspname NOT IN ('tenancy','information_schema')
    AND NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid
                     AND a.attname = 'tenant_id' AND a.attnum = i.indkey[0])));
CREATE TABLE platform.quen_bao_ve (tenant_id uuid, x int);
SELECT pg_temp.must_be('Bảng mới quên bảo vệ bị phát hiện',
  (SELECT count(*) FROM tenancy.unprotected_table) = 1);
SELECT tenancy.protect_all() \g /dev/null
CREATE POLICY noi_long ON iam.person USING (true);
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SET LOCAL ROLE unilib_app;
SELECT pg_temp.must_be('Policy thêm sau có lỏng tới đâu cũng không vượt được ranh giới',
  (SELECT count(*) FROM iam.person) = 1);
RESET ROLE;

-- Quản trị trường đổi cấu hình đăng nhập (docs/18, mục 18.4) --------------------------------------
INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES
  ('0000000b-0000-0000-0000-000000000000', 'oidc', '{"issuer":"https://idp.mau2.example","web_client_id":"w2","code_claim":"c"}');
SET LOCAL ROLE unilib_app;
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_fail('Cấu hình đăng nhập: khoá lạ bị từ chối', $q$ SELECT tenancy.set_login_config(
  '{"issuer":"https://idp.mau1.example"}', '{"issuer":"https://x.example","web_client_id":"w","code_claim":"c","client_secret":"x"}') $q$, '22023');
SELECT pg_temp.must_fail('Cấu hình đăng nhập: có ứng dụng quản trị thì phải khai bước hai', $q$ SELECT tenancy.set_login_config(
  '{"issuer":"https://idp.mau1.example"}', '{"issuer":"https://x.example","web_client_id":"w","code_claim":"c","admin_client_id":"a"}') $q$, '22023');
SELECT pg_temp.must_fail('Cấu hình đăng nhập: người khác vừa sửa thì không ghi đè', $q$ SELECT tenancy.set_login_config(
  '{"issuer":"https://cu.example"}', '{"issuer":"https://x.example","web_client_id":"w","code_claim":"c"}') $q$, 'P0001');
SELECT tenancy.set_login_config('{"issuer":"https://idp.mau1.example"}',
  '{"issuer":"https://moi.mau1.example","web_client_id":"w1","code_claim":"ma_sv","admin_client_id":"a1","second_factors":["totp"]}') \g /dev/null
SELECT pg_temp.must_be('Cấu hình đăng nhập: chỉ đổi dòng của trường đang đặt',
  (SELECT config->>'issuer' FROM tenancy.my_integration WHERE kind = 'oidc') = 'https://moi.mau1.example');
SELECT set_config('app.tenant_id', '', true) \g /dev/null
SELECT pg_temp.must_fail('Cấu hình đăng nhập: chưa đặt trường thì không đổi được gì', $q$ SELECT tenancy.set_login_config(
  '{"issuer":"https://idp.mau2.example","web_client_id":"w2","code_claim":"c"}', '{"issuer":"https://x.example","web_client_id":"w","code_claim":"c"}') $q$, 'P0001');
RESET ROLE;
SELECT pg_temp.must_be('Cấu hình đăng nhập của trường 2 còn nguyên',
  (SELECT config->>'issuer' FROM tenancy.integration WHERE tenant_id = '0000000b-0000-0000-0000-000000000000') = 'https://idp.mau2.example');
SET LOCAL ROLE unilib_platform;
SELECT pg_temp.must_fail('Người vận hành nền tảng không đổi được cấu hình đăng nhập', $q$ SELECT tenancy.set_login_config('{}', '{}') $q$, '42501');
RESET ROLE;

-- Tài khoản chưa khớp (docs/18, mục 18.3) ---------------------------------------------------------
SET LOCAL ROLE unilib_app;
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
INSERT INTO iam.account_mismatch (idp_subject, code, kind) VALUES ('sub-x', 'SV-X', 'not_found');
SELECT pg_temp.must_fail('Mỗi tài khoản đăng nhập chỉ có một dòng đang chờ', $q$
  INSERT INTO iam.account_mismatch (idp_subject, code, kind) VALUES ('sub-x', 'SV-Y', 'conflict') $q$, '23505');
SELECT pg_temp.must_fail('Đã xử lý thì phải có thời điểm, và ngược lại', $q$
  UPDATE iam.account_mismatch SET resolution = 'dismissed' WHERE idp_subject = 'sub-x' $q$, '23514');
UPDATE iam.account_mismatch SET resolution = 'dismissed', resolved_at = now() WHERE idp_subject = 'sub-x';
INSERT INTO iam.account_mismatch (idp_subject, code, kind) VALUES ('sub-x', 'SV-X', 'not_found');
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Đóng dòng cũ thì mở được dòng mới; trường khác không thấy',
  (SELECT count(*) FROM iam.account_mismatch) = 0);
RESET ROLE;
SELECT pg_temp.must_be('Có hai dòng của tài khoản đó ở trường 1, một đã đóng',
  (SELECT count(*) FILTER (WHERE resolved_at IS NULL) = 1 AND count(*) = 2 FROM iam.account_mismatch WHERE idp_subject = 'sub-x'));

-- Nhật ký kiểm toán: phân vùng theo tháng -----------------------------------------------------
SELECT pg_temp.must_be('Nhật ký có chỗ ghi cho tháng này và 3 tháng tới', platform.audit_months_ahead() = 3);
-- Giả làm lúc sắp hết chỗ: gỡ hai tháng cuối.
CREATE FUNCTION pg_temp.audit_part(i int) RETURNS text LANGUAGE sql AS $$
  SELECT 'platform.audit_log_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => i), 'YYYYMM') $$;
CREATE FUNCTION pg_temp.drop_audit_parts() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE 'DROP TABLE ' || pg_temp.audit_part(2);
  EXECUTE 'DROP TABLE ' || pg_temp.audit_part(3);
END $$;
CREATE FUNCTION pg_temp.audit_bounds() RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('timezone', 'UTC', true);
  RETURN (SELECT string_agg(pg_get_expr(c.relpartbound, c.oid), ' ' ORDER BY c.relname) FROM pg_class c
           JOIN pg_inherits i ON i.inhrelid = c.oid WHERE i.inhparent = 'platform.audit_log'::regclass);
END $$;
CREATE TEMP TABLE bounds AS SELECT pg_temp.audit_bounds() AS before;
SELECT pg_temp.drop_audit_parts() \g /dev/null
SELECT pg_temp.must_be('Đếm đúng số tháng còn lại khi thiếu phân vùng', platform.audit_months_ahead() = 1);
SELECT pg_temp.must_fail('Hết phân vùng thì không ghi được nhật ký (nên worker phải tạo trước)', $q$
  INSERT INTO platform.audit_log (tenant_id, at, actor_kind, action, resource)
  VALUES ('0000000b-0000-0000-0000-000000000000', now() + interval '2 months', 'system', 'x', 'x') $q$, '23514');
SET LOCAL ROLE unilib_app;
SELECT pg_temp.must_fail('Tài khoản API không tạo được phân vùng', 'SELECT platform.ensure_audit_partitions()', '42501');
SET LOCAL ROLE unilib_worker;
SET LOCAL timezone = 'Pacific/Kiritimati';   -- UTC+14
SELECT platform.ensure_audit_partitions() \g /dev/null
RESET ROLE;
SELECT pg_temp.must_be('Worker tạo lại đủ, ranh giới tháng y như cũ dù kết nối dùng múi giờ khác',
  platform.audit_months_ahead() = 3 AND pg_temp.audit_bounds() = (SELECT before FROM bounds));
SELECT pg_temp.must_be('Phân vùng mới được bảo vệ RLS, chỉ thêm và có đủ chỉ mục như phân vùng cũ',
  NOT EXISTS (SELECT FROM tenancy.unprotected_table)
  AND (SELECT count(*) = 4 AND count(DISTINCT (triggers, indexes, fks, policies)) = 1 AND min(triggers) > 0 AND min(indexes) = 2
              AND min(fks) = 1 AND min(policies) = 2 FROM (
    SELECT (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = i.inhrelid AND t.tgname = 'audit_append_only') AS triggers,
           (SELECT count(*) FROM pg_index x WHERE x.indrelid = i.inhrelid) AS indexes,
           (SELECT count(*) FROM pg_constraint f WHERE f.conrelid = i.inhrelid AND f.contype = 'f') AS fks,
           (SELECT count(*) FROM pg_policy p WHERE p.polrelid = i.inhrelid) AS policies
      FROM pg_inherits i WHERE i.inhparent = 'platform.audit_log'::regclass) x));

-- Gỡ phân vùng quá 24 tháng. Giả làm hệ thống đã chạy lâu: thêm phân vùng của 26 và 24 tháng trước.
CREATE FUNCTION pg_temp.old_part(i int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE m timestamp := date_trunc('month', now() AT TIME ZONE 'UTC') - make_interval(months => i);
BEGIN
  EXECUTE format('CREATE TABLE platform.%I (LIKE platform.audit_log INCLUDING ALL)', 'audit_log_' || to_char(m, 'YYYYMM'));
  EXECUTE format('ALTER TABLE platform.audit_log ATTACH PARTITION platform.%I FOR VALUES FROM (%L) TO (%L)',
                 'audit_log_' || to_char(m, 'YYYYMM'), to_char(m, 'YYYY-MM-DD "00:00+00"'),
                 to_char(m + interval '1 month', 'YYYY-MM-DD "00:00+00"'));
END $$;
SELECT pg_temp.old_part(26), pg_temp.old_part(25), pg_temp.old_part(24) \g /dev/null
SELECT tenancy.protect_all() \g /dev/null
INSERT INTO platform.audit_log (tenant_id, at, actor_kind, action, resource) VALUES
  ('0000000a-0000-0000-0000-000000000000', now() - interval '26 months', 'system', 'cu', 'x'),
  ('0000000a-0000-0000-0000-000000000000', date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '24 months', 'system', 'vua', 'x');
SET LOCAL ROLE unilib_app;
SELECT pg_temp.must_fail('Tài khoản API không gỡ được phân vùng nhật ký', 'SELECT platform.drop_expired_audit_partitions()', '42501');
SET LOCAL ROLE unilib_worker;
SET LOCAL timezone = 'Pacific/Kiritimati';
SELECT pg_temp.must_be('Worker gỡ đúng hai phân vùng quá 24 tháng, giữ tháng vừa tròn 24 tháng',
  platform.drop_expired_audit_partitions() = 2);
RESET ROLE;
RESET timezone;
SELECT pg_temp.must_be('Còn tháng vừa tròn 24 tháng và dòng của nó; dòng 26 tháng trước đã đi cùng phân vùng',
  to_regclass('platform.audit_log_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '24 months', 'YYYYMM')) IS NOT NULL
  AND to_regclass('platform.audit_log_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '25 months', 'YYYYMM')) IS NULL
  AND (SELECT array_agg(action) FROM platform.audit_log WHERE action IN ('cu','vua')) = ARRAY['vua']);
SET LOCAL ROLE unilib_worker;
SELECT pg_temp.must_be('Gọi lại không gỡ thêm gì', platform.drop_expired_audit_partitions() = 0);
RESET ROLE;

-- Khoa, bộ sưu tập (docs/17) -----------------------------------------------
CREATE TEMP TABLE tenant_before AS SELECT current_setting('app.tenant_id') AS id;
SET LOCAL ROLE unilib_app;
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
INSERT INTO iam.org_unit (code, name) VALUES ('CNTT', '{"vi":"Khoa Công nghệ thông tin"}');
INSERT INTO catalog.collection (id, code, name) VALUES
  ('00000000-0000-0000-0000-0000000000c1', 'goc', '{"vi":"Gốc"}'),
  ('00000000-0000-0000-0000-0000000000c2', 'con', '{"vi":"Con"}');
UPDATE catalog.collection SET parent_id = '00000000-0000-0000-0000-0000000000c1' WHERE id = '00000000-0000-0000-0000-0000000000c2';
SELECT pg_temp.must_fail('Bộ sưu tập không là cha của chính nó, kể cả qua bộ con', $q$
  UPDATE catalog.collection SET parent_id = '00000000-0000-0000-0000-0000000000c2'
   WHERE id = '00000000-0000-0000-0000-0000000000c1' $q$, '23514');
SELECT pg_temp.must_fail('Mã khoa không đổi được sau khi tạo',
  $q$ UPDATE iam.org_unit SET code = 'IT' WHERE code = 'CNTT' $q$, 'P0001');
SELECT pg_temp.must_fail('Mã khoa chỉ gồm chữ không dấu, số, chấm, gạch',
  $q$ INSERT INTO iam.org_unit (code, name) VALUES ('Công nghệ', '{"vi":"x"}') $q$, '23514');
SELECT pg_temp.must_fail('Khoa phải có tên tiếng Việt',
  $q$ INSERT INTO iam.org_unit (code, name) VALUES ('KT', '{"en":"Economics"}') $q$, '23514');
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Trường 2 không thấy khoa của trường 1', NOT EXISTS (SELECT FROM iam.org_unit));
SELECT pg_temp.must_fail('Tài liệu trường 2 không gắn được khoa chỉ có ở trường 1', $q$
  INSERT INTO catalog.instance (kind, title, org_unit) VALUES ('book', 'x', 'CNTT') $q$, '23503');
INSERT INTO iam.org_unit (code, name) VALUES ('CNTT', '{"vi":"Khoa CNTT của trường 2"}');
SELECT pg_temp.must_be('Hai trường dùng trùng mã khoa được', (SELECT count(*) FROM iam.org_unit) = 1);
RESET ROLE;
SELECT set_config('app.tenant_id', id, true) FROM tenant_before \g /dev/null

-- Quyền của worker và các hàm chạy bằng quyền chủ sở hữu -------------------------------------------
SET LOCAL ROLE unilib_app;
SELECT pg_temp.must_fail('Tài khoản API không liệt kê được các trường', 'SELECT * FROM tenancy.active_tenants()', '42501');
SELECT pg_temp.must_fail('Tài khoản API không tự đánh dấu đã xuất dữ liệu', 'SELECT tenancy.mark_exported()', '42501');
SET LOCAL ROLE unilib_worker;
SELECT pg_temp.must_be('Worker liệt kê được trường, nhưng vẫn qua RLS',
  (SELECT count(*) FROM tenancy.active_tenants()) = 1 AND (SELECT count(*) FROM iam.person) = 1);
RESET ROLE;
SELECT pg_temp.must_be('Hàm SECURITY DEFINER: đúng danh sách đã duyệt, khoá search_path, không mở cho PUBLIC',
  (SELECT array_agg(p.oid::regprocedure::text ORDER BY p.oid::regprocedure::text COLLATE "C") = ARRAY[
     'platform.drop_expired_audit_partitions()', 'platform.ensure_audit_partitions()',
     'tenancy.active_tenants()', 'tenancy.closing_tenant(text)',
     'tenancy.mark_exported()', 'tenancy.resolve(text)', 'tenancy.set_login_config(jsonb,jsonb)']
     AND bool_and('search_path=""' = ANY (p.proconfig))
     AND NOT bool_or(EXISTS (SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0))
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prosecdef AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'));

-- Rời đi -------------------------------------------------------------------
-- Có dòng ở các bảng của Biên mục và Trình đọc, để việc xoá thật sự chạm tới chúng.
INSERT INTO catalog.marc_import (tenant_id, file_name, created_by) VALUES
  ('0000000a-0000-0000-0000-000000000000', 'x.mrc', '00000000-0000-0000-0000-000000000001');
INSERT INTO access.read_usage (tenant_id, person_id, digital_object_id, slot, pages) VALUES
  ('0000000a-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', now(), 1);
CREATE FUNCTION pg_temp.left_of(p_tenant uuid) RETURNS TABLE (tbl text, n bigint) LANGUAGE plpgsql AS $$
BEGIN
  FOR tbl IN SELECT a.attrelid::regclass::text FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
              WHERE a.attname = 'tenant_id' AND c.relkind IN ('r','p') AND c.relpersistence = 'p' LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE tenant_id = $1', tbl) INTO n USING p_tenant; RETURN NEXT;
  END LOOP;
END $$;
SELECT pg_temp.must_be('Trước khi xoá, trường 1 có dữ liệu ở các bảng Biên mục và Trình đọc',
  (SELECT count(*) FROM pg_temp.left_of('0000000a-0000-0000-0000-000000000000') WHERE n > 0 AND tbl IN
    ('catalog.marc_import', 'access.read_session', 'access.read_usage', 'engagement.reading_position',
     'discovery.index_queue', 'circulation.ledger', 'platform.audit_log')) = 7);
CREATE TEMP TABLE before_b AS SELECT * FROM pg_temp.left_of('0000000b-0000-0000-0000-000000000000');

SELECT pg_temp.must_fail('Không xoá được trường đang hoạt động',
  $q$ SELECT tenancy.purge_tenant('mau1') $q$, 'P0001');
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_fail('Trường đang hoạt động thì không đánh dấu đã xuất được', 'SELECT tenancy.mark_exported()', 'P0001');
UPDATE tenancy.tenant SET status = 'closing', closing_at = now() WHERE slug = 'mau1';
SELECT pg_temp.must_fail('Vừa đóng thì chưa xuất được: có thể còn giao dịch đang ghi dở', 'SELECT tenancy.mark_exported()', 'P0001');
UPDATE tenancy.tenant SET closing_at = now() - interval '31 days' WHERE slug = 'mau1';
SELECT pg_temp.must_fail('Chưa xuất dữ liệu cho trường thì không xoá được (sổ phí phạt phải giữ)',
  $q$ SELECT tenancy.purge_tenant('mau1') $q$, 'P0001');
UPDATE tenancy.tenant SET exported_at = now() - interval '32 days' WHERE slug = 'mau1';
SELECT pg_temp.must_fail('Bản xuất có từ trước khi đóng trường thì không tính',
  $q$ SELECT tenancy.purge_tenant('mau1') $q$, 'P0001');
UPDATE tenancy.tenant SET exported_at = now() - interval '1 day' WHERE slug = 'mau1';
SELECT pg_temp.must_fail('Còn dòng ghi sau lần xuất cuối thì phải xuất lại',
  $q$ SELECT tenancy.purge_tenant('mau1') $q$, 'P0001');
SET LOCAL ROLE unilib_worker;
SELECT tenancy.mark_exported() \g /dev/null
RESET ROLE;
SELECT tenancy.purge_tenant('mau1') \g /dev/null
SELECT pg_temp.must_be('Xoá trường 1: không sót dòng nào ở mọi bảng, trường 2 còn nguyên từng bảng',
  (SELECT sum(n) FROM pg_temp.left_of('0000000a-0000-0000-0000-000000000000')) = 0
  AND NOT EXISTS (SELECT * FROM before_b EXCEPT SELECT * FROM pg_temp.left_of('0000000b-0000-0000-0000-000000000000'))
  AND (SELECT count(*) FROM iam.person) = 1 AND (SELECT array_agg(slug) FROM tenancy.tenant) = ARRAY['mau2']);

ROLLBACK;
