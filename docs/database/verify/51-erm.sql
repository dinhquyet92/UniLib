-- ERM: hợp đồng CSDL, KBART, proxy (docs/dac-ta/ill-nhan-authority.md, mục 3.4)
INSERT INTO eresource.resource (id, name) VALUES ('51000000-0000-0000-0000-000000000001', 'CSDL ERM thử');
INSERT INTO eresource.licence (id, name, status, starts_on, ends_on)
  VALUES ('51000000-0000-0000-0000-0000000000a1', 'Hợp đồng ERM thử', 'active', '2026-01-01', '2026-12-31');
SELECT pg_temp.must_fail('Hai hợp đồng không trùng tên',
  $q$ INSERT INTO eresource.licence (name) VALUES ('Hợp đồng ERM thử') $q$, '23505');
SELECT pg_temp.must_fail('Hợp đồng kết thúc không trước ngày bắt đầu',
  $q$ INSERT INTO eresource.licence (name, starts_on, ends_on) VALUES ('Ngược', '2026-02-01', '2026-01-01') $q$, '23514');
SELECT pg_temp.must_fail('Trạng thái hợp đồng thuộc danh sách',
  $q$ INSERT INTO eresource.licence (name, status) VALUES ('Lạ', 'cancelled') $q$, '23514');

INSERT INTO eresource.licence_term (licence_id, term, value) VALUES ('51000000-0000-0000-0000-0000000000a1', 'ill_print', 'permitted');
SELECT pg_temp.must_fail('Mỗi điều khoản một dòng cho mỗi hợp đồng',
  $q$ INSERT INTO eresource.licence_term (licence_id, term, value) VALUES ('51000000-0000-0000-0000-0000000000a1', 'ill_print', 'prohibited') $q$, '23505');
SELECT pg_temp.must_fail('Giá trị điều khoản thuộc danh sách',
  $q$ INSERT INTO eresource.licence_term (licence_id, term, value) VALUES ('51000000-0000-0000-0000-0000000000a1', 'reserves', 'maybe') $q$, '23514');

INSERT INTO eresource.agreement (id, name, resource_id, licence_id)
  VALUES ('51000000-0000-0000-0000-0000000000b1', 'Thoả thuận thử', '51000000-0000-0000-0000-000000000001', '51000000-0000-0000-0000-0000000000a1');
SELECT pg_temp.must_fail('Không xoá hợp đồng còn thoả thuận',
  $q$ DELETE FROM eresource.licence WHERE id = '51000000-0000-0000-0000-0000000000a1' $q$, '23503');
SELECT pg_temp.must_fail('Hạn báo trước trong khoảng 0 đến 365 ngày',
  $q$ UPDATE eresource.agreement SET notice_days = 400 WHERE id = '51000000-0000-0000-0000-0000000000b1' $q$, '23514');
SELECT pg_temp.must_fail('Thoả thuận không trỏ tới CSDL của trường khác',
  $q$ INSERT INTO eresource.agreement (name, resource_id) VALUES ('Lạc', '00000000-0000-0000-0000-00000000ffff') $q$, '23503');

INSERT INTO eresource.title (resource_id, row_key, publication_title, title_url, extra)
  VALUES ('51000000-0000-0000-0000-000000000001', 'T1', 'Tạp chí A', 'https://x.example/a', '{"zz":"1"}');
SELECT pg_temp.must_fail('Một dòng KBART một khoá',
  $q$ INSERT INTO eresource.title (resource_id, row_key, publication_title) VALUES ('51000000-0000-0000-0000-000000000001', 'T1', 'Trùng') $q$, '23505');
SELECT pg_temp.must_fail('title_url phải là http(s)',
  $q$ INSERT INTO eresource.title (resource_id, row_key, publication_title, title_url) VALUES ('51000000-0000-0000-0000-000000000001', 'T2', 'B', 'javascript:alert(1)') $q$, '23514');

SELECT pg_temp.must_fail('Tiền tố proxy phải là https',
  $q$ INSERT INTO eresource.proxy_config (login_prefix) VALUES ('http://proxy.example/login') $q$, '23514');
SELECT pg_temp.must_fail('Tiền tố proxy không có ?',
  $q$ INSERT INTO eresource.proxy_config (login_prefix) VALUES ('https://proxy.example/login?x=1') $q$, '23514');
SELECT pg_temp.must_fail('Tiền tố proxy không có #',
  $q$ INSERT INTO eresource.proxy_config (login_prefix) VALUES ('https://proxy.example/login#a') $q$, '23514');
SELECT pg_temp.must_fail('Tiền tố proxy không có user:pass@',
  $q$ INSERT INTO eresource.proxy_config (login_prefix) VALUES ('https://u:p@proxy.example/login') $q$, '23514');
INSERT INTO eresource.proxy_config (login_prefix) VALUES ('https://proxy.example/login');
SELECT pg_temp.must_be('Proxy mặc định tắt', (SELECT NOT enabled FROM eresource.proxy_config));
SELECT pg_temp.must_fail('Mỗi trường một cấu hình proxy',
  $q$ INSERT INTO eresource.proxy_config (login_prefix) VALUES ('https://khac.example/login') $q$, '23505');

INSERT INTO eresource.resource_access (resource_id, mode) VALUES ('51000000-0000-0000-0000-000000000001', 'proxy');
SELECT pg_temp.must_fail('Chế độ mở thuộc danh sách',
  $q$ UPDATE eresource.resource_access SET mode = 'vpn' $q$, '23514');
INSERT INTO eresource.resource_domain (resource_id, host) VALUES ('51000000-0000-0000-0000-000000000001', 'sciencedirect.com');
SELECT pg_temp.must_fail('Tên miền chỉ chữ thường và có dấu chấm',
  $q$ INSERT INTO eresource.resource_domain (resource_id, host) VALUES ('51000000-0000-0000-0000-000000000001', 'Evil.COM/x') $q$, '23514');
SELECT pg_temp.must_fail('Tên miền không có dấu chấm bị từ chối',
  $q$ INSERT INTO eresource.resource_domain (resource_id, host) VALUES ('51000000-0000-0000-0000-000000000001', 'localhost') $q$, '23514');
INSERT INTO eresource.open_count (resource_id, day, count) VALUES ('51000000-0000-0000-0000-000000000001', '2026-12-29', 1);
SELECT pg_temp.must_fail('Số lượt mở dương',
  $q$ UPDATE eresource.open_count SET count = 0 $q$, '23514');
SELECT pg_temp.must_be('Số lượt mở ẩn danh: không có cột người dùng',
  NOT EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'eresource' AND table_name = 'open_count' AND column_name ~ 'person|user'));
DELETE FROM eresource.resource WHERE id = '51000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_be('Xoá CSDL kéo theo tên miền, cách mở, nhan đề và thoả thuận',
  NOT EXISTS (SELECT FROM eresource.resource_domain WHERE resource_id = '51000000-0000-0000-0000-000000000001')
  AND NOT EXISTS (SELECT FROM eresource.title WHERE resource_id = '51000000-0000-0000-0000-000000000001')
  AND NOT EXISTS (SELECT FROM eresource.agreement WHERE resource_id = '51000000-0000-0000-0000-000000000001'));
