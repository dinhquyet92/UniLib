-- Thu phí bằng chuyển khoản
INSERT INTO payment.account (bank_bin, bank_name, account_number, account_name, prefix)
VALUES ('970416', 'ACB', '257678859', 'THU VIEN MAU', 'TV');
SELECT pg_temp.must_fail('Mã ngân hàng gồm đúng 6 chữ số', $q$ UPDATE payment.account SET bank_bin = '97041' $q$, '23514');
INSERT INTO payment.reference (person_id, code) VALUES ('00000000-0000-0000-0000-000000000001', 'TVABCDEFGH');
SELECT pg_temp.must_fail('Hai bạn đọc không chung mã nộp phí',
  $q$ INSERT INTO payment.reference (person_id, code) VALUES ('00000000-0000-0000-0000-000000000002', 'TVABCDEFGH') $q$, '23505');
INSERT INTO circulation.ledger (id, person_id, kind, amount, external_ref) VALUES
  ('48000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000001', 'payment', -5000, 'bank:970416:V48');
INSERT INTO payment.transaction (id, bank_bin, account_number, bank_ref, amount, content, occurred_on, source)
VALUES ('48000000-0000-0000-0000-000000000001', '970416', '257678859', 'V48', 8000, 'nop phi', '2026-10-05', 'statement');
SELECT pg_temp.must_fail('Một số bút toán của tài khoản không vào hai lần', $q$
  INSERT INTO payment.transaction (bank_bin, account_number, bank_ref, amount, content, occurred_on, source)
  VALUES ('970416', '257678859', 'V48', 9000, '', '2026-10-05', 'statement') $q$, '23505');
SELECT pg_temp.must_fail('Đã ghi sổ thì phải có người nộp và bút toán',
  $q$ UPDATE payment.transaction SET status = 'posted', posted = 5000 WHERE id = '48000000-0000-0000-0000-000000000001' $q$, '23514');
SELECT pg_temp.must_fail('Bỏ qua phải ghi lý do',
  $q$ UPDATE payment.transaction SET status = 'ignored' WHERE id = '48000000-0000-0000-0000-000000000001' $q$, '23514');
UPDATE payment.transaction SET status = 'posted', posted = 5000, person_id = '00000000-0000-0000-0000-000000000001',
       ledger_id = '48000000-0000-0000-0000-0000000000a1' WHERE id = '48000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_fail('Đã ghi sổ thì không sửa số tiền',
  $q$ UPDATE payment.transaction SET amount = 9000 WHERE id = '48000000-0000-0000-0000-000000000001' $q$, 'UL480');
SELECT pg_temp.must_fail('Đã ghi sổ thì không xoá',
  $q$ DELETE FROM payment.transaction WHERE id = '48000000-0000-0000-0000-000000000001' $q$, 'UL480');
UPDATE payment.transaction SET excess_note = 'Đã hoàn tại quầy' WHERE id = '48000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_be('Đã ghi sổ vẫn ghi được cách xử lý tiền thừa',
  (SELECT excess_note IS NOT NULL FROM payment.transaction WHERE id = '48000000-0000-0000-0000-000000000001'));
