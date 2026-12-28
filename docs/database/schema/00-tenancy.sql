-- UniLib - lược đồ lõi (PostgreSQL 18+). Mỗi module một tệp trong thư mục này, nạp theo thứ tự tên bằng `pnpm db:apply`.
-- Số đầu tên tệp là tầng: chỉ được trỏ tới bảng ở tệp có số nhỏ hơn. Module mới chọn một số còn trống, không sửa tệp khác.
-- Không viết BEGIN, COMMIT (cả thư mục nạp trong một giao dịch), không tự gọi tenancy.protect hay GRANT cho bảng của
-- module: 99-bao-ve.sql làm cho mọi bảng.
-- Mỗi module NestJS sở hữu đúng một schema và chỉ ghi vào schema của mình.
-- Khoá ngoại xuyên schema chỉ được trỏ tới sáu bảng dữ liệu gốc: iam.person,
-- iam.library, catalog.instance, catalog.item, catalog.collection,
-- repository.digital_object.
-- Mọi trường (tenant) dùng chung CSDL này. Ba lớp giữ dữ liệu không lẫn sang nhau:
--   1. RLS bắt buộc trên mọi bảng, theo app.tenant_id của giao dịch.
--   2. Khoá chính, khoá ngoại, ràng buộc duy nhất đều bắt đầu bằng tenant_id. Khoá
--      ngoại cần điều này vì PostgreSQL kiểm khoá ngoại mà bỏ qua RLS.
--   3. Ứng dụng nối bằng tài khoản không sở hữu bảng và không có BYPASSRLS.
-- Tệp này: danh bạ các trường.

CREATE EXTENSION IF NOT EXISTS unaccent;     -- tìm không dấu khi OpenSearch hỏng
CREATE EXTENSION IF NOT EXISTS btree_gist;   -- ràng buộc chống trùng lịch phòng

CREATE SCHEMA tenancy;

-- Trường của giao dịch hiện tại. Chưa đặt thì trả NULL: đọc ra 0 dòng, ghi bị từ chối.
CREATE FUNCTION tenancy.current_tenant() RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE TABLE tenancy.tenant (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  slug            text NOT NULL UNIQUE CHECK (slug ~ '^[a-z][a-z0-9]{1,20}$'),
  name            text NOT NULL,
  handle_prefix   text UNIQUE CHECK (handle_prefix ~ '^[0-9]+(\.[0-9]+)*$'),  -- '20.500.12345', của riêng từng trường
  status          text NOT NULL DEFAULT 'provisioning'
                  CHECK (status IN ('provisioning','active','suspended','closing')),
  closing_at      timestamptz,                    -- bắt đầu rời đi; xoá được sau 30 ngày
  exported_at     timestamptz,                    -- đã xuất sổ phí phạt và nhật ký ra tệp (dist/export.js ghi)
  storage_bytes   bigint  NOT NULL DEFAULT 1099511627776 CHECK (storage_bytes > 0),
  requests_per_s  integer NOT NULL DEFAULT 100 CHECK (requests_per_s > 0),
  worker_slots    integer NOT NULL DEFAULT 2   CHECK (worker_slots > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'closing') = (closing_at IS NOT NULL))
);

-- id và slug đã nằm trong mọi bảng, tên bucket và chỉ mục, nên không đổi được.
CREATE FUNCTION tenancy.keep_slug() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'tenant id/slug is immutable' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER tenant_keep_slug BEFORE UPDATE ON tenancy.tenant FOR EACH ROW
  WHEN (OLD.slug IS DISTINCT FROM NEW.slug OR OLD.id IS DISTINCT FROM NEW.id)
  EXECUTE FUNCTION tenancy.keep_slug();

