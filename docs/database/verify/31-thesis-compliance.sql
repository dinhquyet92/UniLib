-- Hạn chế công bố và bộ đếm công khai toàn văn (docs/dac-ta/phap-ly-vn.md, mục 3.6)
INSERT INTO catalog.instance (id, kind, title) VALUES
  ('33000000-0000-0000-0000-0000000000b1', 'thesis', 'Đề tài thử hạn chế'),
  ('33000000-0000-0000-0000-0000000000b2', 'thesis', 'Đề tài thử bộ đếm');
SELECT pg_temp.must_fail('Hạn chế có hiệu lực phải có người quyết', $q$
  INSERT INTO repository.restriction (instance_id, kind, state, basis, document_ref, review_on, requested_by) VALUES
  ('33000000-0000-0000-0000-0000000000b1', 'fulltext', 'active', 'Thoả thuận', 'QĐ 1', '2030-01-01', '00000000-0000-0000-0000-000000000001') $q$, '23514');
SELECT pg_temp.must_fail('Hạn chế có hiệu lực phải có ngày xét lại', $q$
  INSERT INTO repository.restriction (instance_id, kind, state, basis, document_ref, requested_by, decided_by, decided_at) VALUES
  ('33000000-0000-0000-0000-0000000000b1', 'fulltext', 'active', 'Thoả thuận', 'QĐ 1', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000002', now()) $q$, '23514');
SELECT pg_temp.must_fail('Không phải ngừng phát khẩn cấp thì phải có số văn bản', $q$
  INSERT INTO repository.restriction (instance_id, kind, state, basis, review_on, requested_by, decided_by, decided_at) VALUES
  ('33000000-0000-0000-0000-0000000000b1', 'fulltext', 'active', 'Thoả thuận', '2030-01-01', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000002', now()) $q$, '23514');
INSERT INTO repository.restriction (id, instance_id, kind, state, basis, document_ref, review_on, requested_by, decided_by, decided_at) VALUES
  ('33000000-0000-0000-0000-000000000001', '33000000-0000-0000-0000-0000000000b1', 'fulltext', 'active', 'Thoả thuận', 'QĐ 1', '2030-01-01',
   '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', now());
SELECT pg_temp.must_fail('Mỗi biểu ghi tối đa một hạn chế còn hiệu lực', $q$
  INSERT INTO repository.restriction (instance_id, kind, state, basis, document_ref, review_on, requested_by, decided_by, decided_at) VALUES
  ('33000000-0000-0000-0000-0000000000b1', 'hidden', 'active', 'Thoả thuận', 'QĐ 2', '2030-01-01', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000002', now()) $q$, '23505');
SELECT pg_temp.must_be('Hạn chế toàn văn không ẩn biểu ghi',
  NOT repository.is_hidden(tenancy.current_tenant(), '33000000-0000-0000-0000-0000000000b1'));
SELECT pg_temp.must_fail('Người đề nghị gỡ không tự gỡ', $q$
  UPDATE repository.restriction SET state = 'lifted', lift_requested_by = '00000000-0000-0000-0000-000000000002', lift_requested_at = now(),
         lift_reason = 'Hết hạn', lifted_by = '00000000-0000-0000-0000-000000000002', lifted_at = now()
   WHERE id = '33000000-0000-0000-0000-000000000001' $q$, '23514');
UPDATE repository.restriction SET state = 'lifted', lift_requested_by = '00000000-0000-0000-0000-000000000001', lift_requested_at = now(),
       lift_reason = 'Hết hạn', lifted_by = '00000000-0000-0000-0000-000000000002', lifted_at = now()
 WHERE id = '33000000-0000-0000-0000-000000000001';

INSERT INTO repository.publication_rule (degree, effective_from, months, min_days, basis) VALUES ('doctor', '2033-01-01', 1, 30, 'Thử');
SELECT pg_temp.must_be('Quy tắc mới mặc định là chưa xác minh',
  (SELECT NOT verified FROM repository.publication_rule WHERE effective_from = '2033-01-01'));
SELECT pg_temp.must_fail('Một bậc không có hai quy tắc cùng ngày', $q$
  INSERT INTO repository.publication_rule (degree, effective_from, months, min_days, basis) VALUES ('doctor', '2033-01-01', 2, 60, 'Thử') $q$, '23505');
SELECT pg_temp.must_fail('Quy tắc phải có ít nhất một mốc', $q$
  INSERT INTO repository.publication_rule (degree, effective_from, months, min_days, basis) VALUES ('master', '2033-01-01', 0, 0, 'Thử') $q$, '23514');

INSERT INTO catalog.collection (id, code, name) VALUES ('33000000-0000-0000-0000-000000000c01', 'thesis33', '{"vi":"Thử"}');
INSERT INTO repository.submission (id, submitter_id, instance_id, collection_id, metadata) VALUES
  ('33000000-0000-0000-0000-000000000e01', '00000000-0000-0000-0000-000000000001', '33000000-0000-0000-0000-0000000000b2',
   '33000000-0000-0000-0000-000000000c01', '{}');
INSERT INTO repository.open_period (submission_id, opened_at, checked_at) VALUES ('33000000-0000-0000-0000-000000000e01', now(), now());
SELECT pg_temp.must_fail('Mỗi bản nộp chỉ một khoảng đang đếm', $q$
  INSERT INTO repository.open_period (submission_id, opened_at, checked_at) VALUES ('33000000-0000-0000-0000-000000000e01', now(), now()) $q$, '23505');
SELECT pg_temp.must_fail('Đóng khoảng phải có lý do', $q$
  UPDATE repository.open_period SET closed_at = now() WHERE submission_id = '33000000-0000-0000-0000-000000000e01' $q$, '23514');
SELECT pg_temp.must_fail('Ghi nhận đủ thời gian phải kèm quy tắc đã dùng', $q$
  UPDATE repository.open_period SET met_at = now() WHERE submission_id = '33000000-0000-0000-0000-000000000e01' $q$, '23514');
