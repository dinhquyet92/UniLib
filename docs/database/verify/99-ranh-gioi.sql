-- Ranh giới giữa các trường, quyền của từng vai trò, xoá một trường. Chạy sau mọi tệp khác vì đếm dữ liệu thử của tất cả.

-- Ranh giới giữa các trường ---------------------------------------------------
-- Đếm dòng ở MỌI bảng nghiệp vụ theo quyền và ngữ cảnh của người gọi. n: thấy được, la: trong đó không thuộc trường đang đặt.
CREATE FUNCTION pg_temp.visible() RETURNS TABLE (tbl text, n bigint, la bigint) LANGUAGE plpgsql AS $$
BEGIN
  FOR tbl IN SELECT c.oid::regclass::text FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
              WHERE c.relkind IN ('r','p') AND s.nspname NOT IN ('tenancy','public','information_schema') AND s.nspname !~ '^pg_' LOOP
    EXECUTE format('SELECT count(*), count(*) FILTER (WHERE tenant_id IS DISTINCT FROM tenancy.current_tenant()) FROM %s', tbl) INTO n, la;
    RETURN NEXT;
  END LOOP;
END $$;
SELECT pg_temp.must_be('Hai số handle liên tiếp của trường 1 là 1 và 2',
  catalog.next_handle_suffix() = 1 AND catalog.next_handle_suffix() = 2);
CREATE TEMP TABLE count_a AS SELECT * FROM pg_temp.visible();
SELECT pg_temp.must_be('Trường 1 có dữ liệu thử ở ít nhất 15 bảng',
  (SELECT count(*) FROM count_a WHERE n > 0) >= 15);

SET LOCAL app.tenant_id = '';
SELECT pg_temp.must_be('Quên đặt trường: mọi bảng trả 0 dòng',
  (SELECT sum(n) FROM pg_temp.visible()) = 0);
SELECT pg_temp.must_fail('Quên đặt trường: không ghi được',
  $q$ INSERT INTO iam.person (full_name) VALUES ('x') $q$, '42501');

SET LOCAL app.tenant_id = '0000000b-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Trường 2 không thấy dòng nào của trường 1, ở mọi bảng',
  (SELECT sum(la) FROM pg_temp.visible()) = 0);
SELECT pg_temp.must_fail('Trường 2 không ghi được dòng mang mã trường 1', $q$
  INSERT INTO iam.person (tenant_id, full_name)
  VALUES ('0000000a-0000-0000-0000-000000000000', 'x') $q$, '42501');
INSERT INTO iam.library (id, code, name) VALUES
  ('00000000-0000-0000-0000-0000000000a2', 'MAIN', '{"vi":"Cơ sở chính"}');
INSERT INTO iam.person (id, full_name) VALUES ('00000000-0000-0000-0000-000000000004', 'Bạn đọc trường 2');
INSERT INTO catalog.instance (id, kind, title) VALUES ('00000000-0000-0000-0000-0000000000b3', 'book', 'Sách trường 2');
SELECT pg_temp.must_fail('Trường 2 không mượn được cuốn của trường 1 dù biết đúng id', $q$
  INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000004',
   '00000000-0000-0000-0000-0000000000a2', now() + interval '1 day', '{}') $q$, '23503');
SELECT pg_temp.must_fail('Trường 2 không mượn được tài liệu số của trường 1', $q$
  SELECT access.borrow_digital('00000000-0000-0000-0000-0000000000d1',
    '00000000-0000-0000-0000-000000000004', interval '7 days') $q$, 'P0001');
SELECT pg_temp.must_fail('Không chuyển được dòng sang trường khác', $q$
  UPDATE iam.person SET tenant_id = '0000000a-0000-0000-0000-000000000000' $q$, '42501');
INSERT INTO catalog.item (instance_id, library_id, barcode) VALUES
  ('00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000a2', 'BC0001');
SELECT pg_temp.must_be('Hai trường dùng trùng mã vạch được, handle đếm riêng',
  (SELECT count(*) FROM catalog.item WHERE barcode = 'BC0001') = 1 AND catalog.next_handle_suffix() = 1);
SELECT pg_temp.must_be('Trường 2 không đọc được cấu hình đăng nhập của trường 1',
  (SELECT count(*) FROM tenancy.my_integration) = 0 AND (SELECT slug FROM tenancy.my_tenant) = 'mau2');
