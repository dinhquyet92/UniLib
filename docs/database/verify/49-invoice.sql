-- Năm tài chính, quỹ, hoá đơn, đề nghị mua của bạn đọc
INSERT INTO acquisition.fiscal_year (year, starts_on, ends_on, status) VALUES (2026, '2026-01-01', '2026-12-31', 'open');
SELECT pg_temp.must_fail('Hai năm tài chính không chồng ngày', $q$
  INSERT INTO acquisition.fiscal_year (year, starts_on, ends_on) VALUES (2027, '2026-12-31', '2027-12-30') $q$, '23P01');
INSERT INTO acquisition.fiscal_year (year, starts_on, ends_on) VALUES (2027, '2027-01-01', '2027-12-31');
INSERT INTO acquisition.fund (id, fiscal_year, code, name, allocated) VALUES
  ('49000000-0000-0000-0000-000000000001', 2026, 'CHUNG', 'Quỹ chung', 1000),
  ('49000000-0000-0000-0000-000000000002', 2027, 'CHUNG', 'Quỹ chung 2027', 1000);
INSERT INTO acquisition.fund (id, fiscal_year, code, name, parent_id, allocated) VALUES
  ('49000000-0000-0000-0000-000000000003', 2026, 'TC', 'Tạp chí', '49000000-0000-0000-0000-000000000001', 400);
SELECT pg_temp.must_fail('Mã quỹ không trùng trong năm', $q$
  INSERT INTO acquisition.fund (fiscal_year, code, name) VALUES (2026, 'TC', 'X') $q$, '23505');
SELECT pg_temp.must_fail('Quỹ cha phải cùng năm', $q$
  INSERT INTO acquisition.fund (fiscal_year, code, name, parent_id) VALUES (2027, 'CON', 'X', '49000000-0000-0000-0000-000000000001') $q$, '23503');
SELECT pg_temp.must_fail('Quỹ không âm', $q$
  UPDATE acquisition.fund SET allocated = -1 WHERE code = 'TC' $q$, '23514');
SELECT pg_temp.must_fail('Quỹ không là cha của chính nó', $q$
  UPDATE acquisition.fund SET parent_id = id WHERE code = 'TC' $q$, '23514');
SELECT pg_temp.must_fail('Quỹ không có chu trình', $q$
  UPDATE acquisition.fund SET parent_id = '49000000-0000-0000-0000-000000000003' WHERE id = '49000000-0000-0000-0000-000000000001' $q$, '23514');
INSERT INTO acquisition.fund (id, fiscal_year, code, name, parent_id) VALUES
  ('49000000-0000-0000-0000-000000000004', 2026, 'TC1', 'Tạp chí 1', '49000000-0000-0000-0000-000000000003');
SELECT pg_temp.must_fail('Quỹ tối đa 3 cấp', $q$
  INSERT INTO acquisition.fund (fiscal_year, code, name, parent_id) VALUES (2026, 'TC2', 'X', '49000000-0000-0000-0000-000000000004') $q$, '23514');
INSERT INTO acquisition.request_fund (request_id, fund_id, assigned_by) VALUES
  ('45000000-0000-0000-0000-000000000002', '49000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_fail('Một đề nghị một quỹ', $q$
  INSERT INTO acquisition.request_fund (request_id, fund_id, assigned_by) VALUES
  ('45000000-0000-0000-0000-000000000002', '49000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001') $q$, '23505');
INSERT INTO acquisition.order_vendor (order_id, vendor_id) VALUES ('45000000-0000-0000-0000-000000000001', '45000000-0000-0000-0000-0000000000a1');
INSERT INTO acquisition.order_dispatch (order_id, format, exported_by, content_hash) VALUES
  ('45000000-0000-0000-0000-000000000001', 'csv', '00000000-0000-0000-0000-000000000001', repeat('a', 64));
