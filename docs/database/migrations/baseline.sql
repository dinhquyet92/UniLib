-- UniLib: lược đồ đóng băng ngày 2026-12-25. KHÔNG SỬA tệp này; thay đổi là tệp NNNN-<tên>.sql.
-- Cài mới: psql -X -v ON_ERROR_STOP=1 -d <CSDL> -f baseline.sql && node ops/migrate/migrate.mjs baseline --db <CSDL>
BEGIN;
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
CREATE VIEW tenancy.my_tenant WITH (security_barrier) AS
  SELECT id, slug, name, handle_prefix, storage_bytes FROM tenancy.tenant
   WHERE id = tenancy.current_tenant();
CREATE VIEW tenancy.my_integration WITH (security_barrier) AS
  SELECT kind, config, secret_ref FROM tenancy.integration
   WHERE tenant_id = tenancy.current_tenant();
CREATE VIEW tenancy.my_domain WITH (security_barrier) AS
  SELECT domain, app, is_primary FROM tenancy.domain
   WHERE tenant_id = tenancy.current_tenant() AND verified_at IS NOT NULL;

-- Người dùng, cơ sở, khoa, vai trò (docs/09, docs/18).

CREATE SCHEMA iam;

CREATE TABLE iam.library (                   -- cơ sở / chi nhánh / kho
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  code        text NOT NULL,
  name        jsonb NOT NULL,                -- {"vi": "...", "en": "..."}
  timezone    text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  networks    cidr[] NOT NULL DEFAULT '{}',  -- mạng của cơ sở, cho tài liệu chỉ đọc tại chỗ
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE iam.person (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  external_id   text,                        -- mã SV/CB từ hệ thống đào tạo / nhân sự
  idp_subject   text,                        -- claim "sub" từ WSO2
  email         text CHECK (email = lower(email)),         -- không dùng citext, xem 99-bao-ve.sql
  full_name     text NOT NULL,
  status        text NOT NULL DEFAULT 'active'
                CHECK (status IN ('active','suspended','departed','erased')),
  source        text NOT NULL DEFAULT 'sis' CHECK (source IN ('sis','hr','local')),
  synced_at     timestamptz,
  keep_history  boolean NOT NULL DEFAULT false,   -- bạn đọc chọn giữ lịch sử mượn (không ẩn danh sau 90 ngày)
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, external_id),
  UNIQUE (tenant_id, idp_subject),
  UNIQUE (tenant_id, email)
);

-- Một người có thể vừa là học viên cao học vừa là trợ giảng.
CREATE TABLE iam.affiliation (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  person_id   uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN
              ('undergraduate','postgraduate','lecturer','staff','alumni','guest')),
  org_unit    text,                          -- mã khoa / viện
  valid       daterange NOT NULL,
  EXCLUDE USING gist (tenant_id WITH =, person_id WITH =, kind WITH =,
                      (coalesce(org_unit,'')) WITH =, valid WITH &&),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);

CREATE TABLE iam.role_grant (                -- vai trò nghiệp vụ, có phạm vi
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  person_id   uuid NOT NULL,
  role        text NOT NULL,                 -- 'cataloger', 'circulation_desk', ...
  library_id  uuid,                          -- NULL = toàn hệ thống
  granted_by  uuid,
  expires_at  timestamptz,
  UNIQUE NULLS NOT DISTINCT (tenant_id, person_id, role, library_id),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, granted_by) REFERENCES iam.person
);

-- Lần đăng nhập không nối được với hồ sơ nào (docs/18, mục 18.3): mã trong token không có trong iam.person,
-- hoặc mã đó đã nối với một tài khoản đăng nhập khác. Mỗi tài khoản đăng nhập có tối đa một dòng đang chờ;
-- đăng nhập lại thì cập nhật dòng đó. Tên và email lấy từ ID token, chỉ để thủ thư nhận ra người.
CREATE TABLE iam.account_mismatch (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  idp_subject   text NOT NULL,
  code          text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('not_found','conflict')),
  claimed_name  text,
  claimed_email text,
  first_seen    timestamptz NOT NULL DEFAULT now(),
  last_seen     timestamptz NOT NULL DEFAULT now(),
  attempts      integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  resolution    text CHECK (resolution IN ('linked','relinked','auto_linked','dismissed')),
  resolved_at   timestamptz,
  resolved_by   uuid,                        -- NULL khi tự nối được ở lần đăng nhập sau
  person_id     uuid,                        -- hồ sơ đã nối, nếu có
  note          text CHECK (length(note) <= 500),
  CHECK ((resolution IS NULL) = (resolved_at IS NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, resolved_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE SET NULL (person_id)
);
CREATE UNIQUE INDEX account_mismatch_open ON iam.account_mismatch (tenant_id, idp_subject) WHERE resolved_at IS NULL;

-- Danh mục khoa, viện. iam.affiliation.org_unit và course.course.org_unit vốn đã ghi mã khoa dạng chữ.
CREATE TABLE iam.org_unit (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  code        text NOT NULL CHECK (code ~ '^[A-Za-z0-9._-]{1,30}$'),
  name        jsonb NOT NULL CHECK (name ? 'vi' AND length(name->>'vi') BETWEEN 1 AND 200),
  active      boolean NOT NULL DEFAULT true,  -- ngừng dùng: tài liệu cũ giữ khoa, không chọn cho tài liệu mới
  position    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, code)
);
CREATE FUNCTION iam.keep_org_unit_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code <> OLD.code THEN RAISE EXCEPTION 'org unit code is immutable' USING ERRCODE = 'P0001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER org_unit_keep_code BEFORE UPDATE OF code ON iam.org_unit FOR EACH ROW
  EXECUTE FUNCTION iam.keep_org_unit_code();

-- Hệ thống khác được gọi API bằng token máy (docs/dac-ta/sis.md, mục 1). Bí mật của máy nằm ở WSO2 của trường, không ở đây.

CREATE TABLE iam.machine_client (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  client_id    text NOT NULL CHECK (client_id ~ '^[!-~]{1,200}$'),   -- client id trên máy chủ định danh của trường
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  scopes       text[] NOT NULL CHECK (cardinality(scopes) > 0 AND array_position(scopes, NULL) IS NULL),
  library_id   uuid,                         -- máy đặt ở một cơ sở (trạm tự mượn); NULL: không gắn cơ sở nào
  enabled      boolean NOT NULL DEFAULT true,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,                  -- chỉ cập nhật mỗi giờ một lần
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, client_id),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);

-- Hạ tầng dùng chung: nhận diện trường, sự kiện, cờ tính năng, nhật ký kiểm toán. Đứng trước các module nghiệp vụ vì sổ chỉ thêm của
-- module nào cũng dùng platform.reject_change().

CREATE SCHEMA platform;

-- Tỉ lệ tương phản WCAG 2.x giữa hai màu #rrggbb.
CREATE FUNCTION platform.luminance(hex text) RETURNS double precision
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT sum(w * CASE WHEN c <= 0.04045 THEN c / 12.92
                      ELSE power((c + 0.055) / 1.055, 2.4) END)
  FROM (SELECT w, get_byte(decode(substr(hex, 2), 'hex'), i) / 255.0::double precision AS c
        FROM (VALUES (0, 0.2126), (1, 0.7152), (2, 0.0722)) AS k(i, w)) AS x
$$;
CREATE FUNCTION platform.contrast(a text, b text) RETURNS double precision
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT (greatest(platform.luminance(a), platform.luminance(b)) + 0.05)
       / (least(platform.luminance(a), platform.luminance(b)) + 0.05)
$$;

-- Nhận diện thương hiệu của trường, có phiên bản. Chỉ lưu giá trị, không lưu CSS.
CREATE TABLE platform.brand (
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  version        integer NOT NULL CHECK (version > 0),
  status         text NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft','published','archived')),
  school_name    jsonb NOT NULL CHECK (school_name ? 'vi'),    -- {"vi": "...", "en": "..."}
  library_name   jsonb NOT NULL CHECK (library_name ? 'vi'),
  primary_color  text NOT NULL CHECK (primary_color ~ '^#[0-9a-f]{6}$'),
  accent_color   text NOT NULL CHECK (accent_color  ~ '^#[0-9a-f]{6}$'),
  heading_font   text NOT NULL DEFAULT 'serif'  CHECK (heading_font IN ('serif','sans')),
  corner         text NOT NULL DEFAULT 'square' CHECK (corner IN ('square','soft','round')),
  logo_key       text,                       -- khoá tệp trong bucket serving của trường
  favicon_key    text,
  hero_key       text,                       -- ảnh trang chủ; trống thì dùng tranh mặc định
  contact        jsonb NOT NULL DEFAULT '{}',-- địa chỉ, điện thoại, email ở chân trang
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz,
  CHECK ((status = 'draft') = (published_at IS NULL)),
  -- Bản nháp được phép xấu; bản công bố phải đọc được (WCAG AA): chữ trắng trên
  -- màu chính, liên kết màu chính trên nền trắng, chữ đậm trên màu nhấn.
  CONSTRAINT brand_readable CHECK (status = 'draft' OR (
    platform.contrast(primary_color, '#ffffff') >= 4.5 AND
    platform.contrast(accent_color,  '#23181a') >= 4.5)),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, version),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
CREATE UNIQUE INDEX one_published_brand ON platform.brand (tenant_id) WHERE status = 'published';
CREATE UNIQUE INDEX one_draft_brand     ON platform.brand (tenant_id) WHERE status = 'draft';

-- Bản đã công bố chỉ được đổi trạng thái, để quay lại đúng bản cũ.
CREATE FUNCTION platform.freeze_brand() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.status = 'draft'
     OR to_jsonb(NEW) - 'status' - 'published_at' <> to_jsonb(OLD) - 'status' - 'published_at' THEN
    RAISE EXCEPTION 'published brand is read-only' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER brand_freeze BEFORE UPDATE OR DELETE ON platform.brand FOR EACH ROW
  WHEN (OLD.status <> 'draft') EXECUTE FUNCTION platform.freeze_brand();

-- Sự kiện nghiệp vụ, ghi cùng giao dịch với thay đổi. Worker đọc ra rồi giao cho các consumer (docs/dac-ta/events.md).
CREATE TABLE platform.outbox (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id              uuid NOT NULL DEFAULT uuidv7(),
  type            text NOT NULL               -- 'vn.edu.unilib.loan.created.v1'; sai dạng thì không consumer nào khớp
                  CHECK (type ~ '^vn\.edu\.unilib\.[a-z_]+\.[a-z_]+\.v[1-9][0-9]*$'),
  subject         text NOT NULL,
  data            jsonb NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  attempts        integer NOT NULL DEFAULT 0, -- số lần worker đã nhận sự kiện này để giao
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  published_at    timestamptz,                -- mọi consumer đã xử lý xong
  failed_at       timestamptz,                -- thử đủ số lần vẫn lỗi, chờ người xem
  PRIMARY KEY (tenant_id, id),
  CHECK (published_at IS NULL OR failed_at IS NULL)
);
CREATE INDEX outbox_pending ON platform.outbox (tenant_id, next_attempt_at, id)
  WHERE published_at IS NULL AND failed_at IS NULL;

-- Consumer nào đã xử lý sự kiện nào, ghi cùng giao dịch xử lý để giao lại không làm hai lần.
CREATE TABLE platform.inbox (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  event_id     uuid NOT NULL,
  consumer     text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, event_id, consumer)
);

-- Cờ tính năng theo trường. Không có dòng là tắt.
CREATE TABLE platform.feature (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  enabled    boolean NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Hệ thống ngoài nhận sự kiện (docs/dac-ta/events.md, mục 4). Không có khoá ký ở đây: khoá suy ra từ khoá gốc trong kho bí mật.
CREATE TABLE platform.webhook_endpoint (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id              uuid NOT NULL DEFAULT uuidv7(),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  url             text NOT NULL CHECK (url ~ '^https?://' AND length(url) <= 500),
  types           text[] NOT NULL CHECK (cardinality(types) > 0 AND array_position(types, NULL) IS NULL),
  enabled         boolean NOT NULL DEFAULT true,
  key_version     integer NOT NULL DEFAULT 1 CHECK (key_version > 0),
  old_key_until   timestamptz,                -- tới lúc này vẫn ký thêm bằng khoá trước đó
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);

-- Một sự kiện gửi cho một nơi nhận. Nội dung đọc từ outbox lúc gửi, nên xoá sự kiện là xoá luôn, không còn bản chép nào.
CREATE TABLE platform.webhook_delivery (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  event_id        uuid NOT NULL,
  endpoint_id     uuid NOT NULL,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  last_error      text,
  finished_at     timestamptz,
  PRIMARY KEY (tenant_id, event_id, endpoint_id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES platform.outbox ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, endpoint_id) REFERENCES platform.webhook_endpoint ON DELETE CASCADE,
  CHECK ((status = 'queued') = (finished_at IS NULL))
);
CREATE INDEX webhook_pending ON platform.webhook_delivery (tenant_id, next_attempt_at) WHERE status = 'queued';
CREATE INDEX ON platform.webhook_delivery (tenant_id, endpoint_id, status);

CREATE TABLE platform.idempotency_key (      -- API ghi an toàn khi gọi lại
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  client_id    text NOT NULL,
  key          text NOT NULL,
  request_hash bytea NOT NULL,
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, client_id, key)
);

