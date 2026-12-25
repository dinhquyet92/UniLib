-- Mượn trả bản in (docs/14)
INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-0000000000a1', now() + interval '14 days', '{}');
SELECT pg_temp.must_fail('Một cuốn không cho hai người mượn cùng lúc', $q$
  INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000002',
   '00000000-0000-0000-0000-0000000000a1', now() + interval '14 days', '{}') $q$, '23505');
SELECT pg_temp.must_fail('Không ẩn danh hoá lượt mượn chưa trả', $q$
  UPDATE circulation.loan SET person_id = NULL $q$, '23514');
SELECT pg_temp.must_fail('Trả sách không thể trước lúc mượn', $q$
  UPDATE circulation.loan SET returned_at = checked_out_at - interval '1 day' $q$, '23514');
SELECT pg_temp.must_fail('Số lần gia hạn không âm', $q$
  UPDATE circulation.loan SET renewals = -1 $q$, '23514');
SELECT pg_temp.must_fail('Đóng lượt mượn phải ghi là trả hay mất', $q$
  UPDATE circulation.loan SET returned_at = now() $q$, '23514');
SELECT pg_temp.must_fail('Luật mượn: trần phạt không nhỏ hơn mức phạt một ngày', $q$
  INSERT INTO circulation.rule (priority, max_loans, loan_days, max_renewals, fine_per_day, fine_cap)
  VALUES (1, 5, 14, 2, 5000, 1000) $q$, '23514');
INSERT INTO catalog.item (id, instance_id, library_id, barcode) VALUES
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b1',
   '00000000-0000-0000-0000-0000000000a1', 'BC0002');
SELECT pg_temp.must_fail('Cuốn đang có người mượn thì không giữ cho người đặt trước được', $q$
  INSERT INTO circulation.hold (instance_id, person_id, pickup_library, item_id, state, pickup_until) VALUES
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000002',
   '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'ready', now() + interval '3 days') $q$, 'UL202');
INSERT INTO circulation.hold (instance_id, person_id, pickup_library, item_id, state, pickup_until) VALUES
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000002',
   '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c2', 'ready', now() + interval '3 days');
SELECT pg_temp.must_fail('Cuốn đang giữ cho người đặt trước thì người khác không mượn được', $q$
  INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000003',
   '00000000-0000-0000-0000-0000000000a1', now() + interval '14 days', '{}') $q$, 'UL201');
INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000002',
   '00000000-0000-0000-0000-0000000000a1', now() + interval '14 days', '{}');
SELECT pg_temp.must_be('Chính người đặt trước mượn được cuốn đang giữ cho mình',
  (SELECT count(*) FROM circulation.loan WHERE item_id = '00000000-0000-0000-0000-0000000000c2') = 1);
UPDATE circulation.hold SET state = 'fulfilled' WHERE item_id = '00000000-0000-0000-0000-0000000000c2';
INSERT INTO circulation.ledger (person_id, loan_id, kind, amount)
  SELECT person_id, id, 'fine', 2000 FROM circulation.loan WHERE item_id = '00000000-0000-0000-0000-0000000000c2';
SELECT pg_temp.must_fail('Một lượt mượn chỉ bị phạt quá hạn một lần', $q$
  INSERT INTO circulation.ledger (person_id, loan_id, kind, amount)
  SELECT person_id, id, 'fine', 2000 FROM circulation.loan WHERE item_id = '00000000-0000-0000-0000-0000000000c2' $q$, '23505');

-- Sổ phí phạt chỉ thêm
INSERT INTO circulation.ledger (person_id, kind, amount) VALUES
  ('00000000-0000-0000-0000-000000000001', 'fine', 5000);
SELECT pg_temp.must_fail('Sổ phí phạt không xoá được', 'DELETE FROM circulation.ledger', 'P0001');
SELECT pg_temp.must_fail('Khoản thanh toán không được ghi dương', $q$
  INSERT INTO circulation.ledger (person_id, kind, amount) VALUES
  ('00000000-0000-0000-0000-000000000001', 'payment', 5000) $q$, '23514');

SELECT pg_temp.must_fail('Luật mượn: chỉ nhắc trước hạn tối đa 30 ngày', $q$
  INSERT INTO circulation.rule (priority, max_loans, loan_days, max_renewals, remind_days)
  VALUES (1, 5, 14, 2, 31) $q$, '23514');
INSERT INTO circulation.calendar (library_id, day) VALUES ('00000000-0000-0000-0000-0000000000a1', '2030-01-01');
SELECT pg_temp.must_fail('Lịch nghỉ: mỗi ngày của cơ sở một dòng', $q$
  INSERT INTO circulation.calendar (library_id, day) VALUES ('00000000-0000-0000-0000-0000000000a1', '2030-01-01') $q$, '23505');

INSERT INTO circulation.override (id, person_id, item_id, blocks, reason, requested_by) VALUES
  ('40000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-0000000000c1', '{has_debt}', 'lý do', '00000000-0000-0000-0000-000000000002');
SELECT pg_temp.must_fail('Ghi đè chặn: người xin không tự duyệt được', $q$
  UPDATE circulation.override SET state = 'approved', decided_by = requested_by, decided_at = now()
   WHERE id = '40000000-0000-0000-0000-000000000001' $q$, '23514');
SELECT pg_temp.must_fail('Ghi đè chặn: chỉ cho các lý do ghi đè được', $q$
  UPDATE circulation.override SET blocks = '{patron_inactive}' WHERE id = '40000000-0000-0000-0000-000000000001' $q$, '23514');

INSERT INTO iam.library (id, code, name) VALUES ('00000000-0000-0000-0000-0000000000a9', 'DC', '{"vi":"Cơ sở điều chuyển"}');
INSERT INTO catalog.item (id, instance_id, library_id, barcode) VALUES
  ('00000000-0000-0000-0000-0000000000c9', '00000000-0000-0000-0000-0000000000b1',
   '00000000-0000-0000-0000-0000000000a9', 'BC0009');
INSERT INTO circulation.transfer (item_id, from_library, to_library) VALUES
  ('00000000-0000-0000-0000-0000000000c9', '00000000-0000-0000-0000-0000000000a9', '00000000-0000-0000-0000-0000000000a1');
SELECT pg_temp.must_fail('Điều chuyển: mỗi cuốn chỉ đi một nơi một lúc', $q$
  INSERT INTO circulation.transfer (item_id, from_library, to_library) VALUES
  ('00000000-0000-0000-0000-0000000000c9', '00000000-0000-0000-0000-0000000000a9', '00000000-0000-0000-0000-0000000000a1') $q$, '23505');
SELECT pg_temp.must_fail('Điều chuyển: cuốn đang đi thì không cho mượn được', $q$
  INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('00000000-0000-0000-0000-0000000000c9', '00000000-0000-0000-0000-000000000003',
   '00000000-0000-0000-0000-0000000000a1', now() + interval '14 days', '{}') $q$, 'UL204');
SELECT pg_temp.must_fail('Điều chuyển: hai cơ sở phải khác nhau', $q$
  UPDATE circulation.transfer SET to_library = from_library $q$, '23514');
SELECT pg_temp.must_fail('Điều chuyển: chưa gửi thì chưa nhận', $q$
  UPDATE circulation.transfer SET state = 'received', received_at = now() $q$, '23514');
