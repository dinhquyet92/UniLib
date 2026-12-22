-- Kiểm tra các bất biến của schema.sql. Chạy trên CSDL trống vừa nạp lược đồ:
--   psql -v ON_ERROR_STOP=1 -f schema.sql && psql -v ON_ERROR_STOP=1 -f verify.sql
-- Toàn bộ dữ liệu thử được rollback ở cuối.
\set ON_ERROR_STOP 1
BEGIN;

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

-- Nộp tài liệu ----------------------------------------------------------
INSERT INTO catalog.collection (id, code, name) VALUES
  ('00000000-0000-0000-0000-000000000c01', 'thesis', '{"vi":"Luận văn"}');
SELECT pg_temp.must_fail('Không nộp được khi chưa đồng ý thoả thuận bản quyền', $q$
  INSERT INTO repository.submission (submitter_id, collection_id, metadata, state) VALUES
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000c01', '{}', 'submitted') $q$, '23514');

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
-- Từng công bố rồi gỡ: phải còn trong luồng thu thập. Bản nháp: không được lộ ra.
UPDATE catalog.instance SET visibility = 'withdrawn', first_public_at = now()
 WHERE id = '00000000-0000-0000-0000-0000000000b1';
SELECT pg_temp.must_be('Luồng OAI có tài liệu đã gỡ, không có bản nháp',
  (SELECT array_agg(id) FROM catalog.instance WHERE first_public_at IS NOT NULL)
  = ARRAY['00000000-0000-0000-0000-0000000000b1']::uuid[]);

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

-- RLS: chạy bằng vai trò thường, superuser luôn bỏ qua RLS --------------------
INSERT INTO engagement.annotation (person_id, digital_object_id, target, body, shared_section_id) VALUES
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', '{}', 'riêng tư', NULL),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', '{}', 'chia sẻ lớp',
   '00000000-0000-0000-0000-000000000099');
CREATE ROLE verify_app NOLOGIN;
GRANT USAGE ON SCHEMA engagement TO verify_app;
GRANT SELECT, UPDATE ON engagement.annotation TO verify_app;
CREATE TEMP TABLE seen (who text, n bigint);
GRANT INSERT ON seen TO verify_app;
SET LOCAL ROLE verify_app;
INSERT INTO seen SELECT 'chưa đặt ngữ cảnh', count(*) FROM engagement.annotation;
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000001', true) \g /dev/null
INSERT INTO seen SELECT 'chủ sở hữu', count(*) FROM engagement.annotation;
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000002', true) \g /dev/null
INSERT INTO seen SELECT 'người khác', count(*) FROM engagement.annotation;
SELECT set_config('app.section_ids', '00000000-0000-0000-0000-000000000099', true) \g /dev/null
INSERT INTO seen SELECT 'cùng lớp', count(*) FROM engagement.annotation;
RESET ROLE;
SELECT pg_temp.must_be('Ghi chú: chủ thấy 2, người lạ thấy 0, bạn cùng lớp chỉ thấy bản chia sẻ',
  (SELECT jsonb_object_agg(who, n) FROM seen) =
  '{"chưa đặt ngữ cảnh": 0, "chủ sở hữu": 2, "người khác": 0, "cùng lớp": 1}');

ROLLBACK;
