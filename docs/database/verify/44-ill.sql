-- Liên thư viện. Bạn đọc nhờ mượn: Bạn đọc 1; thủ thư liên thư viện: Bạn đọc 3; người lạ: Bạn đọc 2.
INSERT INTO iam.role_grant (person_id, role) VALUES ('00000000-0000-0000-0000-000000000003', 'ill_librarian');
INSERT INTO iam.library (id, code, name) VALUES ('44000000-0000-0000-0000-0000000000a1', 'ILL', '{"vi":"Cơ sở liên thư viện"}');
INSERT INTO catalog.item (id, instance_id, library_id, barcode) VALUES
  ('44000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1', '44000000-0000-0000-0000-0000000000a1', 'ILL0001'),
  ('44000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b1', '44000000-0000-0000-0000-0000000000a1', 'ILL0002');
INSERT INTO ill.partner (id, name) VALUES ('44000000-0000-0000-0000-0000000000f1', 'Thư viện đối tác');

SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000001', true) \g /dev/null
INSERT INTO ill.request (id, role, kind, person_id, title, request_key) VALUES
  ('44000000-0000-0000-0000-000000000001', 'borrower', 'loan', '00000000-0000-0000-0000-000000000001', 'Sách cần mượn', 'khoa-0001');
INSERT INTO ill.event (request_id, state, actor_kind) VALUES ('44000000-0000-0000-0000-000000000001', 'requested', 'reader');
SELECT pg_temp.must_fail('ILL: một khoá chỉ tạo một yêu cầu', $q$
  INSERT INTO ill.request (role, kind, person_id, title, request_key) VALUES
  ('borrower', 'loan', '00000000-0000-0000-0000-000000000001', 'x', 'khoa-0001') $q$, '23505');
SELECT pg_temp.must_fail('ILL: không xin hộ người khác', $q$
  INSERT INTO ill.request (role, kind, person_id, title, request_key) VALUES
  ('borrower', 'loan', '00000000-0000-0000-0000-000000000002', 'x', 'khoa-0002') $q$, '42501');
SELECT pg_temp.must_be('ILL: chủ yêu cầu thấy của mình', (SELECT count(*) FROM ill.request) = 1 AND (SELECT count(*) FROM ill.event) = 1);
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000002', true) \g /dev/null
SELECT pg_temp.must_be('ILL: bạn đọc khác không thấy yêu cầu hay nhật ký',
  NOT EXISTS (SELECT FROM ill.request) AND NOT EXISTS (SELECT FROM ill.event));

SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000003', true) \g /dev/null
SELECT pg_temp.must_be('ILL: thủ thư liên thư viện thấy', (SELECT count(*) FROM ill.request) = 1);
SELECT pg_temp.must_fail('ILL: mượn cho bạn đọc thì phải có bạn đọc', $q$
  INSERT INTO ill.request (role, kind, title, request_key) VALUES ('borrower', 'loan', 'x', 'khoa-0003') $q$, '23514');
SELECT pg_temp.must_fail('ILL: không bỏ bước', $q$
  UPDATE ill.request SET state = 'shipped' WHERE id = '44000000-0000-0000-0000-000000000001' $q$, 'UL207');
SELECT pg_temp.must_fail('ILL: yêu cầu mới bắt đầu từ requested', $q$
  INSERT INTO ill.request (role, kind, state, library_id, partner_id, title, request_key) VALUES
  ('lender', 'copy', 'approved', '44000000-0000-0000-0000-0000000000a1', '44000000-0000-0000-0000-0000000000f1', 'x', 'khoa-0004') $q$, 'UL207');
SELECT pg_temp.must_fail('ILL: duyệt thì phải có cơ sở và đối tác', $q$
  UPDATE ill.request SET state = 'approved' WHERE id = '44000000-0000-0000-0000-000000000001' $q$, '23514');
SELECT pg_temp.must_fail('ILL: huỷ thì phải có lý do', $q$
  UPDATE ill.request SET state = 'cancelled', closed_at = now() WHERE id = '44000000-0000-0000-0000-000000000001' $q$, '23514');
SELECT pg_temp.must_fail('ILL: chưa đóng thì không ẩn danh', $q$
  UPDATE ill.request SET person_id = NULL, anonymized_at = now() WHERE id = '44000000-0000-0000-0000-000000000001' $q$, '23514');
SELECT pg_temp.must_fail('ILL: nhật ký trạng thái chỉ thêm', 'UPDATE ill.event SET state = ''approved''', 'P0001');