CREATE TABLE platform.audit_log (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid,
  actor_kind  text NOT NULL CHECK (actor_kind IN ('person','client','system')),
  action      text NOT NULL,                 -- 'access.policy.update'
  resource    text NOT NULL,
  ip          inet,
  detail      jsonb NOT NULL DEFAULT '{}',   -- không chứa nội dung đọc của bạn đọc
  PRIMARY KEY (tenant_id, at, id)
) PARTITION BY RANGE (at);
CREATE INDEX ON platform.audit_log (tenant_id, resource, at);  -- "ai đã sửa biểu ghi này"
-- Không có phân vùng DEFAULT: dòng nằm trong DEFAULT sẽ chặn việc gắn phân vùng theo tháng
-- chồng lên khoảng đó. Phân vùng theo tháng do platform.ensure_audit_partitions() tạo (xem dưới).

-- Chỉ thêm: chặn sửa/xoá. Tài khoản ứng dụng không phải chủ sở hữu bảng nên
-- không tắt được trigger. Hết hạn lưu trữ thì gỡ cả phân vùng, không DELETE (xem drop_expired_audit_partitions).
CREATE FUNCTION platform.reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER audit_append_only  BEFORE UPDATE OR DELETE ON platform.audit_log
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

-- Nhật ký kiểm toán không có phân vùng DEFAULT, nên hết phân vùng là mọi thao tác có ghi nhật ký
-- đều lỗi. Trả về số tháng SAU tháng này đã có phân vùng liền nhau (tính tới 12); -1: tháng này cũng thiếu.
CREATE FUNCTION platform.audit_months_ahead() RETURNS integer
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(min(i), 13) - 1 FROM generate_series(0, 12) i
   WHERE NOT EXISTS (
     SELECT FROM pg_catalog.pg_inherits h JOIN pg_catalog.pg_class c ON c.oid = h.inhrelid
      WHERE h.inhparent = 'platform.audit_log'::regclass AND c.relname = 'audit_log_' ||
            to_char(date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => i), 'YYYYMM'))
$$;

-- Tạo phân vùng cho tháng này và 3 tháng tới, trả về audit_months_ahead(). Worker gọi lúc khởi động và
-- định kỳ. Chạy bằng quyền chủ sở hữu vì tài khoản của worker không tạo được bảng, nên cố ý không có
-- tham số: người gọi không chọn được tên bảng, khoảng thời gian hay số lượng.
--   * Ranh giới tháng luôn theo giờ UTC, không theo múi giờ của kết nối. Theo kết nối thì hai lần gọi
--     từ hai múi giờ cho khoảng chồng nhau (lỗi) hoặc hở vài giờ (không ghi được nhật ký).
--   * ATTACH chỉ khoá nhẹ bảng cha: thao tác đang ghi nhật ký không phải chờ. PARTITION OF thì khoá hẳn.
--   * Đủ phân vùng rồi thì không khoá gì. Hai worker gọi cùng lúc thì lần lượt; chờ quá 3 giây thì
--     báo lỗi để lần sau thử lại, không bắt ai chờ theo.
-- Hết hạn lưu trữ thì gỡ cả phân vùng, không DELETE (platform.drop_expired_audit_partitions(), dưới).
CREATE FUNCTION platform.ensure_audit_partitions() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '3s' AS $$
DECLARE this_month timestamp := date_trunc('month', now() AT TIME ZONE 'UTC'); m timestamp; part text;
BEGIN
  IF platform.audit_months_ahead() >= 3 THEN RETURN platform.audit_months_ahead(); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform.audit_log', 0));
  FOR i IN 0..3 LOOP
    m := this_month + make_interval(months => i);
    part := format('platform.%I', 'audit_log_' || to_char(m, 'YYYYMM'));
    CONTINUE WHEN EXISTS (SELECT FROM pg_catalog.pg_inherits
                           WHERE inhparent = 'platform.audit_log'::regclass AND inhrelid = to_regclass(part));
    EXECUTE format('CREATE TABLE %s (LIKE platform.audit_log INCLUDING ALL)', part);
    PERFORM tenancy.protect(part::regclass);           -- bảo vệ trước khi có dòng nào
    EXECUTE format('ALTER TABLE platform.audit_log ATTACH PARTITION %s FOR VALUES FROM (%L) TO (%L)', part,
                   to_char(m, 'YYYY-MM-DD "00:00+00"'), to_char(m + interval '1 month', 'YYYY-MM-DD "00:00+00"'));
  END LOOP;
  RETURN platform.audit_months_ahead();
END $$;

-- Gỡ phân vùng đã quá hạn lưu trữ 24 tháng (docs/03, mục 3.4), trả về số phân vùng đã gỡ. Worker gọi
-- cùng lúc với hàm trên. Cố ý không có tham số, cùng lý do: người gọi không chọn được bảng hay thời hạn.
--   * Chỉ gỡ phân vùng có cả tháng nằm trước mốc "đầu tháng này theo giờ UTC lùi 24 tháng", nên luôn còn
--     đủ 24 tháng trọn vẹn cộng tháng đang chạy. Kiểm cả tên lẫn ranh giới thật của phân vùng.
--   * DROP một phân vùng phải khoá hẳn bảng cha. Lúc chờ khoá, thao tác ghi nhật ký mới cũng phải chờ theo,
--     nên chỉ chờ tối đa 1 giây rồi báo lỗi để lần sau thử lại. Không có gì để gỡ thì không khoá gì.
--   * DROP chứ không DELETE: trigger chỉ thêm vẫn chặn mọi lệnh xoá từng dòng.
CREATE FUNCTION platform.drop_expired_audit_partitions() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '1s' AS $$
DECLARE
  keep_from timestamptz := (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '24 months') AT TIME ZONE 'UTC';
  part regclass; n integer := 0;
BEGIN
  FOR part IN
    SELECT c.oid::regclass FROM pg_catalog.pg_inherits h
      JOIN pg_catalog.pg_class c ON c.oid = h.inhrelid
      JOIN pg_catalog.pg_namespace s ON s.oid = c.relnamespace
     WHERE h.inhparent = 'platform.audit_log'::regclass AND s.nspname = 'platform'
       AND c.relname ~ '^audit_log_[0-9]{6}$'
       AND to_timestamp(substr(c.relname, 11), 'YYYYMM')::timestamp AT TIME ZONE 'UTC' < keep_from
       AND (regexp_match(pg_catalog.pg_get_expr(c.relpartbound, c.oid), 'TO \(''([^'']+)''\)'))[1]::timestamptz <= keep_from
     ORDER BY c.relname
  LOOP
    IF n = 0 THEN PERFORM pg_advisory_xact_lock(hashtextextended('platform.audit_log', 0)); END IF;
    EXECUTE format('DROP TABLE %s', part);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- Logo, biểu tượng trình duyệt, ảnh trang chủ (docs/09, mục 9.4). Tệp người dùng tải lên nằm ở 'source' cho tới khi
-- worker quét virus và vẽ lại trong container cách ly; chỉ bản vẽ lại ('image', PNG hoặc WebP) được phát ra ngoài.
-- platform.brand giữ mã ảnh ở logo_key, favicon_key, hero_key.
CREATE TABLE platform.brand_image (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id         uuid NOT NULL DEFAULT uuidv7(),
  kind       text NOT NULL CHECK (kind IN ('logo','favicon','hero')),
  state      text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','done','rejected')),
  problem    text,                                -- câu nói cho quản trị trường
  source     bytea CHECK (length(source) <= 5 * 1024 * 1024),
  image      bytea,
  media_type text CHECK (media_type IN ('image/png','image/webp')),
  attempts   integer NOT NULL DEFAULT 0,
  next_at    timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'done') = (image IS NOT NULL AND media_type IS NOT NULL)),
  CHECK ((state = 'queued') = (source IS NOT NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
CREATE INDEX ON platform.brand_image (tenant_id, next_at) WHERE state = 'queued';

-- Biểu ghi, bản in, bộ sưu tập, tên kiểm soát.

CREATE SCHEMA catalog;

CREATE TABLE catalog.work (                  -- tác phẩm trừu tượng, gom các ấn bản
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  title       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE catalog.instance (              -- ấn bản cụ thể: thứ người dùng tìm thấy
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  work_id        uuid,
  kind           text NOT NULL CHECK (kind IN
                 ('book','textbook','thesis','article','journal','dataset',
                  'audio','video','map','learning_object','learning_resource','other')),
  title          text NOT NULL,
  subtitle       text,
  language       text NOT NULL DEFAULT 'vi',
  publisher      text,
  published_year smallint CHECK (published_year BETWEEN 1000 AND 2200),
  abstract       jsonb,                      -- song ngữ
  marc           jsonb,                      -- MARC21 dạng JSON, giữ nguyên không mất mát
  import_id      uuid,                       -- lần nhập tệp MARC đã tạo ra biểu ghi này
  import_key     bytea,                      -- băm biểu ghi gốc: nhập lại cùng tệp không sinh bản trùng
  title_key      text COLLATE "C",           -- nhan đề rút gọn để dò trùng, trigger tự ghi
  title_tail     text COLLATE "C",           -- title_key viết ngược, dò khi phần đầu khác nhau
  extra          jsonb NOT NULL DEFAULT '{}',
  visibility     text NOT NULL DEFAULT 'staff'   -- công bố là hành động chủ động
                 CHECK (visibility IN ('public','staff','withdrawn')),
  first_public_at timestamptz,               -- từng công bố thì khi gỡ phải báo "đã xoá"
  version        integer NOT NULL DEFAULT 1, -- khoá lạc quan khi nhiều người biên mục
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (visibility <> 'public' OR first_public_at IS NOT NULL),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, work_id) REFERENCES catalog.work
);
CREATE INDEX ON catalog.instance (tenant_id, work_id);
CREATE INDEX instance_harvest ON catalog.instance (tenant_id, updated_at, id)  -- OAI-PMH
  WHERE first_public_at IS NOT NULL;
CREATE INDEX instance_newest ON catalog.instance (tenant_id, first_public_at DESC, id DESC)
  WHERE visibility = 'public';               -- LMS bấm Tìm với ô trống

CREATE INDEX instance_recent ON catalog.instance (tenant_id, updated_at DESC, id DESC);
CREATE INDEX ON catalog.instance (tenant_id, title_key);
CREATE INDEX ON catalog.instance (tenant_id, title_tail);
CREATE UNIQUE INDEX one_instance_per_import ON catalog.instance (tenant_id, import_key);

-- Bỏ dấu, dấu câu và chữ hoa: hai cách ghi một nhan đề ra cùng một khoá.
CREATE FUNCTION catalog.title_key(p_title text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT left(trim(regexp_replace(
    lower(public.unaccent(normalize(p_title, NFC))), '[^[:alnum:]]+', ' ', 'g')), 200)
$$;
CREATE FUNCTION catalog.set_title_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.title_key  := catalog.title_key(NEW.title);
  NEW.title_tail := reverse(NEW.title_key);
  RETURN NEW;
END $$;
CREATE TRIGGER title_key BEFORE INSERT OR UPDATE OF title, title_key, title_tail ON catalog.instance
  FOR EACH ROW EXECUTE FUNCTION catalog.set_title_key();

CREATE TABLE catalog.marc_import (           -- mỗi lần nhập một tệp MARC, để hoàn tác theo lô
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  file_name   text NOT NULL,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  undone_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
ALTER TABLE catalog.instance ADD FOREIGN KEY (tenant_id, import_id) REFERENCES catalog.marc_import;
CREATE INDEX ON catalog.instance (tenant_id, import_id);

CREATE TABLE catalog.collection (            -- bộ sưu tập: "scope" của REST, "set" của OAI
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id        uuid NOT NULL DEFAULT uuidv7(),
  parent_id uuid,
  code      text NOT NULL,
  name      jsonb NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES catalog.collection,
  UNIQUE (tenant_id, code)
);
CREATE TABLE catalog.instance_collection (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  instance_id   uuid NOT NULL,
  collection_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, instance_id, collection_id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, collection_id) REFERENCES catalog.collection
);
CREATE INDEX ON catalog.instance_collection (tenant_id, collection_id);

CREATE TABLE catalog.identifier (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  instance_id uuid NOT NULL,
  scheme      text NOT NULL CHECK (scheme IN
              ('isbn','issn','doi','handle','oclc','local')),
  value       text NOT NULL,                 -- đã chuẩn hoá (ISBN-13 bỏ gạch)
  PRIMARY KEY (tenant_id, scheme, value, instance_id),   -- ISBN thực tế có thể bị in trùng
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE
);
CREATE INDEX ON catalog.identifier (tenant_id, instance_id);
CREATE UNIQUE INDEX one_target_per_handle     -- liên kết cố định chỉ trỏ một nơi
  ON catalog.identifier (tenant_id, value) WHERE scheme = 'handle';
CREATE UNIQUE INDEX one_handle_per_instance   -- và mỗi tài liệu giữ mãi một liên kết
  ON catalog.identifier (tenant_id, instance_id) WHERE scheme = 'handle';
CREATE TABLE catalog.handle_counter (        -- mỗi trường một dãy số, không dùng lại
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  last_value  bigint NOT NULL,
  PRIMARY KEY (tenant_id)
);
-- Giữ khoá dòng đếm của trường đến hết giao dịch gọi nó: gọi trong giao dịch ngắn riêng,
-- không gọi giữa một lô nhập dài, nếu không mọi lần cấp handle khác của trường sẽ chờ.
CREATE FUNCTION catalog.next_handle_suffix() RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO catalog.handle_counter AS c (last_value) VALUES (1)
  ON CONFLICT (tenant_id) DO UPDATE SET last_value = c.last_value + 1
  RETURNING last_value
$$;

CREATE TABLE catalog.authority (             -- tên tác giả, đề mục đã kiểm soát
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id        uuid NOT NULL DEFAULT uuidv7(),
  kind      text NOT NULL CHECK (kind IN ('person','organization','subject')),
  label     text NOT NULL,
  variants  text[] NOT NULL DEFAULT '{}',
  uri       text,                            -- ORCID, ROR, LCSH...
  person_id uuid,                            -- tác giả là người trong trường
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, uri),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person
);

CREATE INDEX ON catalog.authority (tenant_id, kind, label);

CREATE TABLE catalog.contribution (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  instance_id  uuid NOT NULL,
  position     smallint NOT NULL,
  authority_id uuid,
  display_name text NOT NULL,
  role         text NOT NULL DEFAULT 'author',  -- author, advisor, editor, translator
  PRIMARY KEY (tenant_id, instance_id, position),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, authority_id) REFERENCES catalog.authority
);
CREATE INDEX ON catalog.contribution (tenant_id, authority_id);

CREATE TABLE catalog.instance_subject (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  instance_id  uuid NOT NULL,
  authority_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, instance_id, authority_id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, authority_id) REFERENCES catalog.authority
);