SELECT pg_temp.must_fail('Băm tệp đơn phải đủ 64 ký tự', $q$
  INSERT INTO acquisition.order_dispatch (order_id, format, exported_by, content_hash) VALUES
  ('45000000-0000-0000-0000-000000000001', 'csv', '00000000-0000-0000-0000-000000000001', 'x') $q$, '23514');

INSERT INTO acquisition.invoice (id, vendor_id, invoice_no, invoice_date, fiscal_year, total, created_by) VALUES
  ('49000000-0000-0000-0000-0000000000a1', '45000000-0000-0000-0000-0000000000a1', 'HD1', '2026-03-01', 2026, 200, '00000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_fail('Số hoá đơn không trùng trong một nhà cung cấp', $q$
  INSERT INTO acquisition.invoice (vendor_id, invoice_no, invoice_date, fiscal_year, total, created_by) VALUES
  ('45000000-0000-0000-0000-0000000000a1', 'HD1', '2026-03-02', 2026, 1, '00000000-0000-0000-0000-000000000001') $q$, '23505');
SELECT pg_temp.must_fail('Hoá đơn không có năm tài chính thì bị chặn', $q$
  INSERT INTO acquisition.invoice (vendor_id, invoice_no, invoice_date, fiscal_year, total, created_by) VALUES
  ('45000000-0000-0000-0000-0000000000a1', 'HD2', '2026-03-02', 2030, 1, '00000000-0000-0000-0000-000000000001') $q$, '23503');
SELECT pg_temp.must_fail('Người duyệt khác người nhập', $q$
  UPDATE acquisition.invoice SET status = 'approved', approved_by = created_by, approved_at = now() WHERE invoice_no = 'HD1' $q$, '23514');
SELECT pg_temp.must_fail('Đã duyệt phải có người duyệt', $q$
  UPDATE acquisition.invoice SET status = 'approved' WHERE invoice_no = 'HD1' $q$, '23514');
SELECT pg_temp.must_fail('Đã trả phải có ngày trả', $q$
  UPDATE acquisition.invoice SET status = 'paid', approved_by = '00000000-0000-0000-0000-000000000002', approved_at = now() WHERE invoice_no = 'HD1' $q$, '23514');
SELECT pg_temp.must_fail('Hạn trả không trước ngày hoá đơn', $q$
  UPDATE acquisition.invoice SET due_date = '2026-02-01' WHERE invoice_no = 'HD1' $q$, '23514');
INSERT INTO acquisition.invoice_line (invoice_id, line_no, description, quantity, unit_price, amount, fund_id) VALUES
  ('49000000-0000-0000-0000-0000000000a1', 1, 'Tạp chí', 2, 100, 200, '49000000-0000-0000-0000-000000000003');
SELECT pg_temp.must_fail('Thành tiền bằng số lượng nhân đơn giá', $q$
  INSERT INTO acquisition.invoice_line (invoice_id, line_no, description, quantity, unit_price, amount, fund_id) VALUES
  ('49000000-0000-0000-0000-0000000000a1', 2, 'X', 2, 100, 199, '49000000-0000-0000-0000-000000000003') $q$, '23514');
SELECT pg_temp.must_fail('Một dòng chỉ nối một nguồn', $q$
  INSERT INTO acquisition.invoice_line (invoice_id, line_no, description, quantity, unit_price, amount, fund_id, request_id, subscription_id) VALUES
  ('49000000-0000-0000-0000-0000000000a1', 3, 'X', 1, 1, 1, '49000000-0000-0000-0000-000000000003',
   '45000000-0000-0000-0000-000000000002', '46000000-0000-0000-0000-000000000001') $q$, '23514');
SELECT pg_temp.must_fail('Số dòng không trùng trong hoá đơn', $q$
  INSERT INTO acquisition.invoice_line (invoice_id, line_no, description, fund_id, unit_price, amount) VALUES
  ('49000000-0000-0000-0000-0000000000a1', 1, 'X', '49000000-0000-0000-0000-000000000003', 1, 1) $q$, '23505');