-- Cho thư viện ngoài mượn, và quầy mượn trả.
INSERT INTO ill.request (id, role, kind, library_id, partner_id, title, request_key) VALUES
  ('44000000-0000-0000-0000-000000000002', 'lender', 'loan', '44000000-0000-0000-0000-0000000000a1', '44000000-0000-0000-0000-0000000000f1', 'Giải tích 1', 'khoa-0005'),
  ('44000000-0000-0000-0000-000000000003', 'lender', 'loan', '44000000-0000-0000-0000-0000000000a1', '44000000-0000-0000-0000-0000000000f1', 'Giải tích 1', 'khoa-0006');
UPDATE ill.request SET state = 'approved', item_id = '44000000-0000-0000-0000-0000000000c1' WHERE id = '44000000-0000-0000-0000-000000000002';
SELECT pg_temp.must_fail('ILL: một cuốn chỉ hứa cho một nơi', $q$
  UPDATE ill.request SET state = 'approved', item_id = '44000000-0000-0000-0000-0000000000c1' WHERE id = '44000000-0000-0000-0000-000000000003' $q$, '23505');
-- Người ở quầy không có vai trò liên thư viện: trigger vẫn phải thấy yêu cầu cho mượn.
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000002', true) \g /dev/null
CREATE TEMP TABLE muon_cuon_ill AS SELECT $q$
  INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('44000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000002',
   '44000000-0000-0000-0000-0000000000a1', now() + interval '14 days', '{}') $q$::text AS stmt;
SELECT pg_temp.must_fail('ILL: cuốn đã hứa cho đối tác thì quầy không cho mượn được', stmt, 'UL206') FROM muon_cuon_ill;
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000003', true) \g /dev/null
UPDATE ill.request SET state = 'shipped' WHERE id = '44000000-0000-0000-0000-000000000002';
UPDATE ill.request SET state = 'received' WHERE id = '44000000-0000-0000-0000-000000000002';
SELECT pg_temp.must_fail('ILL: đối tác đang giữ sách thì quầy vẫn không cho mượn được', stmt, 'UL206') FROM muon_cuon_ill;
INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('44000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000002', '44000000-0000-0000-0000-0000000000a1', now() + interval '14 days', '{}');
SELECT pg_temp.must_fail('ILL: cuốn bạn đọc đang mượn thì không cho đối tác mượn được', $q$
  UPDATE ill.request SET state = 'approved', item_id = '44000000-0000-0000-0000-0000000000c2' WHERE id = '44000000-0000-0000-0000-000000000003' $q$, 'UL206');
UPDATE ill.request SET state = 'returned', closed_at = now() WHERE id = '44000000-0000-0000-0000-000000000002';
DO $$ BEGIN EXECUTE (SELECT stmt FROM muon_cuon_ill); END $$;
SELECT pg_temp.must_be('ILL: đối tác trả rồi thì bạn đọc mượn lại được',
  EXISTS (SELECT FROM circulation.loan WHERE item_id = '44000000-0000-0000-0000-0000000000c1'));

-- Thủ thư chỉ của một cơ sở không thấy yêu cầu của cơ sở khác; việc nền ẩn danh được.
UPDATE ill.request SET state = 'approved', library_id = '44000000-0000-0000-0000-0000000000a1', partner_id = '44000000-0000-0000-0000-0000000000f1'
 WHERE id = '44000000-0000-0000-0000-000000000001';
UPDATE iam.role_grant SET library_id = '00000000-0000-0000-0000-0000000000a1'
 WHERE person_id = '00000000-0000-0000-0000-000000000003' AND role = 'ill_librarian';
SELECT pg_temp.must_be('ILL: thủ thư của cơ sở khác không thấy bạn đọc nhờ mượn gì', NOT EXISTS (SELECT FROM ill.request WHERE role = 'borrower'));
DELETE FROM iam.role_grant WHERE person_id = '00000000-0000-0000-0000-000000000003' AND role = 'ill_librarian';
SELECT set_config('app.person_id', '', true) \g /dev/null
RESET ROLE;
SET LOCAL ROLE unilib_worker;
UPDATE ill.request SET state = 'cancelled', reason = 'x', closed_at = now() WHERE id = '44000000-0000-0000-0000-000000000001';
UPDATE ill.request SET person_id = NULL, reason = NULL, anonymized_at = now() WHERE id = '44000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_be('ILL: việc nền ẩn danh được yêu cầu đã đóng',
  (SELECT person_id IS NULL FROM ill.request WHERE id = '44000000-0000-0000-0000-000000000001'));
RESET ROLE;
