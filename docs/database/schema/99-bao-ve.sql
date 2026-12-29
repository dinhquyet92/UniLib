-- Nạp sau cùng, áp cho mọi bảng của mọi module: ranh giới giữa các trường, vai trò và quyền, xoá một trường.
-- Thêm module không phải sửa tệp này.

CREATE FUNCTION tenancy.protect(t regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY tenant_boundary ON %s AS RESTRICTIVE
                  USING (tenant_id = tenancy.current_tenant())', t);
  -- Bảng đã có policy cho phép riêng (dữ liệu riêng tư, xem 65-engagement.sql) thì không mở cho cả trường.
  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = t AND polpermissive) THEN
    EXECUTE format('CREATE POLICY same_tenant ON %s USING (true)', t);
  END IF;
END $$;
-- Bật cho mọi bảng nghiệp vụ, kể cả phân vùng (truy vấn thẳng phân vùng không dùng
-- policy của bảng cha). Policy RESTRICTIVE nên luôn là điều kiện VÀ: policy khác thêm
-- sau này không nới được ranh giới. Migration tạo bảng mới phải gọi lại hàm này.
CREATE FUNCTION tenancy.protect_all() RETURNS void LANGUAGE plpgsql AS $$
DECLARE t regclass;
BEGIN
  FOR t IN SELECT table_ref FROM tenancy.unprotected_table LOOP
    PERFORM tenancy.protect(t);
  END LOOP;
END $$;

-- CI bắt buộc view này rỗng: bảng mới mà quên bảo vệ thì không phát hành được.
CREATE VIEW tenancy.unprotected_table AS
  SELECT c.oid::regclass AS table_ref
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r','p')
     AND n.nspname NOT IN ('tenancy','public','information_schema') AND n.nspname !~ '^pg_'
     AND NOT (c.relrowsecurity AND c.relforcerowsecurity AND EXISTS (
       SELECT FROM pg_policy p WHERE p.polrelid = c.oid
          AND p.polname = 'tenant_boundary' AND NOT p.polpermissive));

SELECT platform.ensure_audit_partitions();

DO $$ BEGIN PERFORM tenancy.protect_all(); END $$;

-- Cũng phải rỗng: view không có security_invoker chạy bằng quyền chủ sở hữu, bỏ qua RLS.
CREATE VIEW tenancy.unsafe_view AS
  SELECT c.oid::regclass AS view_ref FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('v','m')
     AND n.nspname NOT IN ('tenancy','public','information_schema') AND n.nspname !~ '^pg_'
     AND NOT coalesce('security_invoker=true' = ANY (c.reloptions), false);

-- Lưu ý về tốc độ: dưới RLS, PostgreSQL chỉ đẩy điều kiện xuống chỉ mục nếu toán tử là
-- LEAKPROOF. So sánh text, uuid, thời gian thì được; citext thì không, nên email lưu
-- chữ thường trong cột text.

-- Vai trò nhóm. Tài khoản đăng nhập của từng module nhận phần quyền trong unilib_app.
-- Vai trò dùng chung cả cụm máy chủ, nên có thể đã có, hoặc đang được tạo cùng lúc từ CSDL khác.
DO $$ BEGIN
  CREATE ROLE unilib_app NOLOGIN;         -- ứng dụng: mọi bảng nghiệp vụ, luôn qua RLS
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;
DO $$ BEGIN
  CREATE ROLE unilib_worker NOLOGIN;      -- worker và lệnh vận hành: như trên, thêm quyền đi qua mọi trường
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;
GRANT unilib_app TO unilib_worker;
DO $$ BEGIN
  CREATE ROLE unilib_platform NOLOGIN;    -- người vận hành: chỉ danh bạ trường
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;
-- Mọi schema nghiệp vụ, kể cả của module thêm sau; bảng tạo sau (migration) tự có quyền, không phải cấp tay từng lần.
DO $$ DECLARE s name;
BEGIN
  FOR s IN SELECT nspname FROM pg_namespace
            WHERE nspname NOT IN ('tenancy','public','information_schema') AND nspname !~ '^pg_' LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO unilib_app', s);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO unilib_app', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO unilib_app', s);
  END LOOP;