CREATE TABLE catalog.item (                  -- bản in vật lý
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  instance_id  uuid NOT NULL,
  library_id   uuid NOT NULL,
  barcode      text NOT NULL,
  rfid_uid     text,
  call_number  text,
  shelf        text,
  loan_type    text NOT NULL DEFAULT 'standard',  -- standard, short, reference
  condition    text NOT NULL DEFAULT 'normal'
               CHECK (condition IN ('normal','repair','lost','withdrawn')),
  version      integer NOT NULL DEFAULT 1,      -- khoá lạc quan, như instance
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library,
  UNIQUE (tenant_id, barcode),
  UNIQUE (tenant_id, rfid_uid)
);
CREATE INDEX ON catalog.item (tenant_id, instance_id);
-- Khoa của tài liệu: khoá luận, luận văn, giáo trình do khoa biên soạn. Mã khoa không đổi được, nên không cần ON UPDATE.
ALTER TABLE catalog.instance ADD COLUMN org_unit text;
ALTER TABLE catalog.instance ADD FOREIGN KEY (tenant_id, org_unit) REFERENCES iam.org_unit;
CREATE INDEX ON catalog.instance (tenant_id, org_unit) WHERE org_unit IS NOT NULL;

-- Lần nhập từ tệp MARC hay từ bảng tính (Excel, CSV). Hoàn tác dùng chung.
ALTER TABLE catalog.marc_import ADD COLUMN format text NOT NULL DEFAULT 'marc' CHECK (format IN ('marc','sheet'));

-- Bộ sưu tập không được là cha của chính nó, kể cả qua nhiều cấp.
CREATE FUNCTION catalog.no_collection_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL AND EXISTS (
       WITH RECURSIVE up AS (
         SELECT id, parent_id FROM catalog.collection WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id
         UNION
         SELECT c.id, c.parent_id FROM catalog.collection c JOIN up ON c.tenant_id = NEW.tenant_id AND c.id = up.parent_id)
       SELECT FROM up WHERE id = NEW.id) THEN
    RAISE EXCEPTION 'collection cycle' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER collection_no_cycle BEFORE INSERT OR UPDATE OF parent_id ON catalog.collection FOR EACH ROW
  EXECUTE FUNCTION catalog.no_collection_cycle();

-- Tài liệu số, tải tệp lên, nộp luận văn (docs/07, docs/13), chữ từng trang (docs/16).

CREATE SCHEMA repository;

CREATE TABLE repository.digital_object (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),     -- mã tệp cố định cho bên ngoài
  instance_id   uuid NOT NULL,
  label         text NOT NULL,               -- 'Toàn văn', 'Phụ lục', 'Dữ liệu'
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance
);
CREATE INDEX ON repository.digital_object (tenant_id, instance_id);

CREATE TABLE repository.file (               -- bất biến: sửa = thêm phiên bản mới
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  digital_object_id uuid NOT NULL,
  version           integer NOT NULL,
  role              text NOT NULL CHECK (role IN
                    ('original','reading','ocr_text','page_images','thumbnail','hls')),
  storage_key       text NOT NULL,
  media_type        text NOT NULL,
  byte_size         bigint NOT NULL CHECK (byte_size >= 0),
  sha256            bytea NOT NULL CHECK (octet_length(sha256) = 32),
  page_count        integer CHECK (page_count > 0),   -- NULL: tệp không chia trang
  has_text          boolean,                 -- false: bản quét chưa có lớp chữ; NULL: không rõ
  scan_status       text NOT NULL DEFAULT 'pending'
                    CHECK (scan_status IN ('pending','clean','infected','failed')),
  fixity_checked_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, digital_object_id, version, role),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object,
  UNIQUE (tenant_id, storage_key)
);
CREATE INDEX ON repository.file (tenant_id, sha256);    -- phát hiện nộp trùng

-- Một lượt tải tệp lên, từ lúc nhận phần đầu tới lúc vào kho. Các phần nằm ở khu cách ly với
-- khoá '{id}/{số phần}'. Chỉ khi xong mới có dòng trong digital_object và file, nên tệp chưa quét
-- không bao giờ phát được. Worker giữ việc bằng lease: chết giữa chừng thì lượt khác làm lại.
CREATE TABLE repository.upload (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  instance_id       uuid NOT NULL,
  digital_object_id uuid NOT NULL DEFAULT uuidv7(),   -- tài liệu mới: mã sẽ dùng khi vào kho
  is_new            boolean NOT NULL,        -- false: phiên bản mới của tài liệu số đã có
  label             text,                    -- label và policy: chỉ cho tài liệu mới
  policy            jsonb,                   -- quyền đọc sẽ đặt; NULL = chưa cho ai đọc
  file_name         text NOT NULL,
  byte_size         bigint NOT NULL CHECK (byte_size > 0),
  part_size         integer NOT NULL CHECK (part_size > 0),
  received          integer NOT NULL DEFAULT 0,       -- số phần đã nhận, luôn liền nhau từ phần 1
  state             text NOT NULL DEFAULT 'receiving' CHECK (state IN
                    ('receiving','queued','scanning','storing',        -- đang làm
                     'done','rejected','infected','failed','cancelled')),
  problem           text,                    -- câu nói cho thủ thư
  version           integer,                 -- số phiên bản giữ chỗ từ khi bắt đầu cất vào kho
  attempts          integer NOT NULL DEFAULT 0,
  claim             uuid,                    -- lượt xử lý đang giữ việc
  next_at           timestamptz NOT NULL DEFAULT now(),  -- sớm nhất lúc này mới được (làm) lại
  cleaned_at        timestamptz,             -- đã xoá các phần ở khu cách ly
  created_by        uuid,                    -- NULL: lệnh ingest
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (is_new OR (label IS NULL AND policy IS NULL)),
  CHECK (NOT is_new OR label IS NOT NULL),
  CHECK (state NOT IN ('storing','done') OR version IS NOT NULL),
  UNIQUE (tenant_id, digital_object_id, version),     -- hai lượt không ghi chung một khoá tệp
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
CREATE INDEX ON repository.upload (tenant_id, instance_id);
CREATE INDEX upload_pending ON repository.upload (tenant_id, next_at)
  WHERE state IN ('queued','scanning','storing');

CREATE TABLE repository.submission (         -- nộp khoá luận, luận văn, bài báo
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  submitter_id  uuid NOT NULL,
  instance_id   uuid,                               -- có khi được duyệt
  collection_id uuid NOT NULL,
  metadata      jsonb NOT NULL,
  state         text NOT NULL DEFAULT 'draft' CHECK (state IN
                ('draft','submitted','advisor_review','library_review',
                 'changes_requested','approved','published','rejected')),
  licence_agreed_at timestamptz,
  version       integer NOT NULL DEFAULT 1,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (state = 'draft' OR licence_agreed_at IS NOT NULL),
  CHECK (state <> 'published' OR instance_id IS NOT NULL),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, submitter_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, collection_id) REFERENCES catalog.collection
);
CREATE INDEX ON repository.submission (tenant_id, state, updated_at);

-- Nộp và duyệt luận văn (docs/13).
-- Loại tài liệu nhận nộp. Trường khai lúc cài đặt; chưa có màn hình.
CREATE TABLE repository.submission_target (
  tenant_id        uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id               uuid NOT NULL DEFAULT uuidv7(),
  collection_id    uuid NOT NULL,             -- công bố xong thì vào bộ sưu tập này
  degree           text NOT NULL CHECK (degree IN ('bachelor','master','doctor')),
  label            jsonb NOT NULL,            -- {"vi": "Luận văn thạc sĩ"}
  open             boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, collection_id) REFERENCES catalog.collection
);

ALTER TABLE repository.submission
  ADD COLUMN target_id    uuid,
  ADD COLUMN advisor_id   uuid,
  ADD COLUMN access       jsonb,              -- quyền đọc thủ thư đặt khi duyệt, áp vào tài liệu số lúc công bố
  ADD COLUMN created_at   timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN submitted_at timestamptz,        -- lần nộp đầu: từ đây GVHD và thư viện mới thấy
  ADD COLUMN published_at timestamptz,
  ADD FOREIGN KEY (tenant_id, target_id) REFERENCES repository.submission_target,
  ADD FOREIGN KEY (tenant_id, advisor_id) REFERENCES iam.person,
  ADD CHECK (state = 'draft' OR submitted_at IS NOT NULL),
  ADD CHECK (state = 'draft' OR advisor_id IS NOT NULL),
  ADD CHECK (advisor_id IS DISTINCT FROM submitter_id),
  ADD CHECK (state NOT IN ('approved','published') OR access IS NOT NULL),
  ADD CHECK (state <> 'published' OR published_at IS NOT NULL);
CREATE UNIQUE INDEX one_submission_per_instance ON repository.submission (tenant_id, instance_id);
CREATE INDEX ON repository.submission (tenant_id, submitter_id);
CREATE INDEX ON repository.submission (tenant_id, advisor_id) WHERE advisor_id IS NOT NULL;

-- Đã công bố hoặc đã từ chối là xong: không quay lại trạng thái khác.
CREATE FUNCTION repository.submission_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state IN ('published','rejected') AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'submission % is final', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER submission_final BEFORE UPDATE OF state ON repository.submission
  FOR EACH ROW EXECUTE FUNCTION repository.submission_final();

-- Lịch sử duyệt. Chỉ thêm, không sửa, không xoá.
CREATE TABLE repository.submission_event (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  submission_id uuid NOT NULL,
  actor_id      uuid NOT NULL,
  from_state    text NOT NULL,
  to_state      text NOT NULL,
  note          text CHECK (length(note) <= 4000),
  at            timestamptz NOT NULL DEFAULT now(),
  CHECK (to_state NOT IN ('changes_requested','rejected') OR length(trim(note)) > 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, submission_id) REFERENCES repository.submission,
  FOREIGN KEY (tenant_id, actor_id) REFERENCES iam.person
);
CREATE INDEX ON repository.submission_event (tenant_id, submission_id, at);
CREATE TRIGGER submission_event_append_only BEFORE UPDATE OR DELETE ON repository.submission_event
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

