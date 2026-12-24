-- Nền chung cho mọi tệp kiểm tra: must_be, must_fail và một bộ dữ liệu mẫu ở trường 1. Chạy bằng `pnpm db:verify`.
-- Mỗi module một tệp, cùng số với schema/. Trước mỗi tệp, trình chạy (scripts/db.mjs) đặt lại vai trò unilib_app và trường 1,
-- nên tệp nào cần quyền khác thì tự RESET ROLE. Mỗi tệp chỉ dựa vào dữ liệu ở đây và dữ liệu nó tự tạo, để thử riêng được:
--   pnpm db:verify <số hoặc tên tệp>
-- Dữ liệu được giữ lại cho 99-ranh-gioi.sql đếm ở mọi bảng, nên:
--   * mã UUID của dữ liệu thử bắt đầu bằng số của tệp ('55000000-...'), không trùng với tệp khác;
--   * chỉ đếm và sửa dòng của mình, không viết câu lệnh chạm cả bảng.
-- Toàn bộ được rollback ở cuối (riêng các vai trò nhóm do lược đồ tạo thì ở lại cụm).

-- Hai trường thử.
INSERT INTO tenancy.tenant (id, slug, name, status, handle_prefix) VALUES
  ('0000000a-0000-0000-0000-000000000000', 'mau1', 'Trường mẫu 1', 'active', '20.500.99999'),
  ('0000000b-0000-0000-0000-000000000000', 'mau2', 'Trường mẫu 2', 'active', '20.500.99998');
INSERT INTO tenancy.domain (domain, tenant_id, app, is_primary, verified_at) VALUES
  ('lib.mau1.example', '0000000a-0000-0000-0000-000000000000', 'web', true, now()),
  ('lib.mau2.example', '0000000b-0000-0000-0000-000000000000', 'web', true, now()),
  ('moi.mau2.example', '0000000b-0000-0000-0000-000000000000', 'web', false, NULL);
INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES
  ('0000000a-0000-0000-0000-000000000000', 'oidc', '{"issuer":"https://idp.mau1.example"}');

CREATE FUNCTION pg_temp.must_fail(label text, stmt text, expected text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = expected THEN RAISE NOTICE 'OK   %', label; RETURN; END IF;
    RAISE EXCEPTION 'SAI  % - mong đợi %, nhận % (%)', label, expected, SQLSTATE, SQLERRM;
  END;
  RAISE EXCEPTION 'SAI  % - lệnh đáng lẽ phải bị từ chối', label;
END $$;

CREATE FUNCTION pg_temp.must_be(label text, ok boolean) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS TRUE THEN RAISE NOTICE 'OK   %', label;
  ELSE RAISE EXCEPTION 'SAI  %', label; END IF;
END $$;

SET LOCAL ROLE unilib_app;
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null

INSERT INTO iam.library (id, code, name) VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'MAIN', '{"vi":"Cơ sở chính"}');
INSERT INTO iam.person (id, full_name) VALUES
  ('00000000-0000-0000-0000-000000000001', 'Bạn đọc 1'),
  ('00000000-0000-0000-0000-000000000002', 'Bạn đọc 2'),
  ('00000000-0000-0000-0000-000000000003', 'Bạn đọc 3');
INSERT INTO catalog.instance (id, kind, title) VALUES
  ('00000000-0000-0000-0000-0000000000b1', 'textbook', 'Giải tích 1');
INSERT INTO catalog.item (id, instance_id, library_id, barcode) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1',
   '00000000-0000-0000-0000-0000000000a1', 'BC0001');
INSERT INTO repository.digital_object (id, instance_id, label) VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000b1', 'Toàn văn'),
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000b1', 'Chưa có quyền');
INSERT INTO access.licence (id, name, basis, concurrent_limit, valid) VALUES
  ('00000000-0000-0000-0000-0000000000e1', 'HĐ NXB', 'publisher_contract', 2, '[2020-01-01,2099-01-01)');
INSERT INTO access.policy (digital_object_id, licence_id, level) VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', 'controlled_loan');
