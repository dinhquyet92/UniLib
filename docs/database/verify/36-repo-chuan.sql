-- Thông tin giấy phép công bố
INSERT INTO access.licence (id, name, basis, valid)
VALUES ('00000000-0000-0000-0000-000000003601', 'CC BY 4.0', 'open_licence', daterange('2000-01-01', NULL));
INSERT INTO access.licence_rights (licence_id, rights_uri, statement, holder)
VALUES ('00000000-0000-0000-0000-000000003601', 'https://creativecommons.org/licenses/by/4.0/', '{"vi":"Bản quyền thuộc tác giả."}', 'Tác giả');
SELECT pg_temp.must_be('Một giấy phép có tối đa một dòng thông tin công bố',
  (SELECT count(*) FROM access.licence_rights WHERE licence_id = '00000000-0000-0000-0000-000000003601') = 1);
SELECT pg_temp.must_fail('Địa chỉ giấy phép phải là http hoặc https', $q$
  INSERT INTO access.licence (id, name, basis, valid) VALUES ('00000000-0000-0000-0000-000000003602', 'x', 'open_licence', daterange('2000-01-01', NULL));
  INSERT INTO access.licence_rights (licence_id, rights_uri) VALUES ('00000000-0000-0000-0000-000000003602', 'javascript:alert(1)') $q$, '23514');
SELECT pg_temp.must_fail('Không có hai dòng cho một giấy phép', $q$
  INSERT INTO access.licence_rights (licence_id) VALUES ('00000000-0000-0000-0000-000000003601') $q$, '23505');
SELECT pg_temp.must_fail('Giấy phép phải có thật', $q$
  INSERT INTO access.licence_rights (licence_id) VALUES ('00000000-0000-0000-0000-0000000036ff') $q$, '23503');
DELETE FROM access.licence WHERE id = '00000000-0000-0000-0000-000000003601';
SELECT pg_temp.must_be('Xoá giấy phép thì thông tin công bố đi theo',
  NOT EXISTS (SELECT FROM access.licence_rights WHERE licence_id = '00000000-0000-0000-0000-000000003601'));
