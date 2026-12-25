-- Tài khoản chưa khớp (docs/18, mục 18.3)
INSERT INTO iam.account_mismatch (idp_subject, code, kind) VALUES ('sub-x', 'SV-X', 'not_found');
SELECT pg_temp.must_fail('Mỗi tài khoản đăng nhập chỉ có một dòng đang chờ', $q$
  INSERT INTO iam.account_mismatch (idp_subject, code, kind) VALUES ('sub-x', 'SV-Y', 'conflict') $q$, '23505');
SELECT pg_temp.must_fail('Đã xử lý thì phải có thời điểm, và ngược lại', $q$
  UPDATE iam.account_mismatch SET resolution = 'dismissed' WHERE idp_subject = 'sub-x' $q$, '23514');
UPDATE iam.account_mismatch SET resolution = 'dismissed', resolved_at = now() WHERE idp_subject = 'sub-x';
INSERT INTO iam.account_mismatch (idp_subject, code, kind) VALUES ('sub-x', 'SV-X', 'not_found');
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Đóng dòng cũ thì mở được dòng mới; trường khác không thấy',
  (SELECT count(*) FROM iam.account_mismatch) = 0);
RESET ROLE;
SELECT pg_temp.must_be('Có hai dòng của tài khoản đó ở trường 1, một đã đóng',
  (SELECT count(*) FILTER (WHERE resolved_at IS NULL) = 1 AND count(*) = 2 FROM iam.account_mismatch WHERE idp_subject = 'sub-x'));

-- Khoa (docs/17)
SET LOCAL ROLE unilib_app;
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
INSERT INTO iam.org_unit (code, name) VALUES ('CNTT', '{"vi":"Khoa Công nghệ thông tin"}');
SELECT pg_temp.must_fail('Mã khoa không đổi được sau khi tạo',
  $q$ UPDATE iam.org_unit SET code = 'IT' WHERE code = 'CNTT' $q$, 'P0001');
SELECT pg_temp.must_fail('Mã khoa chỉ gồm chữ không dấu, số, chấm, gạch',
  $q$ INSERT INTO iam.org_unit (code, name) VALUES ('Công nghệ', '{"vi":"x"}') $q$, '23514');
SELECT pg_temp.must_fail('Khoa phải có tên tiếng Việt',
  $q$ INSERT INTO iam.org_unit (code, name) VALUES ('KT', '{"en":"Economics"}') $q$, '23514');
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Trường 2 không thấy khoa của trường 1', NOT EXISTS (SELECT FROM iam.org_unit));
INSERT INTO iam.org_unit (code, name) VALUES ('CNTT', '{"vi":"Khoa CNTT của trường 2"}');
SELECT pg_temp.must_be('Hai trường dùng trùng mã khoa được', (SELECT count(*) FROM iam.org_unit) = 1);