SELECT pg_temp.must_fail('Ứng dụng không đọc thẳng được danh bạ trường',
  'SELECT * FROM tenancy.tenant', '42501');
SELECT pg_temp.must_fail('Ứng dụng không tắt được RLS trên bảng',
  'ALTER TABLE iam.person DISABLE ROW LEVEL SECURITY', '42501');
SET LOCAL row_security = off;
SELECT pg_temp.must_fail('Tắt row_security thì truy vấn báo lỗi, không trả dữ liệu',
  'SELECT count(*) FROM iam.person', '42501');
SET LOCAL row_security = on;
SELECT pg_temp.must_be('Tên miền dẫn đúng trường, tên miền chưa xác minh thì không',
  (SELECT slug FROM tenancy.resolve('LIB.mau2.example')) = 'mau2'
  AND NOT EXISTS (SELECT FROM tenancy.resolve('moi.mau2.example')));

RESET ROLE;
SET LOCAL ROLE unilib_platform;
SELECT pg_temp.must_fail('Người vận hành không đọc được bạn đọc', 'SELECT * FROM iam.person', '42501');
UPDATE tenancy.tenant SET status = 'suspended' WHERE slug = 'mau2';
SELECT pg_temp.must_fail('Không đổi được slug',
  $q$ UPDATE tenancy.tenant SET slug = 'khac' WHERE slug = 'mau1' $q$, 'P0001');
SELECT pg_temp.must_fail('Người vận hành không đổi được máy chủ đăng nhập của trường để giả làm thủ thư', $q$
  UPDATE tenancy.integration SET config = '{"issuer":"https://gia.example"}' $q$, '42501');
RESET ROLE;
SELECT pg_temp.must_fail('Không lưu được mật khẩu trong cấu hình', $q$
  INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES
  ('0000000b-0000-0000-0000-000000000000', 'oidc', '{"client_secret":"x"}') $q$, '23514');
SELECT pg_temp.must_fail('Không lưu được mật khẩu lồng trong cấu hình', $q$
  INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES
  ('0000000b-0000-0000-0000-000000000000', 'lms', '{"auth":{"basic":[{"password":"x"}]}}') $q$, '23514');
SELECT pg_temp.must_be('Người vận hành chỉ chạm được danh bạ trường và tên miền, không bảng hay hàm nào khác',
  (SELECT array_agg(c.oid::regclass::text ORDER BY c.relname) = ARRAY['tenancy.domain', 'tenancy.tenant']
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r','p','v','m') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND (has_table_privilege('unilib_platform', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
        OR has_any_column_privilege('unilib_platform', c.oid, 'SELECT, INSERT, UPDATE')))
  AND NOT EXISTS (SELECT FROM pg_proc p WHERE p.prosecdef AND p.pronamespace IN ('tenancy'::regnamespace, 'platform'::regnamespace)
                     AND has_function_privilege('unilib_platform', p.oid, 'EXECUTE'))
  AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = 'unilib_platform'::regrole));
SELECT pg_temp.must_be('Trường tạm dừng không được phục vụ',
  NOT EXISTS (SELECT FROM tenancy.resolve('lib.mau2.example')));

SELECT pg_temp.must_be('Không bảng nào thiếu bảo vệ',
  NOT EXISTS (SELECT FROM tenancy.unprotected_table));
SELECT pg_temp.must_be('Không view nghiệp vụ nào chạy bằng quyền chủ sở hữu, tức bỏ qua RLS',
  NOT EXISTS (SELECT FROM tenancy.unsafe_view));
SELECT pg_temp.must_be('Vai trò ứng dụng không bỏ qua được RLS và không sở hữu bảng nào',
  (SELECT NOT rolsuper AND NOT rolbypassrls FROM pg_roles WHERE rolname = 'unilib_app')
  AND NOT EXISTS (SELECT FROM pg_class WHERE relowner = 'unilib_app'::regrole AND relpersistence = 'p'));
SELECT pg_temp.must_be('Mọi khoá ngoại giữa các bảng nghiệp vụ đều kèm mã trường',
  NOT EXISTS (SELECT FROM pg_constraint f WHERE f.contype = 'f'
    AND f.confrelid <> 'tenancy.tenant'::regclass AND f.conparentid = 0
    AND NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = f.conrelid
                     AND a.attname = 'tenant_id' AND a.attnum = ANY (f.conkey))));
