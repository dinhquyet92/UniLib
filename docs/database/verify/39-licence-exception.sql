-- Căn cứ ngoại lệ bản quyền (docs/dac-ta/phap-ly-vn.md, mục 3.10)
INSERT INTO catalog.instance (id, kind, title) VALUES ('39000000-0000-0000-0000-0000000000b1', 'book', 'Sách thử ngoại lệ');
INSERT INTO repository.digital_object (id, instance_id, label) VALUES
  ('39000000-0000-0000-0000-0000000000d1', '39000000-0000-0000-0000-0000000000b1', 'Toàn văn'),
  ('39000000-0000-0000-0000-0000000000d2', '39000000-0000-0000-0000-0000000000b1', 'Phụ lục');
INSERT INTO access.licence (id, name, basis, concurrent_limit, valid) VALUES
  ('39000000-0000-0000-0000-0000000000e1', 'Liên thông', 'statutory_exception', 2, '[2020-01-01,)'),
  ('39000000-0000-0000-0000-0000000000e2', 'Không giới hạn', 'statutory_exception', NULL, '[2020-01-01,)'),
  ('39000000-0000-0000-0000-0000000000e3', 'Tác giả cho phép', 'author_grant', NULL, '[2020-01-01,)');
SELECT pg_temp.must_fail('Ngoại lệ chưa có căn cứ thì không mở được', $q$
  INSERT INTO access.policy (digital_object_id, licence_id, level) VALUES
  ('39000000-0000-0000-0000-0000000000d1', '39000000-0000-0000-0000-0000000000e1', 'controlled_loan') $q$, 'P0001');
INSERT INTO access.policy (digital_object_id, licence_id, level) VALUES
  ('39000000-0000-0000-0000-0000000000d1', '39000000-0000-0000-0000-0000000000e1', 'closed'),
  ('39000000-0000-0000-0000-0000000000d2', '39000000-0000-0000-0000-0000000000e3', 'open');
SELECT pg_temp.must_fail('Loại ngoại lệ pháp chế chưa duyệt thì không chọn được', $q$
  INSERT INTO access.licence_exception (digital_object_id, kind, market_checked_by, market_checked_on, market_evidence, copies) VALUES
  ('39000000-0000-0000-0000-0000000000d1', 'library_network', '00000000-0000-0000-0000-000000000001', '2026-01-01', 'Đã tra', 2) $q$, '23503');
INSERT INTO access.exception_kind (kind, document_ref, approved_by) VALUES
  ('library_network', 'PC-01', '00000000-0000-0000-0000-000000000001'), ('preservation', 'PC-02', '00000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_fail('Liên thông phải có số bản nắm giữ', $q$
  INSERT INTO access.licence_exception (digital_object_id, kind, market_checked_by, market_checked_on, market_evidence) VALUES
  ('39000000-0000-0000-0000-0000000000d1', 'library_network', '00000000-0000-0000-0000-000000000001', '2026-01-01', 'Đã tra') $q$, '23514');
INSERT INTO access.licence_exception (id, digital_object_id, kind, market_checked_by, market_checked_on, market_evidence, copies) VALUES
  ('39000000-0000-0000-0000-000000000001', '39000000-0000-0000-0000-0000000000d1', 'library_network', '00000000-0000-0000-0000-000000000001', '2026-01-01', 'Đã tra', 2);
SELECT pg_temp.must_fail('Căn cứ chưa duyệt thì chưa mở được', $q$
  UPDATE access.policy SET level = 'controlled_loan' WHERE digital_object_id = '39000000-0000-0000-0000-0000000000d1' $q$, 'P0001');
SELECT pg_temp.must_fail('Người tra không tự duyệt', $q$
  UPDATE access.licence_exception SET state = 'approved', decided_by = market_checked_by, decided_at = now()
   WHERE id = '39000000-0000-0000-0000-000000000001' $q$, '23514');
UPDATE access.licence_exception SET state = 'approved', decided_by = '00000000-0000-0000-0000-000000000002', decided_at = now()
 WHERE id = '39000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_fail('Liên thông không cho đọc rộng hơn mức mượn có giới hạn', $q$
  UPDATE access.policy SET level = 'read_online' WHERE digital_object_id = '39000000-0000-0000-0000-0000000000d1' $q$, 'P0001');
SELECT pg_temp.must_fail('Liên thông phải có giới hạn số người đọc', $q$
  UPDATE access.policy SET level = 'controlled_loan', licence_id = '39000000-0000-0000-0000-0000000000e2'
   WHERE digital_object_id = '39000000-0000-0000-0000-0000000000d1' $q$, 'P0001');
UPDATE access.policy SET level = 'controlled_loan' WHERE digital_object_id = '39000000-0000-0000-0000-0000000000d1';
SELECT pg_temp.must_fail('Không nâng số người đọc quá số bản nắm giữ', $q$
  UPDATE access.licence SET concurrent_limit = 3 WHERE id = '39000000-0000-0000-0000-0000000000e1' $q$, 'P0001');
SELECT pg_temp.must_fail('Không đổi căn cứ của tài liệu đang mở sang ngoại lệ khi thiếu căn cứ', $q$
  UPDATE access.licence SET basis = 'statutory_exception' WHERE id = '39000000-0000-0000-0000-0000000000e3' $q$, 'P0001');
SELECT pg_temp.must_fail('Căn cứ đã duyệt không sửa được số bản', $q$
  UPDATE access.licence_exception SET copies = 9 WHERE id = '39000000-0000-0000-0000-000000000001' $q$, 'P0001');
SELECT pg_temp.must_fail('Còn đang mở thì chưa thu hồi được căn cứ', $q$
  UPDATE access.licence_exception SET state = 'revoked', revoked_by = '00000000-0000-0000-0000-000000000002', revoked_at = now(), revoke_reason = 'Đã có bản số'
   WHERE id = '39000000-0000-0000-0000-000000000001' $q$, 'P0001');
UPDATE access.policy SET level = 'closed' WHERE digital_object_id = '39000000-0000-0000-0000-0000000000d1';
UPDATE access.licence_exception SET state = 'revoked', revoked_by = '00000000-0000-0000-0000-000000000002', revoked_at = now(), revoke_reason = 'Đã có bản số'
 WHERE id = '39000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_fail('Căn cứ không xoá được', $q$
  DELETE FROM access.licence_exception WHERE id = '39000000-0000-0000-0000-000000000001' $q$, 'P0001');
INSERT INTO access.licence_exception (digital_object_id, kind, state, market_checked_by, market_checked_on, market_evidence, decided_by, decided_at) VALUES
  ('39000000-0000-0000-0000-0000000000d1', 'preservation', 'approved', '00000000-0000-0000-0000-000000000001', '2026-01-01', 'Đã tra', '00000000-0000-0000-0000-000000000002', now());
SELECT pg_temp.must_fail('Bản sao để bảo quản không mở cho đọc được', $q$
  UPDATE access.policy SET level = 'controlled_loan' WHERE digital_object_id = '39000000-0000-0000-0000-0000000000d1' $q$, 'P0001');