-- Biểu ghi của bản nộp chỉ được công khai khi bản nộp đã được thư viện duyệt, kể cả từ màn hình biên mục.
CREATE FUNCTION repository.guard_submission_publish() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM repository.submission s
              WHERE s.tenant_id = NEW.tenant_id AND s.instance_id = NEW.id
                AND s.state NOT IN ('approved','published')) THEN
    RAISE EXCEPTION 'instance % belongs to a submission not yet approved', NEW.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_submission_publish BEFORE UPDATE OF visibility ON catalog.instance
  FOR EACH ROW WHEN (NEW.visibility = 'public' AND OLD.visibility <> 'public')
  EXECUTE FUNCTION repository.guard_submission_publish();

-- Toàn văn (docs/16).
-- Kết quả của bộ xử lý cách ly cho bản đọc: {"removed": {"javascript": 1, ...}, "ocr": {"tried": 12,
-- "recognised": 11, "skipped": 0, "engine": "..."}, "ocrProblem": null}. NULL: tệp vào kho khi chưa có bộ xử lý.
ALTER TABLE repository.file ADD COLUMN processing jsonb;

-- Chữ từng trang của bản đọc mới nhất mỗi tài liệu số, có sẵn trong PDF hoặc do OCR. Nguồn để dựng
-- chỉ mục trang và đoạn trích; OpenSearch chỉ trả về mã. Có phiên bản mới thì chữ của bản cũ bị xoá.
CREATE TABLE repository.page_text (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  file_id   uuid NOT NULL,
  page      integer NOT NULL CHECK (page > 0),
  body      text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  PRIMARY KEY (tenant_id, file_id, page),
  FOREIGN KEY (tenant_id, file_id) REFERENCES repository.file ON DELETE CASCADE
);

-- Quyền đọc tài liệu số: giấy phép, chính sách, mượn số, phiên đọc.

CREATE SCHEMA access;

CREATE TABLE access.licence (                -- căn cứ pháp lý để phục vụ tài liệu
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  name              text NOT NULL,
  basis             text NOT NULL CHECK (basis IN
                    ('open_licence','public_domain','author_grant',
                     'publisher_contract','statutory_exception')),
  document_ref      text,                    -- số hợp đồng / tệp thoả thuận
  allow_download    boolean NOT NULL DEFAULT false,
  allow_print       boolean NOT NULL DEFAULT false,
  allow_ai          boolean NOT NULL DEFAULT false,  -- có được đưa vào chỉ mục AI
  concurrent_limit  integer CHECK (concurrent_limit > 0),  -- NULL = không giới hạn
  valid             daterange NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE access.policy (                 -- mặc định từ chối: không có dòng = không đọc
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  digital_object_id uuid NOT NULL,
  licence_id        uuid NOT NULL,
  level             text NOT NULL CHECK (level IN
                    ('open','authenticated','read_online','controlled_loan','closed')),
  affiliations      text[],                  -- NULL = mọi nhóm đã đăng nhập
  course_ids        uuid[],                  -- NULL = không giới hạn theo học phần
  onsite_only       boolean NOT NULL DEFAULT false,
  embargo_until     date,
  version           integer NOT NULL DEFAULT 1,       -- khoá lạc quan, như instance
  UNIQUE (tenant_id, digital_object_id),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object,
  FOREIGN KEY (tenant_id, licence_id) REFERENCES access.licence
);

CREATE TABLE access.digital_loan (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  licence_id        uuid NOT NULL,
  digital_object_id uuid NOT NULL,
  person_id         uuid NOT NULL,
  starts_at         timestamptz NOT NULL DEFAULT now(),
  due_at            timestamptz NOT NULL,
  ended_at          timestamptz,             -- trả sớm hoặc hết hạn (worker đóng)
  lcp_licence_id    text,                    -- khi cấp bản đọc ngoại tuyến
  CHECK (due_at > starts_at),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, licence_id) REFERENCES access.licence,
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  UNIQUE (tenant_id, lcp_licence_id)
);
CREATE UNIQUE INDEX one_open_digital_loan
  ON access.digital_loan (tenant_id, digital_object_id, person_id) WHERE ended_at IS NULL;
CREATE INDEX open_loans_by_object
  ON access.digital_loan (tenant_id, digital_object_id, due_at) WHERE ended_at IS NULL;

-- Ngày theo giờ Việt Nam, để embargo và giấy phép đổi ngày cùng lúc với ứng dụng dù máy chủ
-- CSDL chạy giờ UTC.
CREATE FUNCTION access.today() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
$$;

-- Mượn số có giới hạn bản đồng thời. Khoá dòng policy để tuần tự hoá các yêu cầu
-- trên cùng một tài liệu; tài liệu khác nhau không chặn nhau.
-- Trả về id lượt mượn, hoặc NULL nếu đã hết bản (bên gọi chuyển sang đặt chỗ).
CREATE FUNCTION access.borrow_digital(p_object uuid, p_person uuid, p_duration interval)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_licence uuid;
  v_limit   integer;
  v_loan    uuid;
BEGIN
  SELECT p.licence_id INTO v_licence
    FROM access.policy p
   WHERE p.digital_object_id = p_object
     AND p.level = 'controlled_loan'
     AND (p.embargo_until IS NULL OR p.embargo_until <= access.today())
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_lendable' USING ERRCODE = 'P0001';
  END IF;

  SELECT l.concurrent_limit INTO v_limit
    FROM access.licence l
   WHERE l.id = v_licence AND l.valid @> access.today();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'licence_expired' USING ERRCODE = 'P0001';
  END IF;

  -- Đóng lượt đã quá hạn nhưng worker chưa kịp dọn.
  UPDATE access.digital_loan SET ended_at = due_at
   WHERE digital_object_id = p_object AND ended_at IS NULL AND due_at <= clock_timestamp();

  -- Gọi lại khi đang mượn: trả về lượt hiện có (idempotent).
  SELECT id INTO v_loan FROM access.digital_loan
   WHERE digital_object_id = p_object AND person_id = p_person AND ended_at IS NULL;
  IF FOUND THEN RETURN v_loan; END IF;

  IF v_limit IS NOT NULL AND
     (SELECT count(*) FROM access.digital_loan
       WHERE digital_object_id = p_object AND ended_at IS NULL) >= v_limit THEN
    RETURN NULL;
  END IF;

  INSERT INTO access.digital_loan (licence_id, digital_object_id, person_id, starts_at, due_at)
  VALUES (v_licence, p_object, p_person, clock_timestamp(), clock_timestamp() + p_duration)
  RETURNING id INTO v_loan;
  RETURN v_loan;
END $$;

-- Một lần mở trình đọc. Vé đọc chỉ lưu băm; mỗi lần gia hạn thay vé mới. Vé chỉ dùng được
-- ở trình duyệt đã mở nó đầu tiên (device_hash). Đây là lịch sử đọc: xoá sau 30 ngày.
CREATE TABLE access.read_session (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  digital_object_id uuid NOT NULL,
  file_id           uuid NOT NULL,           -- ghim đúng tệp, có phiên bản mới cũng không lẫn trang
  person_id         uuid,                    -- NULL = khách đọc tài liệu mở
  onsite            boolean NOT NULL,        -- lúc cấp vé đang ở trong mạng thư viện
  ticket_hash       bytea NOT NULL CHECK (octet_length(ticket_hash) = 32),
  ticket_expires_at timestamptz NOT NULL,
  device_hash       bytea CHECK (octet_length(device_hash) = 32),
  started_at        timestamptz NOT NULL DEFAULT now(),
  closed_at         timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  UNIQUE (tenant_id, ticket_hash)
);
CREATE INDEX ON access.read_session (tenant_id, person_id, digital_object_id) WHERE closed_at IS NULL;
CREATE INDEX ON access.read_session (tenant_id, started_at);

-- Số trang đã phát cho từng người, gộp theo 10 phút, để giới hạn nhịp đọc. Xoá sau một ngày.
CREATE TABLE access.read_usage (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_id         uuid NOT NULL,
  digital_object_id uuid NOT NULL,
  slot              timestamptz NOT NULL,
  pages             double precision NOT NULL,
  PRIMARY KEY (tenant_id, person_id, digital_object_id, slot),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);

-- Thủ thư bấm "Đọc thử" bản nộp đang chờ duyệt ở ứng dụng quản trị (docs/13): được đọc ở cổng bạn đọc trong vài giờ.
-- Người hướng dẫn không cần dòng này.
CREATE TABLE access.review_grant (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_id   uuid NOT NULL,
  instance_id uuid NOT NULL,
  expires_at  timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, person_id, instance_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE
);

-- Tài liệu số nào đọc online được, trong khoảng ngày nào. security_invoker: view chạy bằng
-- quyền người gọi nên vẫn qua RLS; thiếu tuỳ chọn này là thấy dữ liệu của mọi trường.
CREATE VIEW access.online_object WITH (security_invoker = true) AS
  SELECT o.tenant_id, o.instance_id, o.id AS digital_object_id, o.label,
         CASE WHEN p.level = 'controlled_loan' OR p.onsite_only
                OR p.affiliations IS NOT NULL OR p.course_ids IS NOT NULL THEN 'restricted'
              WHEN p.level = 'open' THEN 'open'
              ELSE 'signed_in' END AS access,
         l.valid * daterange(p.embargo_until, NULL) AS ready
    FROM repository.digital_object o
    JOIN access.policy  p ON (p.tenant_id, p.digital_object_id) = (o.tenant_id, o.id)
    JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
   WHERE p.level <> 'closed'
     AND NOT isempty(l.valid * daterange(p.embargo_until, NULL))
     AND EXISTS (SELECT FROM repository.file f
                  WHERE (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id)
                    AND f.role IN ('reading','hls') AND f.scan_status = 'clean');

-- Mượn trả bản in, đặt trước, sổ phí phạt (docs/14).

CREATE SCHEMA circulation;

