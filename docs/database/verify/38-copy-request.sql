-- Yêu cầu bản sao. Người xin: Bạn đọc 1; thủ thư kho số: Bạn đọc 3; người lạ: Bạn đọc 2.
INSERT INTO iam.role_grant (person_id, role) VALUES ('00000000-0000-0000-0000-000000000003', 'repository_manager');
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000001', true) \g /dev/null
INSERT INTO access.copy_request (id, instance_id, digital_object_id, person_id, reason) VALUES
  ('37000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d1',
   '00000000-0000-0000-0000-000000000001', 'Làm luận văn');
SELECT pg_temp.must_fail('Một người chỉ có một yêu cầu đang chờ cho mỗi tệp', $q$
  INSERT INTO access.copy_request (instance_id, digital_object_id, person_id, reason) VALUES
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-000000000001', 'x') $q$, '23505');
SELECT pg_temp.must_fail('Yêu cầu phải có lý do', $q$
  INSERT INTO access.copy_request (instance_id, digital_object_id, person_id) VALUES
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-000000000001') $q$, '23514');
SELECT pg_temp.must_fail('Lý do tối đa 1.000 ký tự', $q$
  INSERT INTO access.copy_request (instance_id, digital_object_id, person_id, reason) VALUES
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-000000000001', repeat('x', 1001)) $q$, '23514');
SELECT pg_temp.must_fail('Không xin hộ người khác', $q$
  INSERT INTO access.copy_request (instance_id, digital_object_id, person_id, reason) VALUES
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-000000000002', 'x') $q$, '42501');
SELECT pg_temp.must_be('Yêu cầu bản sao: chủ yêu cầu thấy của mình', (SELECT count(*) FROM access.copy_request) = 1);

SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000002', true) \g /dev/null
SELECT pg_temp.must_be('Yêu cầu bản sao: người khác không thấy', NOT EXISTS (SELECT FROM access.copy_request));
SELECT set_config('app.person_id', '', true) \g /dev/null
SELECT pg_temp.must_be('Yêu cầu bản sao: chưa đặt người dùng thì không thấy', NOT EXISTS (SELECT FROM access.copy_request));

SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000003', true) \g /dev/null
SELECT pg_temp.must_be('Yêu cầu bản sao: thủ thư kho số thấy', (SELECT count(*) FROM access.copy_request) = 1);
SELECT pg_temp.must_fail('Duyệt thì phải có hạn và số lần tải', $q$
  UPDATE access.copy_request SET status = 'approved', decided_at = now() WHERE id = '37000000-0000-0000-0000-000000000001' $q$, '23514');
SELECT pg_temp.must_fail('Từ chối thì phải có lý do', $q$
  UPDATE access.copy_request SET status = 'declined', decided_at = now() WHERE id = '37000000-0000-0000-0000-000000000001' $q$, '23514');
UPDATE access.copy_request SET status = 'approved', decided_at = now(), decided_by = '00000000-0000-0000-0000-000000000003',
       valid_until = now() + interval '14 days', downloads_left = 1 WHERE id = '37000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_be('Thủ thư kho số duyệt được', (SELECT status = 'approved' FROM access.copy_request));
SELECT pg_temp.must_fail('Số lần tải không âm', $q$
  UPDATE access.copy_request SET downloads_left = downloads_left - 2 WHERE id = '37000000-0000-0000-0000-000000000001' $q$, '23514');
UPDATE iam.role_grant SET expires_at = now() - interval '1 second'
 WHERE person_id = '00000000-0000-0000-0000-000000000003' AND role = 'repository_manager';
SELECT pg_temp.must_be('Vai trò hết hạn thì không còn thấy', NOT EXISTS (SELECT FROM access.copy_request));
DELETE FROM iam.role_grant WHERE person_id = '00000000-0000-0000-0000-000000000003' AND role = 'repository_manager';

SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000001', true) \g /dev/null
INSERT INTO access.copy_download (request_id, person_id, device_hash, ticket_hash, expires_at) VALUES
  ('37000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', sha256('may'), sha256('ve'), now() + interval '120 seconds');
SELECT pg_temp.must_fail('Vé tải không gắn được với người khác', $q$
  INSERT INTO access.copy_download (request_id, person_id, device_hash, ticket_hash, expires_at) VALUES
  ('37000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', sha256('may'), sha256('ve2'), now()) $q$, '23503');
SELECT pg_temp.must_fail('Vé tải chỉ lưu băm', $q$
  INSERT INTO access.copy_download (request_id, person_id, device_hash, ticket_hash, expires_at) VALUES
  ('37000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', sha256('may'), 'x', now()) $q$, '23514');

-- Việc nền chạy không có người dùng, bằng vai trò worker.
SELECT set_config('app.person_id', '', true) \g /dev/null
RESET ROLE;
SET LOCAL ROLE unilib_worker;
SELECT pg_temp.must_be('Việc nền thấy yêu cầu của trường đang chạy', (SELECT count(*) FROM access.copy_request) = 1);
UPDATE access.copy_request SET reason = NULL, reason_purged_at = now() WHERE id = '37000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_be('Việc nền xoá được lý do', (SELECT reason IS NULL FROM access.copy_request));
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Việc nền không vượt sang trường khác', NOT EXISTS (SELECT FROM access.copy_request));
RESET ROLE;
