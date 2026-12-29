-- Kiểm soát tên tác giả, đề mục: phần mở rộng, tham chiếu, nhật ký gộp, khung phân loại.
INSERT INTO catalog.instance (id, kind, title) VALUES
  ('22000000-0000-0000-0000-000000000001', 'book', 'Sách có đề mục'),
  ('22000000-0000-0000-0000-000000000002', 'book', 'Sách sẽ bị xoá');
INSERT INTO catalog.authority (id, kind, label) VALUES
  ('22000000-0000-0000-0000-0000000000a1', 'subject', 'Đại số 22'),
  ('22000000-0000-0000-0000-0000000000a2', 'subject', 'Đại số học 22'),
  ('22000000-0000-0000-0000-0000000000a3', 'subject', 'Tạm 22');
INSERT INTO catalog.authority_ext (authority_id, note) VALUES ('22000000-0000-0000-0000-0000000000a1', 'x');
SELECT pg_temp.must_fail('Mỗi tên kiểm soát có tối đa một dòng mở rộng', $q$
  INSERT INTO catalog.authority_ext (authority_id) VALUES ('22000000-0000-0000-0000-0000000000a1') $q$, '23505');
SELECT pg_temp.must_fail('Nguồn của tên kiểm soát thuộc danh sách cố định', $q$
  INSERT INTO catalog.authority_ext (authority_id, source) VALUES ('22000000-0000-0000-0000-0000000000a2', 'web') $q$, '23514');

SELECT pg_temp.must_fail('Tên kiểm soát không tham chiếu tới chính nó', $q$
  INSERT INTO catalog.authority_ref (from_id, to_id, kind) VALUES
  ('22000000-0000-0000-0000-0000000000a1', '22000000-0000-0000-0000-0000000000a1', 'see_also') $q$, '23514');
INSERT INTO catalog.authority_ref (from_id, to_id, kind) VALUES
  ('22000000-0000-0000-0000-0000000000a1', '22000000-0000-0000-0000-0000000000a3', 'narrower'),
  ('22000000-0000-0000-0000-0000000000a3', '22000000-0000-0000-0000-0000000000a1', 'broader');
SELECT pg_temp.must_fail('Hai tên kiểm soát chỉ có một quan hệ', $q$
  INSERT INTO catalog.authority_ref (from_id, to_id, kind) VALUES
  ('22000000-0000-0000-0000-0000000000a1', '22000000-0000-0000-0000-0000000000a3', 'see_also') $q$, '23505');
DELETE FROM catalog.authority WHERE id = '22000000-0000-0000-0000-0000000000a3';
SELECT pg_temp.must_be('Xoá một tên thì tham chiếu hai chiều đi theo',
  NOT EXISTS (SELECT FROM catalog.authority_ref WHERE from_id = '22000000-0000-0000-0000-0000000000a1'));

SELECT pg_temp.must_fail('Không gộp một tên vào chính nó', $q$
  INSERT INTO catalog.authority_merge (kind, from_id, into_id, from_snapshot, into_variants_before, added, counts, merged_by) VALUES
  ('subject', '22000000-0000-0000-0000-0000000000a1', '22000000-0000-0000-0000-0000000000a1', '{}', '{}', '{}', '{}', '00000000-0000-0000-0000-000000000001') $q$, '23514');
SELECT pg_temp.must_fail('Lần gộp phải có bản chụp để hoàn tác', $q$
  INSERT INTO catalog.authority_merge (kind, from_id, into_id, into_variants_before, added, counts, merged_by) VALUES
  ('subject', '22000000-0000-0000-0000-0000000000a2', '22000000-0000-0000-0000-0000000000a1', '{}', '{}', '{}', '00000000-0000-0000-0000-000000000001') $q$, '23502');
INSERT INTO catalog.authority_merge (id, kind, from_id, into_id, from_snapshot, into_variants_before, added, counts, merged_by) VALUES
  ('22000000-0000-0000-0000-0000000000e1', 'subject', '22000000-0000-0000-0000-0000000000a2', '22000000-0000-0000-0000-0000000000a1',
   '{"authority":{}}', '{}', '{}', '{}', '00000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_fail('Một tên chỉ đang bị gộp vào một nơi', $q$
  INSERT INTO catalog.authority_merge (kind, from_id, into_id, from_snapshot, into_variants_before, added, counts, merged_by) VALUES
  ('subject', '22000000-0000-0000-0000-0000000000a2', '22000000-0000-0000-0000-0000000000a1', '{}', '{}', '{}', '{}', '00000000-0000-0000-0000-000000000001') $q$, '23505');