CREATE TABLE circulation.rule (              -- chính sách mượn là dữ liệu, không phải code
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  library_id    uuid,                        -- NULL = mọi cơ sở
  affiliation   text,                        -- NULL = mọi nhóm
  loan_type     text,                        -- NULL = mọi loại
  priority      integer NOT NULL,            -- số lớn thắng
  max_loans     integer NOT NULL CHECK (max_loans >= 0),
  loan_days     integer NOT NULL CHECK (loan_days >= 0),
  max_renewals  integer NOT NULL CHECK (max_renewals >= 0),
  fine_per_day  numeric(12,0) NOT NULL DEFAULT 0 CHECK (fine_per_day >= 0),
  fine_cap      numeric(12,0) CHECK (fine_cap >= 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library
);

CREATE TABLE circulation.loan (
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  item_id        uuid NOT NULL,
  person_id      uuid,                        -- NULL sau khi ẩn danh hoá lịch sử
  library_id     uuid NOT NULL,
  checked_out_at timestamptz NOT NULL DEFAULT now(),
  due_at         timestamptz NOT NULL,
  returned_at    timestamptz,
  renewals       integer NOT NULL DEFAULT 0,
  rule_snapshot  jsonb NOT NULL,              -- luật áp dụng lúc mượn, tránh đổi hồi tố
  CHECK (person_id IS NOT NULL OR returned_at IS NOT NULL),
  CHECK (returned_at IS NULL OR returned_at >= checked_out_at),
  CHECK (renewals >= 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library
);
CREATE UNIQUE INDEX one_open_loan_per_item       -- một cuốn không thể ở hai nơi
  ON circulation.loan (tenant_id, item_id) WHERE returned_at IS NULL;
CREATE INDEX ON circulation.loan (tenant_id, person_id) WHERE returned_at IS NULL;
CREATE INDEX ON circulation.loan (tenant_id, due_at)    WHERE returned_at IS NULL;

CREATE TABLE circulation.hold (              -- hàng đợi đặt trước, theo ấn bản
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  instance_id    uuid NOT NULL,
  person_id      uuid NOT NULL,
  pickup_library uuid NOT NULL,
  item_id        uuid,                          -- gán khi có sách
  state          text NOT NULL DEFAULT 'waiting' CHECK (state IN
                 ('waiting','ready','fulfilled','expired','cancelled')),
  placed_at      timestamptz NOT NULL DEFAULT now(),
  pickup_until   timestamptz,
  CHECK (state <> 'ready' OR (item_id IS NOT NULL AND pickup_until IS NOT NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, pickup_library) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item
);
CREATE UNIQUE INDEX one_active_hold
  ON circulation.hold (tenant_id, instance_id, person_id) WHERE state IN ('waiting','ready');
CREATE UNIQUE INDEX one_ready_hold_per_item
  ON circulation.hold (tenant_id, item_id) WHERE state = 'ready';
CREATE INDEX hold_queue ON circulation.hold (tenant_id, instance_id, placed_at) WHERE state = 'waiting';

CREATE TABLE circulation.ledger (            -- sổ cái phí phạt: chỉ thêm, không sửa
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  person_id    uuid NOT NULL,
  loan_id      uuid,
  kind         text NOT NULL CHECK (kind IN ('fine','lost_fee','payment','waiver')),
  amount       numeric(12,0) NOT NULL,       -- VND; dương = nợ, âm = giảm nợ
  external_ref text,                         -- mã giao dịch bên tài chính
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind IN ('fine','lost_fee') AND amount > 0) OR
         (kind IN ('payment','waiver') AND amount < 0)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, loan_id) REFERENCES circulation.loan,
  UNIQUE (tenant_id, external_ref),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
CREATE INDEX ON circulation.ledger (tenant_id, person_id);
CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON circulation.ledger
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

-- Các con số mặc định là giả định, sửa theo quy chế của trường.
ALTER TABLE circulation.rule
  ADD COLUMN max_holds        integer       NOT NULL DEFAULT 5 CHECK (max_holds >= 0),
  ADD COLUMN hold_pickup_days integer       NOT NULL DEFAULT 3 CHECK (hold_pickup_days BETWEEN 1 AND 60),
  ADD COLUMN max_debt         numeric(12,0) NOT NULL DEFAULT 0 CHECK (max_debt >= 0),   -- nợ vượt mức này thì chặn mượn
  ADD COLUMN lost_fee         numeric(12,0) NOT NULL DEFAULT 0 CHECK (lost_fee >= 0),   -- gợi ý phí mất sách
  ADD CHECK (loan_days BETWEEN 0 AND 366),
  ADD CHECK (fine_cap IS NULL OR fine_cap >= fine_per_day);

-- Lượt mượn đóng vì trả hay vì mất. Có returned_at thì phải có outcome, và ngược lại.
ALTER TABLE circulation.loan
  ADD COLUMN outcome text CHECK (outcome IN ('returned','lost')),
  ADD CONSTRAINT loan_outcome CHECK ((returned_at IS NULL) = (outcome IS NULL));

ALTER TABLE circulation.ledger ADD COLUMN note text CHECK (length(note) <= 500);  -- lý do miễn giảm
-- Trả hai lần, hay hai quầy cùng nhận trả, không phạt hai lần.
CREATE UNIQUE INDEX one_fine_per_loan ON circulation.ledger (tenant_id, loan_id) WHERE kind = 'fine';
CREATE UNIQUE INDEX one_lost_fee_per_loan ON circulation.ledger (tenant_id, loan_id) WHERE kind = 'lost_fee';
CREATE INDEX ON circulation.hold (tenant_id, person_id) WHERE state IN ('waiting','ready');
CREATE INDEX ON circulation.hold (tenant_id, pickup_until) WHERE state = 'ready';
CREATE INDEX ON circulation.loan (tenant_id, returned_at) WHERE returned_at IS NOT NULL AND person_id IS NOT NULL;

-- Mượn liên cơ sở: một cuốn đi từ cơ sở này sang cơ sở khác, cho một lượt đặt trước hoặc (hold_id NULL) về lại cơ sở chủ.
CREATE TABLE circulation.transfer (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  item_id      uuid NOT NULL,
  from_library uuid NOT NULL,
  to_library   uuid NOT NULL,
  hold_id      uuid,
  state        text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','in_transit','received','cancelled')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  shipped_at   timestamptz,
  received_at  timestamptz,
  CHECK (from_library <> to_library),
  CHECK (state NOT IN ('in_transit','received') OR shipped_at IS NOT NULL),
  CHECK ((state = 'received') = (received_at IS NOT NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item,
  FOREIGN KEY (tenant_id, from_library) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, to_library) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, hold_id) REFERENCES circulation.hold
);
CREATE UNIQUE INDEX one_open_transfer_per_item ON circulation.transfer (tenant_id, item_id) WHERE state IN ('requested','in_transit');
CREATE UNIQUE INDEX one_open_transfer_per_hold ON circulation.transfer (tenant_id, hold_id) WHERE state IN ('requested','in_transit');

-- Cuốn đang được mượn hay đang giữ cho người đặt trước thì không điều chuyển được.
CREATE FUNCTION circulation.transfer_item_free() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM FROM catalog.item WHERE tenant_id = NEW.tenant_id AND id = NEW.item_id FOR UPDATE;
  IF EXISTS (SELECT FROM circulation.loan WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND returned_at IS NULL)
     OR EXISTS (SELECT FROM circulation.hold WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND state = 'ready') THEN
    RAISE EXCEPTION 'item is not free to move' USING ERRCODE = 'UL205';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER transfer_item_free BEFORE INSERT ON circulation.transfer
  FOR EACH ROW EXECUTE FUNCTION circulation.transfer_item_free();

-- Cuốn đang giữ cho người đặt trước thì không ai khác mượn được, và cuốn đang được mượn thì không giữ cho ai được.
-- Cả hai trigger khoá dòng catalog.item trước khi kiểm, nên hai giao dịch đến cùng lúc phải lần lượt.
CREATE FUNCTION circulation.hold_ready_not_on_loan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM FROM catalog.item WHERE tenant_id = NEW.tenant_id AND id = NEW.item_id AND instance_id = NEW.instance_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'hold item belongs to another instance' USING ERRCODE = 'UL203';
  END IF;
  IF EXISTS (SELECT FROM circulation.loan
              WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND returned_at IS NULL) THEN
    RAISE EXCEPTION 'item is on loan' USING ERRCODE = 'UL202';
  END IF;
  IF EXISTS (SELECT FROM circulation.transfer
              WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND state IN ('requested','in_transit')) THEN
    RAISE EXCEPTION 'item is in transit' USING ERRCODE = 'UL204';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hold_ready_not_on_loan BEFORE INSERT OR UPDATE OF state, item_id ON circulation.hold
  FOR EACH ROW WHEN (NEW.state = 'ready') EXECUTE FUNCTION circulation.hold_ready_not_on_loan();

CREATE FUNCTION circulation.loan_not_held_for_other() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM FROM catalog.item WHERE tenant_id = NEW.tenant_id AND id = NEW.item_id FOR UPDATE;
  IF EXISTS (SELECT FROM circulation.hold
              WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND state = 'ready'
                AND person_id IS DISTINCT FROM NEW.person_id) THEN
    RAISE EXCEPTION 'item is held for another reader' USING ERRCODE = 'UL201';
  END IF;
  IF EXISTS (SELECT FROM circulation.transfer
              WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND state IN ('requested','in_transit')) THEN
    RAISE EXCEPTION 'item is in transit' USING ERRCODE = 'UL204';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER loan_not_held_for_other BEFORE INSERT OR UPDATE OF item_id ON circulation.loan
  FOR EACH ROW WHEN (NEW.returned_at IS NULL) EXECUTE FUNCTION circulation.loan_not_held_for_other();

-- Nhắc hạn (docs/dac-ta/circulation-nang-cao.md). remind_days: nhắc trước hạn mấy ngày, 0 là không nhắc.
ALTER TABLE circulation.rule ADD COLUMN remind_days integer NOT NULL DEFAULT 2 CHECK (remind_days BETWEEN 0 AND 30);
-- Hạn trả đã phát sự kiện nhắc. Gia hạn đổi due_at nên được nhắc lại.
ALTER TABLE circulation.loan
  ADD COLUMN due_soon_for timestamptz,
  ADD COLUMN overdue_for  timestamptz;

-- Ngày cơ sở đóng cửa: hạn trả, hạn lấy sách lùi qua các ngày này, và không tính tiền phạt (docs/dac-ta/circulation-nang-cao.md).
CREATE TABLE circulation.calendar (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  library_id uuid NOT NULL,
  day        date NOT NULL,
  note       text CHECK (length(note) <= 200),
  PRIMARY KEY (tenant_id, library_id, day),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library
);

-- Ghi đè chặn tại quầy: thủ thư xin, người khác duyệt, dùng cho đúng một lượt mượn (docs/dac-ta/circulation-nang-cao.md).
CREATE TABLE circulation.override (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  person_id    uuid NOT NULL,
  item_id      uuid NOT NULL,
  blocks       text[] NOT NULL CHECK (cardinality(blocks) > 0 AND blocks <@ ARRAY['has_debt','has_overdue','limit_reached']),
  reason       text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  state        text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected','used')),
  decided_by   uuid,
  decided_at   timestamptz,
  loan_id      uuid,
  CHECK ((state = 'pending') = (decided_by IS NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (state NOT IN ('approved','used') OR decided_by <> requested_by),   -- không tự duyệt
  CHECK ((state = 'used') = (loan_id IS NOT NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item,
  FOREIGN KEY (tenant_id, requested_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, decided_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, loan_id) REFERENCES circulation.loan
);
CREATE UNIQUE INDEX one_open_override ON circulation.override (tenant_id, person_id, item_id) WHERE state IN ('pending','approved');
CREATE INDEX ON circulation.override (tenant_id, requested_at);

-- Kiểm kê kho (docs/dac-ta/inventory.md, mục 5). Kiểm kê chỉ ghi nhận và báo chênh lệch, không đổi bản sách.

CREATE SCHEMA inventory;

CREATE TABLE inventory.session (             -- một đợt kiểm kê của một cơ sở
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  library_id   uuid NOT NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  shelf_prefix text CHECK (length(shelf_prefix) BETWEEN 1 AND 50),   -- NULL: cả cơ sở
  started_by   uuid NOT NULL,
  started_at   timestamptz NOT NULL DEFAULT now(),
  closed_by    uuid,
  closed_at    timestamptz,
  expected     integer CHECK (expected >= 0),                        -- số bản đáng lẽ trên kệ, lúc chốt
  CHECK ((closed_at IS NULL) = (closed_by IS NULL)),
  CHECK ((closed_at IS NULL) = (expected IS NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, started_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, closed_by) REFERENCES iam.person
);
-- Một phạm vi chỉ có một đợt đang mở, để hai người không quét vào hai đợt khác nhau mà tưởng là một.
CREATE UNIQUE INDEX one_open_inventory ON inventory.session (tenant_id, library_id, coalesce(shelf_prefix, ''))
  WHERE closed_at IS NULL;

CREATE TABLE inventory.scan (                -- quét lại cùng mã thì cập nhật, không thêm dòng
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  session_id uuid NOT NULL,
  code       text NOT NULL CHECK (length(code) BETWEEN 1 AND 128),   -- mã vạch hoặc UID thẻ RFID, đúng như đầu đọc gửi
  item_id    uuid,                                                   -- NULL: mã không có trong hệ thống
  shelf      text CHECK (length(shelf) BETWEEN 1 AND 50),
  scanned_by uuid NOT NULL,
  scanned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, session_id, code),
  FOREIGN KEY (tenant_id, session_id) REFERENCES inventory.session ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item ON DELETE SET NULL (item_id),
  FOREIGN KEY (tenant_id, scanned_by) REFERENCES iam.person
);
CREATE INDEX ON inventory.scan (tenant_id, session_id, item_id);
CREATE INDEX ON inventory.scan (tenant_id, session_id, scanned_at DESC);

CREATE TABLE inventory.finding (             -- chênh lệch, chụp lại lúc chốt đợt
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  session_id     uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN
                 ('missing','misplaced','wrong_library','on_loan','reserved','lost_found','unknown')),
  item_id        uuid,
  code           text NOT NULL,              -- mã đã quét, hoặc mã vạch của bản không thấy
  expected_shelf text,
  found_shelf    text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, session_id) REFERENCES inventory.session ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item ON DELETE SET NULL (item_id)
);
CREATE INDEX ON inventory.finding (tenant_id, session_id, kind);

-- Hai view dùng chung cho lúc quét và lúc chốt, để hai nơi không lệch nhau. security_invoker: RLS theo người gọi.

-- Nhận xét từng mã đã quét. Một cuốn chỉ một loại, theo thứ tự trong CASE; NULL là đúng chỗ.
CREATE VIEW inventory.judged_scan WITH (security_invoker = true) AS
  SELECT s.tenant_id, s.session_id, s.code, s.item_id, c.title, i.barcode, s.shelf, i.shelf AS expected_shelf, s.scanned_at,
         CASE
           WHEN i.id IS NULL THEN 'unknown'
           WHEN i.library_id <> x.library_id THEN 'wrong_library'
           WHEN i.condition IN ('lost','withdrawn') THEN 'lost_found'
           WHEN EXISTS (SELECT FROM circulation.loan o
                         WHERE o.tenant_id = i.tenant_id AND o.item_id = i.id AND o.returned_at IS NULL) THEN 'on_loan'
           WHEN EXISTS (SELECT FROM circulation.hold h
                         WHERE h.tenant_id = i.tenant_id AND h.item_id = i.id AND h.state = 'ready') THEN 'reserved'
           WHEN lower(btrim(s.shelf)) <> lower(btrim(i.shelf)) THEN 'misplaced'
           WHEN x.shelf_prefix IS NOT NULL
                AND NOT starts_with(lower(coalesce(i.shelf, '')), lower(x.shelf_prefix)) THEN 'misplaced'
         END AS kind
    FROM inventory.scan s
    JOIN inventory.session x ON (x.tenant_id, x.id) = (s.tenant_id, s.session_id)
    LEFT JOIN catalog.item i ON (i.tenant_id, i.id) = (s.tenant_id, s.item_id)
    LEFT JOIN catalog.instance c ON (c.tenant_id, c.id) = (i.tenant_id, i.instance_id);

-- Bản đáng lẽ đang nằm trên kệ trong phạm vi của đợt: không đang mượn, không đang giữ, không vừa trả sau khi mở đợt.
CREATE VIEW inventory.expected_item WITH (security_invoker = true) AS
  SELECT x.tenant_id, x.id AS session_id, i.id AS item_id, i.barcode, i.shelf
    FROM inventory.session x
    JOIN catalog.item i ON (i.tenant_id, i.library_id) = (x.tenant_id, x.library_id)
   WHERE i.condition = 'normal'
     AND (x.shelf_prefix IS NULL OR starts_with(lower(coalesce(i.shelf, '')), lower(x.shelf_prefix)))
     AND NOT EXISTS (SELECT FROM circulation.loan o WHERE o.tenant_id = i.tenant_id AND o.item_id = i.id
                      AND (o.returned_at IS NULL OR o.returned_at >= x.started_at))
     AND NOT EXISTS (SELECT FROM circulation.hold h
                      WHERE h.tenant_id = i.tenant_id AND h.item_id = i.id AND h.state = 'ready');

-- Mua bổ sung (docs/dac-ta/acquisition.md). Số tiền là đồng, số nguyên.

CREATE SCHEMA acquisition;

CREATE TABLE acquisition.budget (            -- ngân sách của một khoa trong một năm
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  unit_code  text NOT NULL,
  year       integer NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  amount     bigint NOT NULL CHECK (amount BETWEEN 0 AND 1000000000000),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, unit_code, year),
  FOREIGN KEY (tenant_id, unit_code) REFERENCES iam.org_unit (tenant_id, code),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

CREATE TABLE acquisition.purchase_order (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id         uuid NOT NULL DEFAULT uuidv7(),
  vendor     text NOT NULL CHECK (length(vendor) BETWEEN 1 AND 200),
  note       text CHECK (length(note) <= 500),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);

CREATE TABLE acquisition.request (           -- một đầu sách được đề nghị mua, cũng là một dòng của đơn đặt
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  unit_code      text NOT NULL,
  title          text NOT NULL CHECK (length(title) BETWEEN 1 AND 1000),
  authors        text[] NOT NULL DEFAULT '{}',
  publisher      text CHECK (length(publisher) <= 300),
  published_year smallint CHECK (published_year BETWEEN 1000 AND 2200),
  isbn           text CHECK (isbn ~ '^[0-9]{13}$'),
  quantity       integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  unit_price     bigint NOT NULL CHECK (unit_price BETWEEN 0 AND 1000000000),
  requester      text CHECK (length(requester) <= 200),
  reason         text CHECK (length(reason) <= 500),
  status         text NOT NULL DEFAULT 'submitted'
                 CHECK (status IN ('submitted','approved','rejected','ordered','received','cancelled')),
  year           integer,                    -- năm ngân sách, đặt lúc duyệt
  decided_by     uuid,
  decided_at     timestamptz,
  note           text CHECK (length(note) <= 500),
  order_id       uuid,
  instance_id    uuid,                       -- biểu ghi nháp (hoặc có sẵn) tạo lúc nhận lần đầu
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('approved','ordered','received') OR (year IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status NOT IN ('ordered','received') OR order_id IS NOT NULL),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_code) REFERENCES iam.org_unit (tenant_id, code),
  FOREIGN KEY (tenant_id, order_id) REFERENCES acquisition.purchase_order,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE SET NULL (instance_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, decided_by) REFERENCES iam.person
);
CREATE INDEX ON acquisition.request (tenant_id, unit_code, year);
CREATE INDEX ON acquisition.request (tenant_id, status, created_at);

CREATE TABLE acquisition.receipt (           -- một đợt nhận
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  request_id  uuid NOT NULL,
  quantity    integer NOT NULL CHECK (quantity > 0),
  unit_price  bigint NOT NULL CHECK (unit_price BETWEEN 0 AND 1000000000),
  request_key text CHECK (length(request_key) BETWEEN 1 AND 128),  -- chống nhận hai lần khi gửi lại
  received_by uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, request_key),
  FOREIGN KEY (tenant_id, request_id) REFERENCES acquisition.request,
  FOREIGN KEY (tenant_id, received_by) REFERENCES iam.person
);
CREATE INDEX ON acquisition.receipt (tenant_id, request_id);

-- Cơ sở dữ liệu mua: hợp đồng và số liệu COUNTER (docs/dac-ta/eresource.md).

CREATE SCHEMA eresource;

CREATE TABLE eresource.resource (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id         uuid NOT NULL DEFAULT uuidv7(),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  provider   text CHECK (length(provider) <= 200),
  url        text CHECK (url ~ '^https?://' AND length(url) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE eresource.subscription (
  tenant_id          uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                 uuid NOT NULL DEFAULT uuidv7(),
  resource_id        uuid NOT NULL,
  contract_no        text CHECK (length(contract_no) <= 100),
  starts_on          date NOT NULL,
  ends_on            date NOT NULL,
  cost               bigint NOT NULL CHECK (cost BETWEEN 0 AND 1000000000000),
  expiry_notified_at timestamptz,
  CHECK (ends_on >= starts_on),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES eresource.resource ON DELETE CASCADE
);
CREATE INDEX ON eresource.subscription (tenant_id, resource_id, ends_on);

CREATE TABLE eresource.usage (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  resource_id uuid NOT NULL,
  report      text NOT NULL CHECK (report ~ '^[A-Z]{2}(_[A-Z0-9]+)?$'),
  month       date NOT NULL CHECK (extract(day FROM month) = 1),
  metric      text NOT NULL CHECK (metric ~ '^[A-Za-z_]{1,60}$'),
  count       bigint NOT NULL CHECK (count >= 0),
  PRIMARY KEY (tenant_id, resource_id, report, month, metric),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES eresource.resource ON DELETE CASCADE
);

-- Thu phí bằng chuyển khoản (docs/dac-ta/payment.md).

CREATE SCHEMA payment;

-- Tài khoản nhận tiền của trường, mỗi trường một. Quản trị trường khai.
CREATE TABLE payment.account (
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  bank_bin       text NOT NULL CHECK (bank_bin ~ '^[0-9]{6}$'),
  bank_name      text NOT NULL CHECK (length(bank_name) BETWEEN 1 AND 100),
  account_number text NOT NULL CHECK (account_number ~ '^[0-9A-Z]{4,19}$'),
  account_name   text NOT NULL CHECK (length(account_name) BETWEEN 1 AND 100),
  prefix         text NOT NULL CHECK (prefix ~ '^[A-Z]{2,4}$'),   -- đầu của mã nộp phí
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Tên cột trong tệp sao kê của ngân hàng. Không có dòng thì theo mặc định trong mã.
CREATE TABLE payment.statement_format (
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  column_ref     text NOT NULL CHECK (length(column_ref) BETWEEN 1 AND 100),
  column_date    text NOT NULL CHECK (length(column_date) BETWEEN 1 AND 100),
  column_amount  text NOT NULL CHECK (length(column_amount) BETWEEN 1 AND 100),
  column_content text NOT NULL CHECK (length(column_content) BETWEEN 1 AND 100),
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Mã nộp phí cố định của mỗi bạn đọc.
CREATE TABLE payment.reference (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_id  uuid NOT NULL,
  code       text NOT NULL CHECK (code ~ '^[A-Z]{2,4}[2-9A-HJKMNP-Z]{8}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, person_id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);

-- Mỗi khoản tiền vào, từ sao kê hay cổng thanh toán.
CREATE TABLE payment.transaction (
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  bank_bin       text NOT NULL,
  account_number text NOT NULL,
  bank_ref       text NOT NULL CHECK (length(bank_ref) BETWEEN 1 AND 100),
  amount         numeric(12,0) NOT NULL CHECK (amount > 0),
  content        text NOT NULL CHECK (length(content) <= 500),
  occurred_on    date NOT NULL,
  source         text NOT NULL CHECK (source IN ('statement','gateway')),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','posted','ignored')),
  reason         text,                                   -- vì sao còn chờ
  person_id      uuid,
  posted         numeric(12,0),                          -- phần đã ghi vào sổ phí
  ledger_id      uuid,
  note           text CHECK (length(note) <= 500),       -- lý do bỏ qua
  excess_note    text CHECK (length(excess_note) <= 500),-- đã xử lý tiền thừa thế nào
  imported_by    uuid,
  imported_at    timestamptz NOT NULL DEFAULT now(),
  resolved_by    uuid,
  resolved_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bank_bin, account_number, bank_ref),  -- tải lại sao kê không ghi hai lần
  UNIQUE (tenant_id, ledger_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, ledger_id) REFERENCES circulation.ledger,
  FOREIGN KEY (tenant_id, imported_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, resolved_by) REFERENCES iam.person,
  CHECK (CASE WHEN status = 'posted'
              THEN posted IS NOT NULL AND ledger_id IS NOT NULL AND person_id IS NOT NULL AND posted > 0 AND posted <= amount
              ELSE posted IS NULL AND ledger_id IS NULL END),
  CHECK (status <> 'ignored' OR note IS NOT NULL),
  CHECK (excess_note IS NULL OR posted < amount)
);
CREATE INDEX ON payment.transaction (tenant_id, status, imported_at DESC);

-- Đã ghi vào sổ phí thì chỉ còn ghi được cách xử lý tiền thừa.
CREATE FUNCTION payment.keep_posted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR
     (to_jsonb(NEW) - ARRAY['excess_note','resolved_by','resolved_at']) <> (to_jsonb(OLD) - ARRAY['excess_note','resolved_by','resolved_at']) THEN
    RAISE EXCEPTION 'posted payment is immutable' USING ERRCODE = 'UL480';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER transaction_keep_posted BEFORE UPDATE OR DELETE ON payment.transaction
  FOR EACH ROW WHEN (OLD.status = 'posted') EXECUTE FUNCTION payment.keep_posted();

-- Học phần, lớp, học liệu (docs/15).

CREATE SCHEMA course;

CREATE TABLE course.course (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  code        text NOT NULL,
  title       jsonb NOT NULL,
  org_unit    text,
  synced_at   timestamptz,                   -- lần cuối nhận từ Quản lý đào tạo (CSV hoặc API)
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
CREATE TABLE course.section (                -- lớp học phần theo học kỳ
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  course_id    uuid NOT NULL,
  external_id  text NOT NULL,                -- khoá từ hệ thống đào tạo
  lti_context  text,                         -- khoá từ LMS: "{iss}|{deployment}|{context}"
  term         text NOT NULL,
  valid        daterange NOT NULL,
  planned_size integer CHECK (planned_size >= 0),  -- sĩ số dự kiến, dùng khi chưa có danh sách lớp
  synced_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, course_id) REFERENCES course.course,
  UNIQUE (tenant_id, external_id),
  UNIQUE (tenant_id, lti_context)
);
CREATE INDEX ON course.section (tenant_id, course_id);
CREATE TABLE course.enrolment (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  section_id  uuid NOT NULL,
  person_id   uuid NOT NULL,
  role        text NOT NULL CHECK (role IN ('student','teacher','assistant')),
  PRIMARY KEY (tenant_id, section_id, person_id, role),
  FOREIGN KEY (tenant_id, section_id) REFERENCES course.section ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);
CREATE INDEX ON course.enrolment (tenant_id, person_id);

-- Mỗi lần nhận dữ liệu học phần: tệp CSV do thủ thư nhập, hoặc sau này một lần đồng bộ qua API (docs/15).
CREATE TABLE course.feed_import (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  kind        text NOT NULL CHECK (kind IN ('sections','enrolments','readings')),
  source      text NOT NULL DEFAULT 'csv' CHECK (source IN ('csv','api')),
  file_name   text,
  summary     jsonb NOT NULL DEFAULT '{}',   -- số dòng thêm, sửa, bỏ qua
  created_by  uuid,                          -- NULL: việc nền
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person,
  CHECK ((source = 'csv') = (created_by IS NOT NULL AND file_name IS NOT NULL))
);

-- Một dòng của danh mục học liệu. Dòng từ đề cương giữ nguyên văn (citation) kể cả khi kho chưa có tài liệu đó.
CREATE TABLE course.reading_item (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  course_id     uuid NOT NULL,
  section_id    uuid,                         -- NULL = áp dụng cho mọi lớp
  instance_id   uuid,                         -- NULL = kho chưa có (hoặc chưa xác nhận)
  requirement   text NOT NULL CHECK (requirement IN ('textbook','required','recommended')),
  locator       text,                         -- 'Chương 3, tr. 45-78'
  week          smallint CHECK (week BETWEEN 1 AND 60),
  position      integer NOT NULL DEFAULT 0,
  citation      jsonb,                        -- {title, authors[], year, publisher, isbn[]} như trong đề cương
  citation_key  text,                         -- băm của mã học phần, nhan đề không dấu, năm, ISBN: nhập lại không trùng
  suggested_id  uuid,                         -- biểu ghi gần giống, chờ thủ thư xác nhận
  rejected_ids  uuid[] NOT NULL DEFAULT '{}', -- gợi ý thủ thư đã bảo không phải; không gợi ý lại
  matched_by    text CHECK (matched_by IN ('isbn','librarian')),
  import_id     uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, course_id) REFERENCES course.course,
  FOREIGN KEY (tenant_id, section_id) REFERENCES course.section,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, suggested_id) REFERENCES catalog.instance ON DELETE SET NULL (suggested_id),
  FOREIGN KEY (tenant_id, import_id) REFERENCES course.feed_import,
  UNIQUE (tenant_id, course_id, citation_key),
  CHECK (instance_id IS NOT NULL OR citation IS NOT NULL),
  CHECK (instance_id IS NULL OR suggested_id IS NULL),
  CHECK ((instance_id IS NULL) = (matched_by IS NULL)),
  CHECK (citation IS NULL OR coalesce(jsonb_typeof(citation -> 'title') = 'string', false))
);
CREATE INDEX ON course.reading_item (tenant_id, course_id, section_id);
CREATE INDEX ON course.reading_item (tenant_id, instance_id);
-- Một biểu ghi chỉ một lần trong danh mục của một học phần (hay của một lớp).
CREATE UNIQUE INDEX one_instance_per_list ON course.reading_item
  (tenant_id, course_id, coalesce(section_id, '00000000-0000-0000-0000-000000000000'), instance_id)
  WHERE instance_id IS NOT NULL;

-- Đồng bộ với Quản lý đào tạo và tình trạng không nợ (docs/dac-ta/sis.md).

CREATE SCHEMA sis;

-- Mỗi lần nhận dữ liệu: tệp tải lên, tệp trong thư mục SFTP, hoặc sau này là API.
CREATE TABLE sis.run (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  kind         text NOT NULL CHECK (kind IN ('people','sections','enrolments')),
  source       text NOT NULL CHECK (source IN ('upload','folder','api')),
  name         text NOT NULL,                -- tên tệp
  version      text NOT NULL,                -- băm của nội dung: bản đã xử lý thì không làm lại
  status       text NOT NULL CHECK (status IN ('done','blocked','failed')),  -- blocked: cầu dao chặn, chưa ghi gì
  summary      jsonb NOT NULL DEFAULT '{}',
  problems     text[] NOT NULL DEFAULT '{}', -- vài lỗi đầu tiên
  created_by   uuid,                         -- NULL: việc nền
  created_at   timestamptz NOT NULL DEFAULT now(),
  approved_by  uuid,                         -- cho chạy dù cầu dao chặn; chạy xong là một dòng mới
  approved_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, approved_by) REFERENCES iam.person,
  CHECK ((source = 'upload') = (created_by IS NOT NULL)),
  CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  CHECK (approved_by IS NULL OR status = 'blocked')
);
CREATE INDEX ON sis.run (tenant_id, kind, name, id);

-- Lần cuối đã báo ra ngoài một người còn nợ hay không, để chỉ phát clearance.changed khi chuyển.
CREATE TABLE sis.clearance_state (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_id   uuid NOT NULL,
  clear       boolean,                       -- NULL: chưa báo lần nào
  checked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, person_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);
CREATE INDEX ON sis.clearance_state (tenant_id, checked_at) WHERE NOT clear;

-- Thông báo cho bạn đọc (docs/dac-ta/notification.md).

CREATE SCHEMA notification;

-- Mẫu thư trường đã sửa. Không có dòng thì dùng mẫu gốc trong mã.
CREATE TABLE notification.template (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  key        text NOT NULL,
  lang       text NOT NULL CHECK (lang IN ('vi','en')),
  subject    text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200 AND subject !~ '[\r\n]'),
  body       text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key, lang),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Lựa chọn của bạn đọc. Không có dòng thì theo mặc định trong mã.
CREATE TABLE notification.preference (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_id  uuid NOT NULL,
  email      boolean NOT NULL DEFAULT true,
  lang       text NOT NULL DEFAULT 'vi' CHECK (lang IN ('vi','en')),
  quiet_from time,                            -- cả hai trống: lúc nào cũng gửi
  quiet_to   time,
  PRIMARY KEY (tenant_id, person_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  CHECK ((quiet_from IS NULL) = (quiet_to IS NULL) AND quiet_from <> quiet_to)
);

-- Giờ này có nằm trong khoảng yên lặng không; khoảng được phép qua nửa đêm.
CREATE FUNCTION notification.quiet_at(at time, quiet_from time, quiet_to time) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN quiet_from IS NULL THEN false
              WHEN quiet_from < quiet_to THEN at >= quiet_from AND at < quiet_to
              ELSE at >= quiet_from OR at < quiet_to END
$$;

-- Hàng chờ và kết quả gửi. Không chép địa chỉ email vào đây: đọc từ hồ sơ lúc gửi.
CREATE TABLE notification.message (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id              uuid NOT NULL DEFAULT uuidv7(),
  person_id       uuid NOT NULL,
  template        text NOT NULL,
  data            jsonb NOT NULL DEFAULT '{}',        -- không có nhan đề
  ref             text,                               -- đối tượng, 'loans/<mã>': để huỷ khi không còn đúng
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','sending','sent','failed','skipped')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(), -- sending: quá giờ này là worker đã chết, gửi lại
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  CHECK ((status IN ('sent','failed','skipped')) = (finished_at IS NOT NULL))
);
CREATE INDEX message_waiting ON notification.message (tenant_id, person_id, template) WHERE status IN ('queued','sending');
CREATE INDEX message_ref     ON notification.message (tenant_id, ref) WHERE status = 'queued';
CREATE INDEX message_created ON notification.message (tenant_id, created_at);

-- Phòng, chỗ ngồi.

CREATE SCHEMA space;

CREATE TABLE space.room (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  library_id  uuid NOT NULL,
  name        text NOT NULL,
  capacity    integer NOT NULL CHECK (capacity > 0),
  features    text[] NOT NULL DEFAULT '{}',
  open_from   time NOT NULL DEFAULT '07:00',   -- giờ mở, theo múi giờ của cơ sở
  open_to     time NOT NULL DEFAULT '21:00',
  max_minutes integer NOT NULL DEFAULT 120 CHECK (max_minutes BETWEEN 15 AND 720),
  active      boolean NOT NULL DEFAULT true,
  CHECK (open_from < open_to),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, library_id, name),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library
);
CREATE TABLE space.booking (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  room_id     uuid NOT NULL,
  person_id   uuid NOT NULL,
  slot        tstzrange NOT NULL CHECK (NOT isempty(slot)
                AND NOT lower_inf(slot) AND NOT upper_inf(slot)),
  state       text NOT NULL DEFAULT 'booked' CHECK (state IN
              ('booked','checked_in','no_show','cancelled')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT no_double_booking
    EXCLUDE USING gist (tenant_id WITH =, room_id WITH =, slot WITH &&)
    WHERE (state IN ('booked','checked_in')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, room_id) REFERENCES space.room,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person
);
CREATE INDEX ON space.booking (tenant_id, person_id);

-- Dữ liệu riêng tư của bạn đọc: ghi chú, trang đang đọc. Bảng ở đây tự tạo policy cho phép, nên chỉ chủ nhân thấy.

CREATE SCHEMA engagement;

CREATE TABLE engagement.annotation (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  person_id         uuid NOT NULL,
  digital_object_id uuid NOT NULL,
  target            jsonb NOT NULL,          -- W3C Web Annotation selector
  body              text CHECK (length(body) <= 4000),
  shared_section_id uuid,                    -- NULL = riêng tư
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, shared_section_id) REFERENCES course.section ON DELETE SET NULL (shared_section_id)
);
CREATE INDEX ON engagement.annotation (tenant_id, person_id, digital_object_id);

-- Hàng rào cuối: kể cả khi code quên điều kiện WHERE, CSDL không trả ghi chú người khác.
CREATE POLICY owner_only ON engagement.annotation
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);
CREATE POLICY shared_read ON engagement.annotation FOR SELECT
  USING (shared_section_id = ANY (
    string_to_array(nullif(current_setting('app.section_ids', true), ''), ',')::uuid[]));

-- Trang đang đọc dở, để mở tiếp ở thiết bị khác.
CREATE TABLE engagement.reading_position (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_id         uuid NOT NULL,
  digital_object_id uuid NOT NULL,
  page              integer NOT NULL CHECK (page > 0),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, person_id, digital_object_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object ON DELETE CASCADE
);
CREATE POLICY owner_only ON engagement.reading_position
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);

-- Tủ sách: tài liệu bạn đọc lưu lại. Không chia sẻ.
CREATE TABLE engagement.shelf (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  person_id   uuid NOT NULL,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, id, person_id),
  UNIQUE (tenant_id, person_id, name),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);