END $$;
GRANT USAGE ON SCHEMA tenancy TO unilib_app;
GRANT SELECT ON tenancy.my_tenant, tenancy.my_integration, tenancy.my_domain TO unilib_app;
GRANT USAGE ON SCHEMA tenancy TO unilib_platform;
-- Không có tenancy.integration: ai đổi được máy chủ định danh của trường thì giả được mọi tài khoản của
-- trường đó, tức xem được dữ liệu nghiệp vụ. Cấu hình đăng nhập là việc của quản trị trường.
GRANT SELECT, INSERT, UPDATE ON tenancy.tenant, tenancy.domain TO unilib_platform;
GRANT DELETE ON tenancy.domain TO unilib_platform;
REVOKE EXECUTE ON FUNCTION tenancy.resolve(text), tenancy.set_login_config(jsonb, jsonb), tenancy.seed_login_config(jsonb), tenancy.active_tenants(), tenancy.closing_tenant(text),
  tenancy.mark_exported(), platform.ensure_audit_partitions(), platform.drop_expired_audit_partitions() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION tenancy.resolve(text), tenancy.set_login_config(jsonb, jsonb) TO unilib_app;
-- API không liệt kê được các trường: chỉ tra được trường của tên miền đang gọi.
GRANT  EXECUTE ON FUNCTION tenancy.active_tenants(), tenancy.closing_tenant(text),
  tenancy.mark_exported(), tenancy.seed_login_config(jsonb), platform.ensure_audit_partitions(), platform.drop_expired_audit_partitions() TO unilib_worker;

-- Xoá hẳn một trường. Chỉ superuser chạy được (cần tắt trigger và khoá ngoại), chỉ khi
-- trường đã ở trạng thái 'closing' đủ 30 ngày và sổ phí phạt, nhật ký đã xuất sau khi đóng
-- (quy trình ở docs/09, mục 9.6). Bảng mới có tenant_id được xoá theo, không phải khai báo.
CREATE FUNCTION tenancy.purge_tenant(p_slug text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_id uuid; t regclass;
BEGIN
  SELECT id INTO v_id FROM tenancy.tenant
   WHERE slug = p_slug AND status = 'closing' AND closing_at <= now() - interval '30 days'
     AND exported_at IS NOT NULL AND exported_at >= closing_at   -- sổ phí phạt phải lưu theo quy định kế toán
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant not ready to purge' USING ERRCODE = 'P0001';
  END IF;
  -- Có dòng ghi sau lần xuất cuối thì bản đã giao cho trường bị thiếu.
  IF EXISTS (SELECT FROM circulation.ledger l JOIN tenancy.tenant x ON x.id = l.tenant_id
              WHERE x.id = v_id AND l.created_at > x.exported_at)
     OR EXISTS (SELECT FROM platform.audit_log a JOIN tenancy.tenant x ON x.id = a.tenant_id
                 WHERE x.id = v_id AND a.at > x.exported_at) THEN
    RAISE EXCEPTION 'tenant has rows newer than its export' USING ERRCODE = 'P0001';
  END IF;
  PERFORM set_config('session_replication_role', 'replica', true);
  FOR t IN SELECT a.attrelid::regclass FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
            WHERE a.attname = 'tenant_id' AND c.relkind IN ('r','p') AND NOT c.relispartition
  LOOP
    EXECUTE format('DELETE FROM %s WHERE tenant_id = $1', t) USING v_id;
  END LOOP;
  DELETE FROM tenancy.tenant WHERE id = v_id;
  PERFORM set_config('session_replication_role', 'origin', true);
END $$;
REVOKE EXECUTE ON FUNCTION tenancy.purge_tenant(text), tenancy.protect_all(), tenancy.protect(regclass) FROM PUBLIC;