SELECT pg_temp.must_fail('Đã hoàn tác thì phải ghi thời điểm', $q$
  UPDATE catalog.authority_merge SET state = 'undone' WHERE id = '22000000-0000-0000-0000-0000000000e1' $q$, '23514');
INSERT INTO catalog.authority_merge_link (merge_id, relation, instance_id, position, display_name) VALUES
  ('22000000-0000-0000-0000-0000000000e1', 'contribution', '22000000-0000-0000-0000-000000000001', 1, 'Nguyễn A'),
  ('22000000-0000-0000-0000-0000000000e1', 'subject', '22000000-0000-0000-0000-000000000001', 0, NULL),
  ('22000000-0000-0000-0000-0000000000e1', 'subject', '22000000-0000-0000-0000-000000000002', 0, NULL);
SELECT pg_temp.must_fail('Vết của người tham gia phải kèm tên ghi trên tài liệu', $q$
  INSERT INTO catalog.authority_merge_link (merge_id, relation, instance_id, position) VALUES
  ('22000000-0000-0000-0000-0000000000e1', 'contribution', '22000000-0000-0000-0000-000000000001', 2) $q$, '23514');
DELETE FROM catalog.instance WHERE id = '22000000-0000-0000-0000-000000000002';
SELECT pg_temp.must_be('Vết gộp không cản việc xoá biểu ghi, và đi theo biểu ghi',
  (SELECT count(*) FROM catalog.authority_merge_link WHERE merge_id = '22000000-0000-0000-0000-0000000000e1') = 2);

INSERT INTO catalog.class_scheme (code, name) VALUES ('local', 'Khung của trường');
INSERT INTO catalog.class_node (scheme, notation, caption, parent_notation) VALUES ('local', '510', 'Toán học', NULL), ('local', '512', 'Đại số', '510');
SELECT pg_temp.must_fail('Mục phân loại phải có mục cha thật', $q$
  INSERT INTO catalog.class_node (scheme, notation, caption, parent_notation) VALUES ('local', '999', 'x', '99') $q$, '23503');
SELECT pg_temp.must_fail('Khung phân loại thuộc danh sách cố định', $q$ INSERT INTO catalog.class_scheme (code, name) VALUES ('lcc', 'x') $q$, '23514');

-- Trường 2 có dữ liệu ở cùng các bảng, để 99-ranh-gioi.sql so ranh giới.
SET LOCAL app.tenant_id = '0000000b-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Trường 2 không thấy tên kiểm soát, nhật ký gộp của trường 1',
  NOT EXISTS (SELECT FROM catalog.authority_ext) AND NOT EXISTS (SELECT FROM catalog.authority_merge) AND NOT EXISTS (SELECT FROM catalog.authority_merge_link));
INSERT INTO catalog.authority (id, kind, label) VALUES
  ('22000000-0000-0000-0000-0000000000b1', 'subject', 'Đại số 22'), ('22000000-0000-0000-0000-0000000000b2', 'subject', 'Hình học 22');
INSERT INTO catalog.authority_ext (authority_id) VALUES ('22000000-0000-0000-0000-0000000000b1');
INSERT INTO catalog.authority_ref (from_id, to_id, kind) VALUES
  ('22000000-0000-0000-0000-0000000000b1', '22000000-0000-0000-0000-0000000000b2', 'see_also');
SELECT pg_temp.must_fail('Tham chiếu không trỏ được sang tên của trường khác', $q$
  INSERT INTO catalog.authority_ref (from_id, to_id, kind) VALUES
  ('22000000-0000-0000-0000-0000000000b1', '22000000-0000-0000-0000-0000000000a1', 'see_also') $q$, '23503');
INSERT INTO catalog.class_scheme (code, name) VALUES ('local', 'Khung của trường 2');
