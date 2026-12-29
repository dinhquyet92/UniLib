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

-- Duyệt theo khoa và trùng lặp
INSERT INTO iam.org_unit (code, name) VALUES ('K33', '{"vi":"Khoa thử"}');
INSERT INTO iam.affiliation (person_id, kind, valid) VALUES
  ('00000000-0000-0000-0000-000000000002', 'lecturer', '[2020-01-01,)'), ('00000000-0000-0000-0000-000000000003', 'lecturer', '[2020-01-01,2021-01-01)');
INSERT INTO repository.unit_reviewer (unit_code, reviewer_id, added_by) VALUES
  ('K33', '00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001'),
  ('K33', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_be('Người duyệt đã rời trường không tính là người duyệt của khoa',
  (SELECT array_agg(r) FROM repository.active_reviewers(tenancy.current_tenant(), 'K33') r) = ARRAY['00000000-0000-0000-0000-000000000002'::uuid]);
SELECT pg_temp.must_fail('Người duyệt phải gắn với khoa có trong danh mục', $q$
  INSERT INTO repository.unit_reviewer (unit_code, reviewer_id, added_by) VALUES
  ('K33-LA', '00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001') $q$, '23503');
SELECT pg_temp.must_fail('Chờ khoa duyệt thì phải biết khoa nào', $q$
  UPDATE repository.submission SET state = 'unit_review', licence_agreed_at = now(), submitted_at = now(), advisor_id = '00000000-0000-0000-0000-000000000002'
   WHERE id = '33000000-0000-0000-0000-000000000e01' $q$, '23514');
UPDATE repository.submission SET state = 'unit_review', unit_code = 'K33', licence_agreed_at = now(), submitted_at = now(),
       advisor_id = '00000000-0000-0000-0000-000000000002' WHERE id = '33000000-0000-0000-0000-000000000e01';
SELECT pg_temp.must_fail('Đang chờ khoa duyệt thì chưa công bố được', $q$
  UPDATE catalog.instance SET visibility = 'public' WHERE id = '33000000-0000-0000-0000-0000000000b2' $q$, 'P0001');
INSERT INTO repository.similarity_check (submission_id, tool, percent, conclusion, checked_on, created_by) VALUES
  ('33000000-0000-0000-0000-000000000e01', 'Công cụ thử', 99.5, 'Trùng phần phụ lục', '2026-01-01', '00000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_be('Tỷ lệ trùng lặp cao không tự đổi trạng thái',
  (SELECT state = 'unit_review' FROM repository.submission WHERE id = '33000000-0000-0000-0000-000000000e01'));
SELECT pg_temp.must_fail('Tỷ lệ trùng lặp không quá 100', $q$
  INSERT INTO repository.similarity_check (submission_id, tool, percent, conclusion, checked_on, created_by) VALUES
  ('33000000-0000-0000-0000-000000000e01', 'Công cụ thử', 100.5, 'x', '2026-01-01', '00000000-0000-0000-0000-000000000001') $q$, '23514');
SELECT pg_temp.must_fail('Kết quả trùng lặp chỉ thêm, không sửa', $q$
  UPDATE repository.similarity_check SET percent = 1 WHERE submission_id = '33000000-0000-0000-0000-000000000e01' $q$, 'P0001');