CREATE POLICY owner_only ON engagement.shelf
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);

CREATE TABLE engagement.shelf_item (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  shelf_id    uuid NOT NULL,
  person_id   uuid NOT NULL,                 -- lặp lại chủ tủ để RLS không phải tra bảng khác
  instance_id uuid NOT NULL,
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, shelf_id, instance_id),
  FOREIGN KEY (tenant_id, shelf_id, person_id) REFERENCES engagement.shelf (tenant_id, id, person_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE
);
CREATE POLICY owner_only ON engagement.shelf_item
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);

-- Hàng đợi cập nhật chỉ mục tìm kiếm và chỉ mục trang (docs/16, docs/17). Trigger đặt trên bảng của catalog, repository, access.

CREATE SCHEMA discovery;

-- Biểu ghi cần cập nhật lại trong OpenSearch. Trigger ghi cùng giao dịch với thay đổi, nên
-- mã mới hay lệnh SQL chạy tay đều không quên được. token đổi mỗi lần ghi: worker chỉ xoá
-- dòng nếu token còn nguyên, thay đổi đến giữa chừng sẽ được làm lại.
CREATE TABLE discovery.index_queue (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  instance_id uuid NOT NULL,
  token       uuid NOT NULL DEFAULT uuidv7(),
  PRIMARY KEY (tenant_id, instance_id)
);
CREATE INDEX index_queue_order ON discovery.index_queue (tenant_id, token);