CREATE TABLE tenancy.domain (
  domain       text PRIMARY KEY                   -- một tên miền chỉ thuộc một trường
               CHECK (domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  tenant_id    uuid NOT NULL REFERENCES tenancy.tenant,
  app          text NOT NULL CHECK (app IN ('web','admin','media','repo')),  -- repo: giao diện DSpace và OAI-PMH
  is_primary   boolean NOT NULL DEFAULT false,    -- dùng cho URL chuẩn, sitemap, email
  verified_at  timestamptz                        -- đã chứng minh sở hữu qua bản ghi DNS
);
CREATE UNIQUE INDEX one_primary_domain ON tenancy.domain (tenant_id, app) WHERE is_primary;

CREATE TABLE tenancy.integration (
  tenant_id   uuid NOT NULL REFERENCES tenancy.tenant,
  kind        text NOT NULL CHECK (kind IN ('oidc','lms','sis','smtp','sru')),
  config      jsonb NOT NULL DEFAULT '{}',        -- {"issuer": "...", "client_id": "..."}
  secret_ref  text CHECK (secret_ref LIKE 'vault:%'),  -- chỉ là đường dẫn tới Vault
  PRIMARY KEY (tenant_id, kind),
  CHECK (NOT jsonb_path_exists(config,   -- ở mọi cấp, không chỉ cấp 1
    '$.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "^(client_secret|secret|password|private_key|token)$")'))
);

-- Không có lối vào riêng cho người vận hành. Ai cần xem dữ liệu nghiệp vụ, kể cả để hỗ trợ kỹ thuật,
-- phải có hồ sơ trong trường và được cấp đúng vai trò ở iam.role_grant, có expires_at nếu chỉ tạm thời.

-- Ứng dụng không đọc được các bảng trên, chỉ gọi các lối vào hẹp dưới đây.
-- Tên miền lạ, chưa xác minh hoặc trường không hoạt động: không có dòng nào, trả 404.
CREATE FUNCTION tenancy.resolve(p_domain text)
RETURNS TABLE (tenant_id uuid, slug text, app text, requests_per_s integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.id, t.slug, d.app, t.requests_per_s
    FROM tenancy.domain d JOIN tenancy.tenant t ON t.id = d.tenant_id
   WHERE d.domain = lower(p_domain) AND d.verified_at IS NOT NULL AND t.status = 'active'
$$;
CREATE FUNCTION tenancy.active_tenants()              -- cho tác vụ nền đi lần lượt từng trường
RETURNS TABLE (tenant_id uuid, slug text, worker_slots integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT id, slug, worker_slots FROM tenancy.tenant WHERE status = 'active'
$$;
-- Hai lối vào cho lệnh xuất dữ liệu (dist/export.js). Chờ 5 phút sau khi đóng: lúc đó API đã quên tên miền
-- (nhớ 60 giây) và mọi giao dịch dở đã xong, nên không còn dòng nào ghi thêm sau khi xuất.
CREATE FUNCTION tenancy.closing_tenant(p_slug text) RETURNS TABLE (tenant_id uuid, slug text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.id, t.slug FROM tenancy.tenant t
   WHERE t.slug = p_slug AND t.status = 'closing' AND t.closing_at <= now() - interval '5 minutes'
$$;
CREATE FUNCTION tenancy.mark_exported() RETURNS void   -- trường của giao dịch hiện tại
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE tenancy.tenant SET exported_at = now()        -- lúc giao dịch xuất bắt đầu, không phải lúc xong
   WHERE id = tenancy.current_tenant() AND status = 'closing' AND closing_at <= now() - interval '5 minutes';
  IF NOT FOUND THEN RAISE EXCEPTION 'tenant not ready to export' USING ERRCODE = 'P0001'; END IF;
END $$;
-- Quản trị trường đổi cấu hình đăng nhập của chính trường mình (docs/18, mục 18.4): chỉ dòng 'oidc' của trường đang
-- đặt trong giao dịch, chỉ các khoá đã biết, và chỉ khi cấu hình vẫn đúng là bản người sửa đã xem (p_expected), để hai
-- người sửa cùng lúc không đè nhau. API chỉ gọi hàm này từ endpoint của vai trò tenant_admin; unilib_platform không gọi được.
CREATE FUNCTION tenancy.set_login_config(p_expected jsonb, p_config jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k text;
BEGIN
  IF tenancy.current_tenant() IS NULL THEN RAISE EXCEPTION 'tenant not set' USING ERRCODE = 'P0001'; END IF;
  IF jsonb_typeof(p_config) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'login config must be an object' USING ERRCODE = '22023'; END IF;
  FOR k IN SELECT jsonb_object_keys(p_config) LOOP
    IF k NOT IN ('issuer','web_client_id','admin_client_id','code_claim','scope','second_factors') THEN
      RAISE EXCEPTION 'unknown login config key %', k USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF NOT (p_config ? 'issuer' AND p_config ? 'web_client_id' AND p_config ? 'code_claim')
     OR (p_config ? 'admin_client_id' AND jsonb_array_length(coalesce(p_config->'second_factors', '[]')) = 0) THEN
    RAISE EXCEPTION 'login config incomplete' USING ERRCODE = '22023';
  END IF;
  UPDATE tenancy.integration SET config = p_config
   WHERE tenant_id = tenancy.current_tenant() AND kind = 'oidc' AND config = p_expected;
  IF NOT FOUND THEN RAISE EXCEPTION 'login config changed meanwhile' USING ERRCODE = 'P0001'; END IF;
END $$;
-- Cấu hình đăng nhập LẦN ĐẦU của một trường mới (lệnh unilib-admin, docs/dac-ta/cai-dat-van-hanh.md mục 3.5). Quản trị trường chỉ
-- đăng nhập được khi dòng 'oidc' đã có, mà set_login_config chỉ sửa dòng đã có và không tài khoản nào ngoài superuser ghi được
-- tenancy.integration: hàm này giải vòng chờ đó. Hẹp có chủ đích: chỉ cho trường của giao dịch đang đặt, chỉ khi trường còn
-- 'provisioning' (chưa mở cho ai) và chưa có dòng 'oidc'; cùng danh sách khoá và luật "phải có bước hai" như set_login_config.
-- Chỉ unilib_worker gọi được; API và unilib_platform thì không.
CREATE FUNCTION tenancy.seed_login_config(p_config jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k text;
BEGIN
  IF tenancy.current_tenant() IS NULL THEN RAISE EXCEPTION 'tenant not set' USING ERRCODE = 'P0001'; END IF;
  IF jsonb_typeof(p_config) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'login config must be an object' USING ERRCODE = '22023'; END IF;
  FOR k IN SELECT jsonb_object_keys(p_config) LOOP
    IF k NOT IN ('issuer','web_client_id','admin_client_id','code_claim','scope','second_factors') THEN
      RAISE EXCEPTION 'unknown login config key %', k USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF NOT (p_config ? 'issuer' AND p_config ? 'web_client_id' AND p_config ? 'code_claim')
     OR (p_config ? 'admin_client_id' AND jsonb_array_length(coalesce(p_config->'second_factors', '[]')) = 0) THEN
    RAISE EXCEPTION 'login config incomplete' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT FROM tenancy.tenant WHERE id = tenancy.current_tenant() AND status = 'provisioning') THEN
    RAISE EXCEPTION 'tenant is not provisioning' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES (tenancy.current_tenant(), 'oidc', p_config)
    ON CONFLICT (tenant_id, kind) DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'login config already exists' USING ERRCODE = 'P0001'; END IF;
END $$;
CREATE VIEW tenancy.my_tenant WITH (security_barrier) AS
  SELECT id, slug, name, handle_prefix, storage_bytes FROM tenancy.tenant
   WHERE id = tenancy.current_tenant();
CREATE VIEW tenancy.my_integration WITH (security_barrier) AS
  SELECT kind, config, secret_ref FROM tenancy.integration
   WHERE tenant_id = tenancy.current_tenant();
CREATE VIEW tenancy.my_domain WITH (security_barrier) AS
  SELECT domain, app, is_primary FROM tenancy.domain
   WHERE tenant_id = tenancy.current_tenant() AND verified_at IS NOT NULL;
