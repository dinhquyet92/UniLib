-- Đồng bộ Quản lý đào tạo, không nợ (docs/dac-ta/sis.md)
INSERT INTO sis.run (id, kind, source, name, version, status) VALUES
  ('52000000-0000-0000-0000-000000000001', 'people', 'folder', 'people.csv', 'v1', 'blocked'),
  ('52000000-0000-0000-0000-000000000002', 'people', 'folder', 'people.csv', 'v2', 'done');
SELECT pg_temp.must_fail('Tải lên bằng tay thì phải ghi ai tải',
  $q$ INSERT INTO sis.run (kind, source, name, version, status) VALUES ('people', 'upload', 'a.csv', 'v', 'done') $q$, '23514');
SELECT pg_temp.must_fail('Chỉ duyệt được lần bị cầu dao chặn', $q$
  UPDATE sis.run SET approved_by = '00000000-0000-0000-0000-000000000001', approved_at = now()
   WHERE id = '52000000-0000-0000-0000-000000000002' $q$, '23514');
UPDATE sis.run SET approved_by = '00000000-0000-0000-0000-000000000001', approved_at = now() WHERE id = '52000000-0000-0000-0000-000000000001';
INSERT INTO sis.clearance_state (person_id, clear) VALUES ('00000000-0000-0000-0000-000000000003', false);
SELECT pg_temp.must_fail('Mỗi người một dòng tình trạng nợ',
  $q$ INSERT INTO sis.clearance_state (person_id, clear) VALUES ('00000000-0000-0000-0000-000000000003', true) $q$, '23505');
