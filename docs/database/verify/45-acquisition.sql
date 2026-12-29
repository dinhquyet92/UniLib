-- Mua bổ sung
INSERT INTO iam.org_unit (code, name) VALUES ('K45', '{"vi":"Khoa thử"}');
INSERT INTO acquisition.budget (unit_code, year, amount) VALUES ('K45', 2026, 1000);
SELECT pg_temp.must_fail('Ngân sách không âm',
  $q$ UPDATE acquisition.budget SET amount = -1 WHERE unit_code = 'K45' $q$, '23514');
SELECT pg_temp.must_fail('Ngân sách phải thuộc khoa có thật',
  $q$ INSERT INTO acquisition.budget (unit_code, year, amount) VALUES ('KHONGCO', 2026, 1) $q$, '23503');
INSERT INTO acquisition.purchase_order (id, vendor, created_by)
  VALUES ('45000000-0000-0000-0000-000000000001', 'NCC', '00000000-0000-0000-0000-000000000001');
INSERT INTO acquisition.request (id, unit_code, title, quantity, unit_price, created_by)
  VALUES ('45000000-0000-0000-0000-000000000002', 'K45', 'Sách thử', 2, 100, '00000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_fail('Đề nghị đã duyệt phải có năm ngân sách',
  $q$ UPDATE acquisition.request SET status = 'approved' WHERE id = '45000000-0000-0000-0000-000000000002' $q$, '23514');
SELECT pg_temp.must_fail('Đã đặt thì phải thuộc một đơn',
  $q$ UPDATE acquisition.request SET status = 'ordered', year = 2026, decided_at = now() WHERE id = '45000000-0000-0000-0000-000000000002' $q$, '23514');
INSERT INTO acquisition.receipt (request_id, quantity, unit_price, request_key, received_by)
  VALUES ('45000000-0000-0000-0000-000000000002', 1, 100, 'k45', '00000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_fail('Một khoá nhận chỉ dùng một lần',
  $q$ INSERT INTO acquisition.receipt (request_id, quantity, unit_price, request_key, received_by)
      VALUES ('45000000-0000-0000-0000-000000000002', 1, 100, 'k45', '00000000-0000-0000-0000-000000000001') $q$, '23505');

-- Nhà cung cấp
INSERT INTO acquisition.vendor (id, code, name) VALUES ('45000000-0000-0000-0000-0000000000a1', 'NXB1', 'Nhà xuất bản thử');
SELECT pg_temp.must_fail('Mã nhà cung cấp không trùng',
  $q$ INSERT INTO acquisition.vendor (code, name) VALUES ('NXB1', 'Khác') $q$, '23505');
SELECT pg_temp.must_fail('Loại nhà cung cấp phải hợp lệ',
  $q$ INSERT INTO acquisition.vendor (code, name, kind) VALUES ('NXB2', 'X', 'la') $q$, '23514');
SELECT pg_temp.must_fail('Định dạng đơn phải hợp lệ',
  $q$ INSERT INTO acquisition.vendor (code, name, order_format) VALUES ('NXB3', 'X', 'xml') $q$, '23514');
