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
