-- Báo cáo theo thông tư, gói gửi Thư viện Quốc gia, nộp luận án.
\set nguoi '00000000-0000-0000-0000-000000000001'
INSERT INTO catalog.instance (id, kind, title) VALUES ('92000000-0000-0000-0000-0000000000b1', 'thesis', 'Luận án mẫu 92');

INSERT INTO compliance.standard (id, indicator, document, clause, threshold, applies_from) VALUES
  ('92000000-0000-0000-0000-000000000001', 'seats', 'Văn bản mẫu', 'Điều 1', 5, '2023-09-01');
SELECT pg_temp.must_fail('Ngưỡng: mỗi chỉ số một dòng cho mỗi ngày áp dụng', $q$
  INSERT INTO compliance.standard (indicator, document, clause, threshold, applies_from) VALUES ('seats', 'x', 'y', 6, '2023-09-01') $q$, '23505');
SELECT pg_temp.must_fail('Ngưỡng: xác nhận phải có cả người và lúc xác nhận', $q$
  UPDATE compliance.standard SET confirmed_at = now() WHERE id = '92000000-0000-0000-0000-000000000001' $q$, '23514');

INSERT INTO compliance.facility (library_id, year, seats, updated_by) VALUES ('00000000-0000-0000-0000-0000000000a1', 2026, 40, :'nguoi');
SELECT pg_temp.must_be('Cơ sở vật chất: phần chưa nhập là NULL, không phải 0',
  (SELECT reading_area_m2 IS NULL FROM compliance.facility WHERE year = 2026));

INSERT INTO compliance.report (id, year, revision, snapshot, sha256, closed_by) VALUES
  ('92000000-0000-0000-0000-000000000011', 2026, 1, '{"năm":2026}', sha256(convert_to('{"năm":2026}', 'UTF8')), :'nguoi');
SELECT pg_temp.must_fail('Báo cáo đã chốt không sửa được', $q$
  UPDATE compliance.report SET reason = 'x' WHERE id = '92000000-0000-0000-0000-000000000011' $q$, 'P0001');
SELECT pg_temp.must_fail('Báo cáo đã chốt không xoá được', $q$
  DELETE FROM compliance.report WHERE id = '92000000-0000-0000-0000-000000000011' $q$, 'P0001');
SELECT pg_temp.must_fail('SHA-256 phải khớp ảnh chụp', $q$
  INSERT INTO compliance.report (year, revision, snapshot, sha256, reason, closed_by)
  VALUES (2026, 2, '{}', sha256('khac'), 'x', '00000000-0000-0000-0000-000000000001') $q$, '23514');
SELECT pg_temp.must_fail('Bản chốt lại phải có lý do', $q$
  INSERT INTO compliance.report (year, revision, snapshot, sha256, closed_by)
  VALUES (2026, 2, '{}', sha256('{}'), '00000000-0000-0000-0000-000000000001') $q$, '23514');

INSERT INTO compliance.delivery (id, name, kinds, published_from, published_to, created_by) VALUES
  ('92000000-0000-0000-0000-000000000021', 'Đợt mẫu', '{thesis}', '2026-01-01', '2026-12-31', :'nguoi');
INSERT INTO compliance.delivery_item (delivery_id, instance_id, status) VALUES
  ('92000000-0000-0000-0000-000000000021', '92000000-0000-0000-0000-0000000000b1', 'excluded');
SELECT pg_temp.must_fail('Tài liệu bị loại khỏi gói thì không gửi toàn văn được', $q$
  UPDATE compliance.delivery_item SET fulltext_basis = 'Tác giả đồng ý bằng văn bản', approved_by = '00000000-0000-0000-0000-000000000001'
   WHERE delivery_id = '92000000-0000-0000-0000-000000000021' $q$, '23514');
SELECT pg_temp.must_fail('Chưa dựng gói thì không ghi "đã gửi" được', $q$
  UPDATE compliance.delivery SET state = 'sent', sent_at = now() WHERE id = '92000000-0000-0000-0000-000000000021' $q$, '23514');
SELECT pg_temp.must_fail('Xác nhận phải có số biên nhận', $q$
  UPDATE compliance.delivery SET state = 'confirmed', sent_at = now(), package_sha256 = sha256('x') WHERE id = '92000000-0000-0000-0000-000000000021' $q$, '23514');

SELECT pg_temp.must_fail('Luận án "đã nộp" phải có số biên nhận và ngày', $q$
  INSERT INTO compliance.thesis_deposit (instance_id, state, updated_by)
  VALUES ('92000000-0000-0000-0000-0000000000b1', 'submitted', '00000000-0000-0000-0000-000000000001') $q$, '23514');
SELECT pg_temp.must_fail('Luận án "không áp dụng" phải có lý do', $q$
  INSERT INTO compliance.thesis_deposit (instance_id, state, updated_by)
  VALUES ('92000000-0000-0000-0000-0000000000b1', 'not_applicable', '00000000-0000-0000-0000-000000000001') $q$, '23514');
INSERT INTO compliance.thesis_deposit (instance_id, state, receipt_no, submitted_on, updated_by) VALUES
  ('92000000-0000-0000-0000-0000000000b1', 'submitted', 'BN-1', '2026-12-01', :'nguoi');
INSERT INTO catalog.collection (id, code, name) VALUES ('92000000-0000-0000-0000-0000000000c1', 'mau-92', '{"vi":"Nội sinh"}');
INSERT INTO compliance.internal_collection (collection_id, created_by) VALUES ('92000000-0000-0000-0000-0000000000c1', :'nguoi');

-- Trường 2 cũng có dữ liệu của mình và không trỏ được sang trường 1.
SET LOCAL app.tenant_id = '0000000b-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Trường 2 không thấy ngưỡng, báo cáo, đợt gửi của trường 1',
  NOT EXISTS (SELECT FROM compliance.standard) AND NOT EXISTS (SELECT FROM compliance.report) AND NOT EXISTS (SELECT FROM compliance.delivery));
INSERT INTO compliance.standard (indicator, document, clause, threshold, applies_from) VALUES ('seats', 'Văn bản mẫu', 'Điều 1', 7, '2023-09-01');
SELECT pg_temp.must_fail('Trường 2 không đưa được tài liệu của trường 1 vào danh sách nộp', $q$
  INSERT INTO compliance.thesis_deposit (instance_id, state, updated_by)
  VALUES ('92000000-0000-0000-0000-0000000000b1', 'not_submitted', '00000000-0000-0000-0000-000000000001') $q$, '23503');
SET LOCAL app.tenant_id = '0000000a-0000-0000-0000-000000000000';