SELECT pg_temp.must_fail('Dòng hoá đơn phải có quỹ có thật', $q$
  INSERT INTO acquisition.invoice_line (invoice_id, line_no, description, fund_id, unit_price, amount) VALUES
  ('49000000-0000-0000-0000-0000000000a1', 9, 'X', '49000000-0000-0000-0000-0000000000ff', 1, 1) $q$, '23503');

-- Đề nghị mua của bạn đọc: người đề nghị là Bạn đọc 1, thủ thư bổ sung là Bạn đọc 3, người lạ là Bạn đọc 2.
INSERT INTO iam.role_grant (person_id, role) VALUES ('00000000-0000-0000-0000-000000000003', 'acquisitions');
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000001', true) \g /dev/null
INSERT INTO acquisition.person_suggestion (id, person_id, request_key, kind, title, identifier, reason) VALUES
  ('49000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000001', 'k1', 'book', 'Sách đề nghị', '9780306406157', 'Cần cho môn học');
SELECT pg_temp.must_fail('Một khoá gửi chỉ dùng một lần', $q$
  INSERT INTO acquisition.person_suggestion (person_id, request_key, kind, title) VALUES
  ('00000000-0000-0000-0000-000000000001', 'k1', 'book', 'Khác') $q$, '23505');
SELECT pg_temp.must_fail('Loại đề nghị phải hợp lệ', $q$
  INSERT INTO acquisition.person_suggestion (person_id, request_key, kind, title) VALUES
  ('00000000-0000-0000-0000-000000000001', 'k2', 'la', 'Khác') $q$, '23514');
SELECT pg_temp.must_fail('Lý do tối đa 500 ký tự', $q$
  INSERT INTO acquisition.person_suggestion (person_id, request_key, kind, title, reason) VALUES
  ('00000000-0000-0000-0000-000000000001', 'k3', 'book', 'X', repeat('x', 501)) $q$, '23514');
SELECT pg_temp.must_fail('Không đề nghị hộ người khác', $q$
  INSERT INTO acquisition.person_suggestion (person_id, request_key, kind, title) VALUES
  ('00000000-0000-0000-0000-000000000002', 'k4', 'book', 'X') $q$, '42501');
SELECT pg_temp.must_fail('Từ chối phải có lý do', $q$
  UPDATE acquisition.person_suggestion SET status = 'declined', decided_at = now() $q$, '23514');
SELECT pg_temp.must_fail('Chấp nhận phải có đề nghị mua', $q$
  UPDATE acquisition.person_suggestion SET status = 'accepted', decided_at = now() $q$, '23514');
SELECT pg_temp.must_be('Đề nghị mua: chủ thấy của mình', (SELECT count(*) FROM acquisition.person_suggestion) = 1);
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000002', true) \g /dev/null
SELECT pg_temp.must_be('Đề nghị mua: người khác không thấy', NOT EXISTS (SELECT FROM acquisition.person_suggestion));
SELECT set_config('app.person_id', '', true) \g /dev/null
SELECT pg_temp.must_be('Đề nghị mua: chưa đặt người dùng thì không thấy', NOT EXISTS (SELECT FROM acquisition.person_suggestion));
SELECT set_config('app.person_id', '00000000-0000-0000-0000-000000000003', true) \g /dev/null
SELECT pg_temp.must_be('Đề nghị mua: thủ thư bổ sung thấy', (SELECT count(*) FROM acquisition.person_suggestion) = 1);
UPDATE acquisition.person_suggestion SET status = 'reviewing';
SELECT pg_temp.must_be('Đề nghị mua: thủ thư bổ sung sửa được', (SELECT status FROM acquisition.person_suggestion) = 'reviewing');
SELECT set_config('app.person_id', '', true) \g /dev/null