CREATE FUNCTION discovery.enqueue(p_tenant uuid, p_instances uuid[]) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO discovery.index_queue (tenant_id, instance_id)
  SELECT p_tenant, id FROM (SELECT DISTINCT unnest(p_instances) AS id) x WHERE id IS NOT NULL
   ORDER BY id                               -- cùng thứ tự để hai giao dịch không khoá chéo
  ON CONFLICT (tenant_id, instance_id) DO UPDATE SET token = EXCLUDED.token
$$;

-- Tham số thứ nhất: thay đổi ở bảng này kéo theo những biểu ghi nào. Cũng ghi updated_at của biểu ghi,
-- để bên thu thập OAI-PMH thấy cả khi chỉ đổi tác giả, chủ đề, tệp hay quyền đọc.
CREATE FUNCTION discovery.touch() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb; t uuid; k uuid; ids uuid[];
BEGIN
  FOR r IN SELECT x FROM unnest(ARRAY[to_jsonb(OLD), to_jsonb(NEW)]) x WHERE x IS NOT NULL LOOP
    t := (r->>'tenant_id')::uuid;
    k := (r->>TG_ARGV[1])::uuid;
    ids := CASE TG_ARGV[0]
      WHEN 'instance' THEN ARRAY[k]
      WHEN 'object' THEN ARRAY(
        SELECT instance_id FROM repository.digital_object WHERE tenant_id = t AND id = k)
      WHEN 'licence' THEN ARRAY(
        SELECT o.instance_id FROM access.policy p
          JOIN repository.digital_object o ON (o.tenant_id, o.id) = (p.tenant_id, p.digital_object_id)
         WHERE p.tenant_id = t AND p.licence_id = k)
      WHEN 'authority' THEN ARRAY(
        SELECT instance_id FROM catalog.contribution WHERE tenant_id = t AND authority_id = k
        UNION SELECT instance_id FROM catalog.instance_subject WHERE tenant_id = t AND authority_id = k)
    END;
    -- Biểu ghi trước, hàng đợi sau: cùng thứ tự khoá với người đang sửa biểu ghi.
    IF TG_TABLE_NAME <> 'instance' THEN
      UPDATE catalog.instance i SET updated_at = now()
        FROM (SELECT id FROM catalog.instance WHERE tenant_id = t AND id = ANY (ids) AND updated_at < now()
               ORDER BY id FOR NO KEY UPDATE) x
       WHERE i.tenant_id = t AND i.id = x.id;
    END IF;
    PERFORM discovery.enqueue(t, ids);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON catalog.instance
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON catalog.contribution
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'instance_id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON catalog.instance_subject
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'instance_id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON catalog.identifier
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'instance_id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON catalog.instance_collection
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'instance_id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON repository.digital_object
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'instance_id');
-- Chỉ các cột đổi nội dung bạn đọc nhận được: kiểm toàn vẹn định kỳ không được làm cả kho thành "vừa sửa".
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OF digital_object_id, version, role, media_type, byte_size, scan_status OR DELETE ON repository.file
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('object', 'digital_object_id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON access.policy
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('object', 'digital_object_id');
CREATE TRIGGER touch_index AFTER UPDATE ON access.licence
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('licence', 'id');
CREATE TRIGGER touch_index AFTER UPDATE ON catalog.authority
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('authority', 'id');

-- Bản đọc cần cập nhật trong chỉ mục trang. Trigger ghi cùng giao dịch, giống discovery.index_queue.
CREATE TABLE discovery.page_queue (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  file_id   uuid NOT NULL,
  token     uuid NOT NULL DEFAULT uuidv7(),
  PRIMARY KEY (tenant_id, file_id)
);
CREATE INDEX page_queue_order ON discovery.page_queue (tenant_id, token);

-- Theo câu lệnh, không theo dòng: một tệp 500 trang chỉ ghi một dòng hàng đợi.
CREATE FUNCTION discovery.touch_pages() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO discovery.page_queue (tenant_id, file_id)
  SELECT DISTINCT tenant_id, file_id FROM changed ORDER BY 1, 2
  ON CONFLICT (tenant_id, file_id) DO UPDATE SET token = EXCLUDED.token;
  RETURN NULL;
END $$;
CREATE TRIGGER touch_pages_added AFTER INSERT ON repository.page_text
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION discovery.touch_pages();
CREATE TRIGGER touch_pages_removed AFTER DELETE ON repository.page_text
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION discovery.touch_pages();

-- Nhật ký tìm kiếm ẩn danh (docs/dac-ta/events.md, mục 3). Cố ý không có người tìm, địa chỉ IP hay giờ chính xác, để không
-- ghép được với nhật ký truy cập. Mã dòng cũng vì vậy mà ngẫu nhiên: uuidv7 chứa thời điểm tới mili giây.
CREATE TABLE discovery.search_log (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  searched_at  timestamptz NOT NULL DEFAULT date_trunc('hour', now(), 'UTC')
               CHECK (searched_at = date_trunc('hour', searched_at, 'UTC')),
  query        text NOT NULL CHECK (query <> ''),
  results      integer NOT NULL CHECK (results >= 0), -- số tài liệu khớp đúng; chỉ có kết quả gần giống thì là 0
  patron_group text,                                  -- iam.affiliation.kind; NULL: chưa đăng nhập
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX search_log_time ON discovery.search_log (tenant_id, searched_at);

-- Phần còn lại sau 90 ngày. query = '': mọi câu hiếm trong tuần cộng lại.
CREATE TABLE discovery.search_weekly (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  week      date NOT NULL,                            -- thứ hai, theo giờ Việt Nam
  query     text NOT NULL,
  searches  bigint NOT NULL CHECK (searches > 0),
  misses    bigint NOT NULL CHECK (misses BETWEEN 0 AND searches),
  PRIMARY KEY (tenant_id, week, query)
);

-- Thống kê và báo cáo kiểm định (docs/dac-ta/analytics.md). Chỉ số đếm, không bảng nào có mã người.

CREATE SCHEMA analytics;

-- Lượt đọc online theo ngày (giờ Việt Nam), gom từ access.read_session trước khi phiên đọc bị xoá. Không đặt khoá
-- ngoại: số liệu sống lâu hơn tệp. requests đã bỏ mở lặp trong 30 giây, unique_requests tính mỗi người, mỗi giờ một lượt.
CREATE TABLE analytics.reading_daily (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  day               date NOT NULL,
  digital_object_id uuid NOT NULL,
  instance_id       uuid NOT NULL,
  requests          integer NOT NULL CHECK (requests > 0),
  unique_requests   integer NOT NULL CHECK (unique_requests > 0),
  PRIMARY KEY (tenant_id, day, digital_object_id)
);

-- Lượt dùng ẩn danh do module khác ghi qua Analytics.record(), ví dụ 'assistant.question'.
CREATE TABLE analytics.usage_daily (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  day       date NOT NULL,
  name      text NOT NULL CHECK (name ~ '^[a-z_]{1,40}\.[a-z_]{1,40}$'),
  count     bigint NOT NULL CHECK (count > 0),
  PRIMARY KEY (tenant_id, day, name)
);

-- Ngưỡng của báo cáo kiểm định. Không có dòng thì dùng mặc định trong mã; mặc định là giả định chờ đối chiếu văn bản.
CREATE TABLE analytics.setting (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  textbook_per_1000 integer NOT NULL CHECK (textbook_per_1000 BETWEEN 1 AND 1000),
  required_per_1000 integer NOT NULL CHECK (required_per_1000 BETWEEN 1 AND 1000),
  coverage_percent  integer NOT NULL CHECK (coverage_percent BETWEEN 1 AND 100),
  unused_months     integer NOT NULL CHECK (unused_months BETWEEN 1 AND 60),
  updated_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Trợ lý AI: tài liệu được phép dùng, đoạn văn kèm vector, hạn mức chi phí (docs/dac-ta/assistant.md).

CREATE SCHEMA assistant;

-- Bản đọc nào giấy phép cho đưa chữ vào AI ngay lúc này: bản đọc sạch mới nhất, chưa tính biểu ghi đã công bố hay chưa.
-- Gợi ý cho biên mục viên đọc view này, vì biên mục thường làm trước khi công bố.
-- security_invoker: view chạy bằng quyền người gọi nên vẫn qua RLS.
CREATE VIEW assistant.licensed_object WITH (security_invoker = true) AS
  SELECT o.tenant_id, o.id AS digital_object_id, o.instance_id, f.id AS file_id
    FROM repository.digital_object o
    JOIN access.policy  p ON (p.tenant_id, p.digital_object_id) = (o.tenant_id, o.id)
    JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
    CROSS JOIN LATERAL (
      SELECT f.id FROM repository.file f
       WHERE (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id) AND f.role = 'reading' AND f.scan_status = 'clean'
       ORDER BY f.version DESC LIMIT 1) f
   WHERE l.allow_ai AND l.valid @> access.today() AND (p.embargo_until IS NULL OR p.embargo_until <= access.today())
     -- controlled_loan giới hạn số người đọc cùng lúc, mà hỏi trợ lý thì không chiếm chỗ nào.
     AND p.level IN ('open','authenticated','read_online') AND NOT p.onsite_only
     AND NOT EXISTS (SELECT FROM repository.submission s       -- bản nộp đang duyệt
                      WHERE (s.tenant_id, s.instance_id) = (o.tenant_id, o.instance_id) AND s.state <> 'published');

-- Bản đọc nào được đưa vào chỉ mục hỏi đáp ngay lúc này. Chỗ duy nhất định nghĩa điều này: cả lúc lập chỉ mục lẫn mỗi lần hỏi
-- đều đọc view này. Đây là điều kiện của tài liệu; người hỏi có được đọc không thì vẫn do decide.ts quyết.
CREATE VIEW assistant.eligible_object WITH (security_invoker = true) AS
  SELECT o.tenant_id, o.digital_object_id, o.instance_id, o.file_id
    FROM assistant.licensed_object o
    JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
   WHERE i.visibility = 'public'
     AND EXISTS (SELECT FROM course.reading_item r
                   JOIN course.section s ON (s.tenant_id, s.course_id) = (r.tenant_id, r.course_id) AND (r.section_id IS NULL OR r.section_id = s.id)
                  WHERE (r.tenant_id, r.instance_id) = (o.tenant_id, o.instance_id) AND s.valid @> access.today());

-- Mỗi tài liệu số đã hoặc đang đưa vào chỉ mục. Worker giữ việc bằng claim tới next_at: chết giữa chừng thì lượt khác làm tiếp.
CREATE TABLE assistant.document (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  digital_object_id uuid NOT NULL,
  file_id           uuid NOT NULL,
  model             text NOT NULL,             -- mô hình vector và cách cắt đoạn; đổi thì làm lại từ đầu
  claim             uuid,
  next_at           timestamptz NOT NULL DEFAULT now(),
  attempts          integer NOT NULL DEFAULT 0,
  problem           text,                      -- lý do lần hỏng gần nhất
  embedded_at       timestamptz,               -- mọi đoạn đã có vector trong assistant.chunk
  indexed_at        timestamptz,               -- đã ghi vào OpenSearch
  PRIMARY KEY (tenant_id, digital_object_id),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, file_id) REFERENCES repository.file ON DELETE CASCADE,
  CHECK (indexed_at IS NULL OR embedded_at IS NOT NULL)
);

-- Một đoạn trong một trang. Không giữ chữ: đọc lại từ repository.page_text, nên trang bị thay thì đoạn mất theo.
CREATE TABLE assistant.chunk (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  digital_object_id uuid NOT NULL,
  file_id           uuid NOT NULL,
  page              integer NOT NULL,
  start_at          integer NOT NULL CHECK (start_at >= 0),  -- vị trí theo đơn vị UTF-16 của JavaScript, không dùng với substr
  length            integer NOT NULL CHECK (length > 0),
  embedding         real[] NOT NULL CHECK (cardinality(embedding) > 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, file_id, page, start_at),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES assistant.document ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, file_id, page) REFERENCES repository.page_text ON DELETE CASCADE
);
CREATE INDEX ON assistant.chunk (tenant_id, digital_object_id);

-- Hạn mức theo ngày, đồng. Không có dòng thì theo mặc định trong mã.
CREATE TABLE assistant.budget (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_daily numeric(12,0) NOT NULL CHECK (person_daily >= 0),
  school_daily numeric(12,0) NOT NULL CHECK (school_daily >= 0),
  index_daily  numeric(12,0) NOT NULL CHECK (index_daily >= 0),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Đã tiêu trong ngày (giờ Việt Nam), gồm cả phần đang giữ trước cho lời gọi chưa xong. Một lời gọi có thể dưới một đồng.
CREATE TABLE assistant.spend_day (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  day       date NOT NULL,
  purpose   text NOT NULL CHECK (purpose IN ('question','index')),
  cost      numeric(16,4) NOT NULL CHECK (cost >= 0),
  PRIMARY KEY (tenant_id, day, purpose)
);
-- Theo người, chỉ để giữ hạn mức. Xoá sau 30 ngày.
CREATE TABLE assistant.spend_person (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  day       date NOT NULL,
  person_id uuid NOT NULL,
  cost      numeric(16,4) NOT NULL CHECK (cost >= 0),
  PRIMARY KEY (tenant_id, day, person_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);

-- Học phần giảng viên đã tắt hỏi đáp AI. Không có dòng là đang bật. Chỉ lọc lúc hỏi, chỉ mục giữ nguyên.
CREATE TABLE assistant.course_off (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  course_id  uuid NOT NULL,
  off_by     uuid NOT NULL,
  off_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, course_id),
  FOREIGN KEY (tenant_id, course_id) REFERENCES course.course ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, off_by) REFERENCES iam.person
);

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
REVOKE EXECUTE ON FUNCTION tenancy.resolve(text), tenancy.set_login_config(jsonb, jsonb), tenancy.active_tenants(), tenancy.closing_tenant(text),
  tenancy.mark_exported(), platform.ensure_audit_partitions(), platform.drop_expired_audit_partitions() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION tenancy.resolve(text), tenancy.set_login_config(jsonb, jsonb) TO unilib_app;
-- API không liệt kê được các trường: chỉ tra được trường của tên miền đang gọi.
GRANT  EXECUTE ON FUNCTION tenancy.active_tenants(), tenancy.closing_tenant(text),
  tenancy.mark_exported(), platform.ensure_audit_partitions(), platform.drop_expired_audit_partitions() TO unilib_worker;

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

COMMIT;
