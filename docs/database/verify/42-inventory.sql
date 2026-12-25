-- Kiểm kê kho (docs/dac-ta/inventory.md)
INSERT INTO iam.library (id, code, name) VALUES ('42000000-0000-0000-0000-0000000000a1', 'KK', '{"vi":"Kho kiểm"}');
INSERT INTO iam.person (id, external_id, full_name) VALUES ('42000000-0000-0000-0000-0000000000b1', 'KK-1', 'Người kiểm kê');
INSERT INTO inventory.session (id, library_id, name, started_by) VALUES
  ('42000000-0000-0000-0000-000000000001', '42000000-0000-0000-0000-0000000000a1', 'Đợt 1', '42000000-0000-0000-0000-0000000000b1');
SELECT pg_temp.must_fail('Một phạm vi chỉ một đợt đang mở',
  $q$ INSERT INTO inventory.session (library_id, name, started_by)
      VALUES ('42000000-0000-0000-0000-0000000000a1', 'Đợt 2', '42000000-0000-0000-0000-0000000000b1') $q$, '23505');
SELECT pg_temp.must_fail('Đợt đã chốt phải có người chốt và số bản đáng lẽ trên kệ',
  $q$ UPDATE inventory.session SET closed_at = now() WHERE id = '42000000-0000-0000-0000-000000000001' $q$, '23514');
INSERT INTO inventory.scan (session_id, code, scanned_by) VALUES
  ('42000000-0000-0000-0000-000000000001', 'LA', '42000000-0000-0000-0000-0000000000b1');
SELECT pg_temp.must_fail('Một mã chỉ một dòng trong một đợt',
  $q$ INSERT INTO inventory.scan (session_id, code, scanned_by)
      VALUES ('42000000-0000-0000-0000-000000000001', 'LA', '42000000-0000-0000-0000-0000000000b1') $q$, '23505');
SELECT pg_temp.must_fail('Loại chênh lệch phải trong danh sách',
  $q$ INSERT INTO inventory.finding (session_id, kind, code) VALUES ('42000000-0000-0000-0000-000000000001', 'khac', 'x') $q$, '23514');
SET LOCAL app.tenant_id = '0000000b-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Đợt kiểm kê của trường 1 không phải của trường 2',
  NOT EXISTS (SELECT FROM inventory.session WHERE id = '42000000-0000-0000-0000-000000000001'));
SELECT pg_temp.must_fail('Trường 2 không quét được vào đợt của trường 1',
  $q$ INSERT INTO inventory.scan (session_id, code, scanned_by)
      VALUES ('42000000-0000-0000-0000-000000000001', 'LB', '42000000-0000-0000-0000-0000000000b1') $q$, '23503');
