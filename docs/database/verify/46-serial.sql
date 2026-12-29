-- Tạp chí định kỳ
INSERT INTO catalog.instance (id, kind, title) VALUES ('46000000-0000-0000-0000-0000000000b1', 'journal', 'Tạp chí thử');
INSERT INTO serial.subscription (id, instance_id, vendor_id, library_id, starts_on, created_by) VALUES
  ('46000000-0000-0000-0000-000000000001', '46000000-0000-0000-0000-0000000000b1', '45000000-0000-0000-0000-0000000000a1',
   '00000000-0000-0000-0000-0000000000a1', '2026-01-01', '00000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_fail('Đăng ký phải trỏ nhà cung cấp có thật', $q$
  INSERT INTO serial.subscription (instance_id, vendor_id, library_id, starts_on, created_by) VALUES
  ('46000000-0000-0000-0000-0000000000b1', '46000000-0000-0000-0000-0000000000ff', '00000000-0000-0000-0000-0000000000a1', '2026-01-01', '00000000-0000-0000-0000-000000000001') $q$, '23503');
SELECT pg_temp.must_fail('Hạn đăng ký không trước ngày bắt đầu', $q$
  UPDATE serial.subscription SET ends_on = '2025-12-31' $q$, '23514');
SELECT pg_temp.must_fail('Loại mượn phải hợp lệ', $q$
  UPDATE serial.subscription SET loan_type = 'la' $q$, '23514');
INSERT INTO serial.pattern (subscription_id, freq_unit, first_expected) VALUES ('46000000-0000-0000-0000-000000000001', 'month', '2026-01-15');
SELECT pg_temp.must_fail('Tháng bỏ qua phải từ 1 đến 12', $q$
  UPDATE serial.pattern SET skip_months = '{13}' $q$, '23514');
SELECT pg_temp.must_fail('Mỗi đăng ký chỉ một chu kỳ', $q$
  INSERT INTO serial.pattern (subscription_id, freq_unit, first_expected) VALUES ('46000000-0000-0000-0000-000000000001', 'week', '2026-01-15') $q$, '23505');
INSERT INTO serial.issue (id, subscription_id, seq, enum1, enum2, label, expected_on) VALUES
  ('46000000-0000-0000-0000-0000000000e1', '46000000-0000-0000-0000-000000000001', 1, 1, 1, 'v.1 no.1', '2026-01-15');
SELECT pg_temp.must_fail('Một số báo không sinh hai lần', $q$
  INSERT INTO serial.issue (subscription_id, seq, enum1, enum2, label, expected_on) VALUES
  ('46000000-0000-0000-0000-000000000001', 2, 1, 1, 'v.1 no.1', '2026-01-15') $q$, '23505');
SELECT pg_temp.must_fail('Số đã nhận phải có ngày nhận', $q$
  UPDATE serial.issue SET status = 'arrived' WHERE id = '46000000-0000-0000-0000-0000000000e1' $q$, '23514');
SELECT pg_temp.must_fail('Số thiếu phải có lý do', $q$
  UPDATE serial.issue SET status = 'missing' WHERE id = '46000000-0000-0000-0000-0000000000e1' $q$, '23514');
SELECT pg_temp.must_fail('Bản in chỉ gắn với số đã nhận', $q$
  UPDATE serial.issue SET item_id = '00000000-0000-0000-0000-0000000000c1' WHERE id = '46000000-0000-0000-0000-0000000000e1' $q$, '23514');
UPDATE serial.issue SET status = 'arrived', received_on = '2026-01-16', receive_key = 'k46' WHERE id = '46000000-0000-0000-0000-0000000000e1';
SELECT pg_temp.must_fail('Một khoá nhận chỉ dùng một lần', $q$
  INSERT INTO serial.issue (subscription_id, seq, enum1, enum2, label, expected_on, status, received_on, receive_key) VALUES
  ('46000000-0000-0000-0000-000000000001', 2, 1, 2, 'v.1 no.2', '2026-02-15', 'arrived', '2026-02-16', 'k46') $q$, '23505');
INSERT INTO serial.binding (id, subscription_id, volume_label) VALUES ('46000000-0000-0000-0000-0000000000d1', '46000000-0000-0000-0000-000000000001', 'v.1');
SELECT pg_temp.must_fail('Tập đã đóng phải có ngày về', $q$
  UPDATE serial.binding SET status = 'bound', sent_on = '2026-03-01' $q$, '23514');
SELECT pg_temp.must_fail('Gửi đóng phải có ngày gửi', $q$
  UPDATE serial.binding SET status = 'out' $q$, '23514');
SELECT pg_temp.must_fail('Chỉ số đã đóng tập mới gắn vào tập', $q$
  UPDATE serial.issue SET binding_id = '46000000-0000-0000-0000-0000000000d1' WHERE id = '46000000-0000-0000-0000-0000000000e1' $q$, '23514');
INSERT INTO serial.claim (issue_id, vendor_id, sent_by) VALUES
  ('46000000-0000-0000-0000-0000000000e1', '45000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_fail('Kênh đòi số phải hợp lệ', $q$
  INSERT INTO serial.claim (issue_id, sent_by, channel) VALUES ('46000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000001', 'fax') $q$, '23514');
