-- Nhập/xuất hàng loạt. Người yêu cầu: Bạn đọc 1; biểu ghi thử: 00000000-...-0b1 (có sẵn ở trường 1).
INSERT INTO preservation.transfer_job (id, kind, status, requested_by, name, total) VALUES
  ('34000000-0000-0000-0000-000000000001', 'import', 'running', '00000000-0000-0000-0000-000000000001', 'goi-thu', 2),
  ('34000000-0000-0000-0000-000000000002', 'export', 'queued',  '00000000-0000-0000-0000-000000000001', 'xuat-thu', 3);
SELECT pg_temp.must_fail('Loại việc chỉ là xuất hoặc nhập', $q$
  INSERT INTO preservation.transfer_job (kind, requested_by, name) VALUES ('copy', '00000000-0000-0000-0000-000000000001', 'x') $q$, '23514');
SELECT pg_temp.must_fail('Trạng thái lạ bị từ chối', $q$
  UPDATE preservation.transfer_job SET status = 'paused' WHERE id = '34000000-0000-0000-0000-000000000002' $q$, '23514');
SELECT pg_temp.must_fail('Tên gói không rỗng', $q$
  INSERT INTO preservation.transfer_job (kind, requested_by, name) VALUES ('export', '00000000-0000-0000-0000-000000000001', '') $q$, '23514');
SELECT pg_temp.must_fail('Việc xuất không xử lý quá tổng', $q$
  UPDATE preservation.transfer_job SET processed = 9 WHERE id = '34000000-0000-0000-0000-000000000002' $q$, '23514');
SELECT pg_temp.must_fail('Người yêu cầu phải có thật', $q$
  INSERT INTO preservation.transfer_job (kind, requested_by, name) VALUES ('export', '34000000-0000-0000-0000-0000000000ff', 'x') $q$, '23503');
SELECT pg_temp.must_fail('Băm manifest đúng 32 byte', $q$
  UPDATE preservation.transfer_job SET manifest_sha256 = '\x00'::bytea WHERE id = '34000000-0000-0000-0000-000000000002' $q$, '23514');

INSERT INTO preservation.transfer_item (id, job_id, seq, name, instance_id, import_key, status) VALUES
  ('34000000-0000-0000-0000-0000000000a1', '34000000-0000-0000-0000-000000000001', 1, '000001', '00000000-0000-0000-0000-0000000000b1', sha256('a'), 'created');
SELECT pg_temp.must_fail('Một mục chỉ có một số thứ tự trong gói', $q$
  INSERT INTO preservation.transfer_item (job_id, seq, name, status) VALUES ('34000000-0000-0000-0000-000000000001', 1, 'x', 'error') $q$, '23505');
SELECT pg_temp.must_fail('Khoá nhập đúng 32 byte', $q$
  INSERT INTO preservation.transfer_item (job_id, seq, name, status, import_key) VALUES ('34000000-0000-0000-0000-000000000001', 2, 'x', 'error', 'x') $q$, '23514');
SELECT pg_temp.must_fail('Trạng thái mục lạ bị từ chối', $q$
  INSERT INTO preservation.transfer_item (job_id, seq, name, status) VALUES ('34000000-0000-0000-0000-000000000001', 2, 'x', 'ok') $q$, '23514');
SELECT pg_temp.must_fail('Mục phải thuộc một việc có thật', $q$
  INSERT INTO preservation.transfer_item (job_id, seq, name, status) VALUES ('34000000-0000-0000-0000-0000000000ff', 1, 'x', 'error') $q$, '23503');
SELECT pg_temp.must_be('Mục thấy trong trường của mình', (SELECT count(*) FROM preservation.transfer_item WHERE job_id = '34000000-0000-0000-0000-000000000001') = 1);

SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Trường 2 không thấy việc của trường 1', NOT EXISTS (SELECT FROM preservation.transfer_job WHERE id::text LIKE '34%'));
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
