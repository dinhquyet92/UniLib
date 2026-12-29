-- Bảo quản tài liệu số (docs/dac-ta/bao-quan-thong-ke.md, mục 3.1, 5)
INSERT INTO catalog.instance (id, kind, title) VALUES
  ('32000000-0000-0000-0000-0000000000b1', 'thesis', 'Luận văn thử bảo quản');
INSERT INTO repository.digital_object (id, instance_id, label) VALUES
  ('32000000-0000-0000-0000-0000000000d1', '32000000-0000-0000-0000-0000000000b1', 'Toàn văn');
INSERT INTO repository.file (id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
VALUES ('32000000-0000-0000-0000-0000000000e1', '32000000-0000-0000-0000-0000000000d1', 1, 'original', '32-fixity', 'application/pdf', 1,
        sha256('b'), 'clean');

-- Cài đặt
INSERT INTO preservation.setting (tenant_id) VALUES ('0000000a-0000-0000-0000-000000000000');
SELECT pg_temp.must_be('Cài đặt mặc định: 22 giờ đến 5 giờ, 8 MB/s, 90 ngày',
  (SELECT (window_start_hour, window_end_hour, max_mbps, interval_days) = (22, 5, 8, 90) AND consecutive_errors = 0 AND storage_alert_at IS NULL
     FROM preservation.setting));
SELECT pg_temp.must_fail('Mỗi trường một dòng cài đặt', $q$
  INSERT INTO preservation.setting (tenant_id) VALUES ('0000000a-0000-0000-0000-000000000000') $q$, '23505');
SELECT pg_temp.must_fail('Giờ chạy chỉ từ 0 đến 23', $q$ UPDATE preservation.setting SET window_start_hour = 24 $q$, '23514');
SELECT pg_temp.must_fail('Trần MB/s phải dương', $q$ UPDATE preservation.setting SET max_mbps = 0 $q$, '23514');
SELECT pg_temp.must_fail('Chu kỳ kiểm không dưới 7 ngày', $q$ UPDATE preservation.setting SET interval_days = 1 $q$, '23514');
SELECT pg_temp.must_fail('Không đặt cài đặt cho trường khác', $q$
  INSERT INTO preservation.setting (tenant_id) VALUES ('0000000b-0000-0000-0000-000000000000') $q$, '42501');

-- Kết quả kiểm: chỉ thêm
INSERT INTO preservation.fixity_check (file_id, bucket, outcome, expected_sha256, actual_sha256, bytes, duration_ms)
VALUES ('32000000-0000-0000-0000-0000000000e1', 'originals', 'mismatch', sha256('b'), sha256('x'), 1, 5);
SELECT pg_temp.must_fail('Kết quả kiểm không sửa được', $q$
  UPDATE preservation.fixity_check SET outcome = 'ok' WHERE file_id = '32000000-0000-0000-0000-0000000000e1' $q$, 'P0001');
SELECT pg_temp.must_fail('Kết quả kiểm không xoá được', $q$
  DELETE FROM preservation.fixity_check WHERE file_id = '32000000-0000-0000-0000-0000000000e1' $q$, 'P0001');
SELECT pg_temp.must_fail('Loại kết quả chỉ ok, mismatch, missing, error', $q$
  INSERT INTO preservation.fixity_check (file_id, bucket, outcome) VALUES ('32000000-0000-0000-0000-0000000000e1', 'originals', 'bad') $q$, '23514');
SELECT pg_temp.must_fail('Chỉ kiểm hai bucket originals và serving', $q$
  INSERT INTO preservation.fixity_check (file_id, bucket, outcome) VALUES ('32000000-0000-0000-0000-0000000000e1', 'quarantine', 'ok') $q$, '23514');
SELECT pg_temp.must_fail('Mã băm phải đủ 32 byte', $q$
  INSERT INTO preservation.fixity_check (file_id, bucket, outcome, actual_sha256) VALUES ('32000000-0000-0000-0000-0000000000e1', 'originals', 'ok', '\x00') $q$, '23514');
SELECT pg_temp.must_fail('Lần kiểm chỉ là 1 hoặc 2', $q$
  INSERT INTO preservation.fixity_check (file_id, bucket, outcome, attempt) VALUES ('32000000-0000-0000-0000-0000000000e1', 'originals', 'error', 3) $q$, '23514');

-- Sự kiện bảo quản (PREMIS rút gọn): chỉ thêm
INSERT INTO preservation.event (event_type, outcome, outcome_detail, linking_type, linking_object, agent_kind, agent_id)
VALUES ('restore', 'success', 'Khôi phục từ phiên bản cũ', 'file', '32000000-0000-0000-0000-0000000000e1', 'person', '00000000-0000-0000-0000-000000000001'),
       ('fixity_check', 'failure', NULL, 'file', '32000000-0000-0000-0000-0000000000e1', 'system', NULL);
SELECT pg_temp.must_fail('Sự kiện bảo quản không sửa được', $q$ UPDATE preservation.event SET outcome = 'failure' WHERE event_type = 'restore' $q$, 'P0001');
SELECT pg_temp.must_fail('Sự kiện bảo quản không xoá được', $q$ DELETE FROM preservation.event WHERE event_type = 'restore' $q$, 'P0001');
SELECT pg_temp.must_fail('Loại sự kiện chỉ nhận giá trị đã định', $q$
  INSERT INTO preservation.event (event_type, outcome) VALUES ('doi_ten', 'success') $q$, '23514');
SELECT pg_temp.must_fail('Tác nhân là người thì phải có mã người', $q$
  INSERT INTO preservation.event (event_type, outcome, agent_kind) VALUES ('restore', 'success', 'person') $q$, '23514');
SELECT pg_temp.must_fail('Tác nhân hệ thống thì không kèm mã người', $q$
  INSERT INTO preservation.event (event_type, outcome, agent_kind, agent_id) VALUES ('restore', 'success', 'system', '00000000-0000-0000-0000-000000000001') $q$, '23514');
SELECT pg_temp.must_fail('Đối tượng liên quan phải kèm loại', $q$
  INSERT INTO preservation.event (event_type, outcome, linking_object) VALUES ('restore', 'success', '32000000-0000-0000-0000-0000000000e1') $q$, '23514');

-- Ranh giới giữa các trường
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Trường 2 không thấy kết quả kiểm, sự kiện, cài đặt của trường 1',
  NOT EXISTS (SELECT FROM preservation.fixity_check) AND NOT EXISTS (SELECT FROM preservation.event) AND NOT EXISTS (SELECT FROM preservation.setting));
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