SELECT pg_temp.must_be('Mọi chỉ mục duy nhất đều kèm mã trường, nên không dò được dữ liệu trường khác',
  NOT EXISTS (SELECT FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_namespace s ON s.oid = c.relnamespace
    WHERE i.indisunique AND s.nspname !~ '^pg_' AND s.nspname NOT IN ('tenancy','information_schema')
    AND NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid
                     AND a.attname = 'tenant_id' AND a.attnum = i.indkey[0])));
CREATE TABLE platform.quen_bao_ve (tenant_id uuid, x int);
SELECT pg_temp.must_be('Bảng mới quên bảo vệ bị phát hiện',
  (SELECT count(*) FROM tenancy.unprotected_table) = 1);
SELECT tenancy.protect_all() \g /dev/null
CREATE POLICY noi_long ON iam.person USING (true);
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SET LOCAL ROLE unilib_app;
SELECT pg_temp.must_be('Policy thêm sau có lỏng tới đâu cũng không vượt được ranh giới',
  (SELECT count(*) > 0 AND bool_and(tenant_id = tenancy.current_tenant()) FROM iam.person));
RESET ROLE;

-- Quản trị trường đổi cấu hình đăng nhập (docs/18, mục 18.4) --------------------------------------
INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES
  ('0000000b-0000-0000-0000-000000000000', 'oidc', '{"issuer":"https://idp.mau2.example","web_client_id":"w2","code_claim":"c"}');
SET LOCAL ROLE unilib_app;
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_fail('Cấu hình đăng nhập: khoá lạ bị từ chối', $q$ SELECT tenancy.set_login_config(
  '{"issuer":"https://idp.mau1.example"}', '{"issuer":"https://x.example","web_client_id":"w","code_claim":"c","client_secret":"x"}') $q$, '22023');
SELECT pg_temp.must_fail('Cấu hình đăng nhập: có ứng dụng quản trị thì phải khai bước hai', $q$ SELECT tenancy.set_login_config(
  '{"issuer":"https://idp.mau1.example"}', '{"issuer":"https://x.example","web_client_id":"w","code_claim":"c","admin_client_id":"a"}') $q$, '22023');
SELECT pg_temp.must_fail('Cấu hình đăng nhập: người khác vừa sửa thì không ghi đè', $q$ SELECT tenancy.set_login_config(
  '{"issuer":"https://cu.example"}', '{"issuer":"https://x.example","web_client_id":"w","code_claim":"c"}') $q$, 'P0001');
SELECT tenancy.set_login_config('{"issuer":"https://idp.mau1.example"}',
  '{"issuer":"https://moi.mau1.example","web_client_id":"w1","code_claim":"ma_sv","admin_client_id":"a1","second_factors":["totp"]}') \g /dev/null
SELECT pg_temp.must_be('Cấu hình đăng nhập: chỉ đổi dòng của trường đang đặt',
  (SELECT config->>'issuer' FROM tenancy.my_integration WHERE kind = 'oidc') = 'https://moi.mau1.example');
SELECT set_config('app.tenant_id', '', true) \g /dev/null
SELECT pg_temp.must_fail('Cấu hình đăng nhập: chưa đặt trường thì không đổi được gì', $q$ SELECT tenancy.set_login_config(
  '{"issuer":"https://idp.mau2.example","web_client_id":"w2","code_claim":"c"}', '{"issuer":"https://x.example","web_client_id":"w","code_claim":"c"}') $q$, 'P0001');
RESET ROLE;
SELECT pg_temp.must_be('Cấu hình đăng nhập của trường 2 còn nguyên',
  (SELECT config->>'issuer' FROM tenancy.integration WHERE tenant_id = '0000000b-0000-0000-0000-000000000000') = 'https://idp.mau2.example');
SET LOCAL ROLE unilib_platform;
SELECT pg_temp.must_fail('Người vận hành nền tảng không đổi được cấu hình đăng nhập', $q$ SELECT tenancy.set_login_config('{}', '{}') $q$, '42501');
RESET ROLE;

