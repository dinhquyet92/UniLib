-- UniLib - CSDL điều khiển (PostgreSQL 18+), dùng chung cho mọi trường.
-- Chỉ trả lời hai câu: "tên miền này là của trường nào" và "trường đó nối tới đâu".
-- KHÔNG chứa dữ liệu bạn đọc, sách, hay mật khẩu. Mỗi trường có CSDL riêng nạp từ
-- schema.sql; thương hiệu nằm trong CSDL của trường (platform.brand).

BEGIN;

CREATE EXTENSION IF NOT EXISTS citext;
CREATE SCHEMA control;

CREATE TABLE control.tenant (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  slug            text NOT NULL UNIQUE CHECK (slug ~ '^[a-z][a-z0-9]{1,20}$'),
  name            text NOT NULL,
  status          text NOT NULL DEFAULT 'provisioning'
                  CHECK (status IN ('provisioning','active','suspended','closing')),
  db_cluster      text NOT NULL DEFAULT 'main',   -- trường lớn chuyển sang cụm riêng
  db_name         text NOT NULL GENERATED ALWAYS AS ('unilib_' || slug) STORED,
  schema_version  text,                           -- bản migration đang chạy
  storage_bytes   bigint  NOT NULL DEFAULT 1099511627776 CHECK (storage_bytes > 0),
  requests_per_s  integer NOT NULL DEFAULT 100 CHECK (requests_per_s > 0),
  worker_slots    integer NOT NULL DEFAULT 2   CHECK (worker_slots > 0),
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Slug đã nằm trong tên CSDL, bucket, chỉ mục, nên không đổi được.
CREATE FUNCTION control.keep_slug() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'tenant id/slug is immutable' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER tenant_keep_slug BEFORE UPDATE ON control.tenant FOR EACH ROW
  WHEN (OLD.slug IS DISTINCT FROM NEW.slug OR OLD.id IS DISTINCT FROM NEW.id)
  EXECUTE FUNCTION control.keep_slug();

CREATE TABLE control.tenant_domain (
  domain       citext PRIMARY KEY                 -- một tên miền chỉ thuộc một trường
               CHECK (domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  tenant_id    uuid NOT NULL REFERENCES control.tenant,
  app          text NOT NULL CHECK (app IN ('web','admin','media')),
  is_primary   boolean NOT NULL DEFAULT false,    -- dùng cho URL chuẩn, sitemap, email
  verified_at  timestamptz                        -- đã chứng minh sở hữu qua bản ghi DNS
);
CREATE UNIQUE INDEX one_primary_domain ON control.tenant_domain (tenant_id, app) WHERE is_primary;

CREATE TABLE control.tenant_integration (
  tenant_id   uuid NOT NULL REFERENCES control.tenant,
  kind        text NOT NULL CHECK (kind IN ('oidc','lms','sis','smtp')),
  config      jsonb NOT NULL DEFAULT '{}',        -- {"issuer": "...", "client_id": "..."}
  secret_ref  text CHECK (secret_ref LIKE 'vault:%'),  -- chỉ là đường dẫn tới Vault
  PRIMARY KEY (tenant_id, kind),
  CHECK (NOT config ?| ARRAY['client_secret','secret','password','private_key','token'])
);

-- Người vận hành nền tảng không đọc được dữ liệu của trường. Khi cần hỗ trợ:
-- trường duyệt, có hạn, và để lại dấu vết.
CREATE TABLE control.support_access (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES control.tenant,
  operator     text NOT NULL,
  approved_by  text NOT NULL,                     -- người của trường
  reason       text NOT NULL CHECK (length(reason) >= 10),
  granted_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  CHECK (approved_by <> operator),
  CHECK (expires_at > granted_at AND expires_at <= granted_at + interval '4 hours')
);
CREATE FUNCTION control.reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER support_append_only BEFORE UPDATE OR DELETE ON control.support_access
  FOR EACH ROW EXECUTE FUNCTION control.reject_change();

-- Thứ duy nhất ứng dụng đọc khi nhận yêu cầu. Trường tạm dừng hoặc tên miền
-- chưa xác minh thì không có dòng nào, và ứng dụng trả 404.
CREATE VIEW control.route AS
  SELECT d.domain, d.app, d.is_primary, t.id AS tenant_id, t.slug, t.db_cluster, t.db_name,
         t.requests_per_s, t.worker_slots
  FROM control.tenant_domain d JOIN control.tenant t ON t.id = d.tenant_id
  WHERE t.status = 'active' AND d.verified_at IS NOT NULL;

COMMIT;