-- Quyền của worker và các hàm chạy bằng quyền chủ sở hữu -------------------------------------------
SET LOCAL ROLE unilib_app;
SELECT pg_temp.must_fail('Tài khoản API không liệt kê được các trường', 'SELECT * FROM tenancy.active_tenants()', '42501');
SELECT pg_temp.must_fail('Tài khoản API không tự đánh dấu đã xuất dữ liệu', 'SELECT tenancy.mark_exported()', '42501');
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SET LOCAL ROLE unilib_worker;
SELECT pg_temp.must_be('Worker liệt kê được trường, nhưng vẫn qua RLS',
  (SELECT count(*) FROM tenancy.active_tenants()) = 1
  AND (SELECT count(*) > 0 AND bool_and(tenant_id = tenancy.current_tenant()) FROM iam.person));
RESET ROLE;
-- Cấu hình đăng nhập lần đầu (tenancy.seed_login_config): chỉ worker, chỉ trường đang 'provisioning' và chưa có dòng 'oidc'.
INSERT INTO tenancy.tenant (id, slug, name, status) VALUES ('0000000c-0000-0000-0000-000000000000', 'mau3', 'Trường mới', 'provisioning');
SELECT set_config('app.tenant_id', '0000000c-0000-0000-0000-000000000000', true) \g /dev/null
SET LOCAL ROLE unilib_app;
SELECT pg_temp.must_fail('Tài khoản API không tạo được cấu hình đăng nhập lần đầu', $q$ SELECT tenancy.seed_login_config('{}') $q$, '42501');
RESET ROLE;
SET LOCAL ROLE unilib_platform;
SELECT pg_temp.must_fail('Người vận hành nền tảng không tạo được cấu hình đăng nhập lần đầu', $q$ SELECT tenancy.seed_login_config('{}') $q$, '42501');
RESET ROLE;
SET LOCAL ROLE unilib_worker;
SELECT pg_temp.must_fail('Cấu hình đăng nhập lần đầu: khoá lạ bị từ chối', $q$ SELECT tenancy.seed_login_config(
  '{"issuer":"https://x.example","web_client_id":"w","code_claim":"c","client_secret":"x"}') $q$, '22023');
SELECT pg_temp.must_fail('Cấu hình đăng nhập lần đầu: thiếu khoá bắt buộc', $q$ SELECT tenancy.seed_login_config('{"issuer":"https://x.example"}') $q$, '22023');
SELECT pg_temp.must_fail('Cấu hình đăng nhập lần đầu: có ứng dụng quản trị thì phải khai bước hai', $q$ SELECT tenancy.seed_login_config(
  '{"issuer":"https://x.example","web_client_id":"w","code_claim":"c","admin_client_id":"a"}') $q$, '22023');
SELECT tenancy.seed_login_config('{"issuer":"https://idp.mau3.example","web_client_id":"w","code_claim":"c"}');
SELECT pg_temp.must_be('Cấu hình đăng nhập lần đầu: ghi đúng dòng của trường đang đặt',
  (SELECT count(*) = 1 AND bool_and(config->>'issuer' = 'https://idp.mau3.example') FROM tenancy.my_integration WHERE kind = 'oidc'));
SELECT pg_temp.must_fail('Cấu hình đăng nhập lần đầu: có rồi thì không ghi lại', $q$ SELECT tenancy.seed_login_config(
  '{"issuer":"https://y.example","web_client_id":"w","code_claim":"c"}') $q$, 'P0001');
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_fail('Cấu hình đăng nhập lần đầu: trường đang hoạt động thì không dùng được', $q$ SELECT tenancy.seed_login_config(
  '{"issuer":"https://y.example","web_client_id":"w","code_claim":"c"}') $q$, 'P0001');
RESET ROLE;
DELETE FROM tenancy.integration WHERE tenant_id = '0000000c-0000-0000-0000-000000000000';
DELETE FROM tenancy.tenant WHERE id = '0000000c-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Hàm SECURITY DEFINER: đúng danh sách đã duyệt, khoá search_path, không mở cho PUBLIC',
  (SELECT array_agg(p.oid::regprocedure::text ORDER BY p.oid::regprocedure::text COLLATE "C") = ARRAY[
     'platform.drop_expired_audit_partitions()', 'platform.ensure_audit_partitions()',
     'tenancy.active_tenants()', 'tenancy.closing_tenant(text)',
     'tenancy.mark_exported()', 'tenancy.resolve(text)', 'tenancy.seed_login_config(jsonb)', 'tenancy.set_login_config(jsonb,jsonb)']
     AND bool_and('search_path=""' = ANY (p.proconfig))
     AND NOT bool_or(EXISTS (SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0))
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prosecdef AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'));

-- Rời đi -------------------------------------------------------------------
-- Có dòng ở các bảng của Biên mục và Trình đọc, để việc xoá thật sự chạm tới chúng.
INSERT INTO catalog.marc_import (tenant_id, file_name, created_by) VALUES
  ('0000000a-0000-0000-0000-000000000000', 'x.mrc', '00000000-0000-0000-0000-000000000001');
INSERT INTO access.read_usage (tenant_id, person_id, digital_object_id, slot, pages) VALUES
  ('0000000a-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000d1', now(), 1);
CREATE FUNCTION pg_temp.left_of(p_tenant uuid) RETURNS TABLE (tbl text, n bigint) LANGUAGE plpgsql AS $$
BEGIN
  FOR tbl IN SELECT a.attrelid::regclass::text FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
              WHERE a.attname = 'tenant_id' AND c.relkind IN ('r','p') AND c.relpersistence = 'p' LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE tenant_id = $1', tbl) INTO n USING p_tenant; RETURN NEXT;
  END LOOP;
END $$;
SELECT pg_temp.must_be('Trước khi xoá, trường 1 có dữ liệu ở các bảng Biên mục và Trình đọc',
  (SELECT count(*) FROM pg_temp.left_of('0000000a-0000-0000-0000-000000000000') WHERE n > 0 AND tbl IN
    ('catalog.marc_import', 'access.read_session', 'access.read_usage', 'engagement.reading_position',
     'discovery.index_queue', 'circulation.ledger', 'platform.audit_log')) = 7);
CREATE TEMP TABLE before_b AS SELECT * FROM pg_temp.left_of('0000000b-0000-0000-0000-000000000000');

SELECT pg_temp.must_fail('Không xoá được trường đang hoạt động',
  $q$ SELECT tenancy.purge_tenant('mau1') $q$, 'P0001');
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_fail('Trường đang hoạt động thì không đánh dấu đã xuất được', 'SELECT tenancy.mark_exported()', 'P0001');
UPDATE tenancy.tenant SET status = 'closing', closing_at = now() WHERE slug = 'mau1';
SELECT pg_temp.must_fail('Vừa đóng thì chưa xuất được: có thể còn giao dịch đang ghi dở', 'SELECT tenancy.mark_exported()', 'P0001');
UPDATE tenancy.tenant SET closing_at = now() - interval '31 days' WHERE slug = 'mau1';
SELECT pg_temp.must_fail('Chưa xuất dữ liệu cho trường thì không xoá được (sổ phí phạt phải giữ)',
  $q$ SELECT tenancy.purge_tenant('mau1') $q$, 'P0001');
UPDATE tenancy.tenant SET exported_at = now() - interval '32 days' WHERE slug = 'mau1';
SELECT pg_temp.must_fail('Bản xuất có từ trước khi đóng trường thì không tính',
  $q$ SELECT tenancy.purge_tenant('mau1') $q$, 'P0001');
UPDATE tenancy.tenant SET exported_at = now() - interval '1 day' WHERE slug = 'mau1';
SELECT pg_temp.must_fail('Còn dòng ghi sau lần xuất cuối thì phải xuất lại',
  $q$ SELECT tenancy.purge_tenant('mau1') $q$, 'P0001');
SET LOCAL ROLE unilib_worker;
SELECT tenancy.mark_exported() \g /dev/null
RESET ROLE;
SELECT tenancy.purge_tenant('mau1') \g /dev/null
SELECT pg_temp.must_be('Xoá trường 1: không sót dòng nào ở mọi bảng, trường 2 còn nguyên từng bảng',
  (SELECT sum(n) FROM pg_temp.left_of('0000000a-0000-0000-0000-000000000000')) = 0
  AND NOT EXISTS (SELECT * FROM before_b EXCEPT SELECT * FROM pg_temp.left_of('0000000b-0000-0000-0000-000000000000'))
  AND EXISTS (SELECT FROM iam.person) AND (SELECT array_agg(slug) FROM tenancy.tenant) = ARRAY['mau2']);
