-- Quản lý tài nguyên điện tử (ERM): hợp đồng CSDL, KBART, truy cập ngoài qua proxy (docs/dac-ta/ill-nhan-authority.md, mục 3.4).
-- Kỳ đăng ký và giá vẫn ở eresource.subscription (47-eresource.sql), không nhân đôi ở đây.

-- Hợp đồng (licence) với nhà cung cấp.
CREATE TABLE eresource.licence (
  tenant_id          uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                 uuid NOT NULL DEFAULT uuidv7(),
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  licensor           text CHECK (length(licensor) <= 200),
  starts_on          date,
  ends_on            date,
  note               text CHECK (length(note) <= 2000),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','expired')),
  expiry_notified_at timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_on IS NULL OR ends_on IS NULL OR ends_on >= starts_on),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);

-- Điều khoản: tên thuộc danh sách cố định trong mã, nên CSDL chỉ chặn dạng sai.
CREATE TABLE eresource.licence_term (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  licence_id uuid NOT NULL,
  term       text NOT NULL CHECK (term ~ '^[a-z][a-z_]{0,39}$'),
  value      text NOT NULL CHECK (value IN ('permitted','restricted','prohibited','unknown')),
  note       text CHECK (length(note) <= 1000),
  PRIMARY KEY (tenant_id, licence_id, term),
  FOREIGN KEY (tenant_id, licence_id) REFERENCES eresource.licence ON DELETE CASCADE
);

-- Thoả thuận: gắn một cơ sở dữ liệu với một licence, kèm hạn báo huỷ.
CREATE TABLE eresource.agreement (
  tenant_id          uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                 uuid NOT NULL DEFAULT uuidv7(),
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  resource_id        uuid NOT NULL,
  licence_id         uuid,
  owner_id           uuid,
  auto_renew         boolean NOT NULL DEFAULT false,
  notice_days        integer NOT NULL DEFAULT 60 CHECK (notice_days BETWEEN 0 AND 365),
  cancel_by          date,
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','closed')),
  note               text CHECK (length(note) <= 2000),
  notice_notified_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES eresource.resource ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, licence_id) REFERENCES eresource.licence,
  FOREIGN KEY (tenant_id, owner_id) REFERENCES iam.person ON DELETE SET NULL (owner_id)
);
CREATE INDEX ON eresource.agreement (tenant_id, resource_id);
CREATE INDEX ON eresource.agreement (tenant_id, licence_id);

-- Danh mục nhan đề của cơ sở dữ liệu (KBART). Nhập lại thì thay toàn bộ dòng của cơ sở dữ liệu đó.
CREATE TABLE eresource.title (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  resource_id       uuid NOT NULL,
  row_key           text NOT NULL CHECK (length(row_key) BETWEEN 1 AND 300),
  publication_title text NOT NULL CHECK (length(publication_title) BETWEEN 1 AND 1000),
  print_id          text CHECK (length(print_id) <= 50),
  online_id         text CHECK (length(online_id) <= 50),
  title_url         text CHECK (title_url ~ '^https?://' AND length(title_url) <= 2000),
  coverage_from     text CHECK (length(coverage_from) <= 100),
  coverage_to       text CHECK (length(coverage_to) <= 100),
  embargo           text CHECK (length(embargo) <= 100),
  depth             text CHECK (length(depth) <= 100),
  extra             jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, resource_id, row_key),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES eresource.resource ON DELETE CASCADE
);
CREATE INDEX ON eresource.title (tenant_id, online_id) WHERE online_id IS NOT NULL;
CREATE INDEX ON eresource.title (tenant_id, print_id) WHERE print_id IS NOT NULL;

-- Mỗi lần nhập KBART. `errors` giữ tối đa 200 dòng lỗi đầu tiên.
CREATE TABLE eresource.kbart_import (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  resource_id uuid NOT NULL,
  filename    text CHECK (length(filename) <= 200),
  rows_ok     integer NOT NULL CHECK (rows_ok >= 0),
  rows_bad    integer NOT NULL CHECK (rows_bad >= 0),
  errors      jsonb NOT NULL DEFAULT '[]',
  imported_by uuid,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES eresource.resource ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, imported_by) REFERENCES iam.person ON DELETE SET NULL (imported_by)
);
CREATE INDEX ON eresource.kbart_import (tenant_id, resource_id, imported_at);

-- Proxy của trường (mỗi trường một dòng). Tiền tố do quản trị trường nhập: https, không có ? hay #, không user:pass@.
CREATE TABLE eresource.proxy_config (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  kind         text NOT NULL DEFAULT 'ezproxy' CHECK (kind IN ('ezproxy')),
  login_prefix text NOT NULL CHECK (login_prefix ~ '^https://[^/?#@\\[:space:][:cntrl:]]+(/[^?#\\[:space:][:cntrl:]]*)?$' AND length(login_prefix) <= 300),
  enabled      boolean NOT NULL DEFAULT false,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person ON DELETE SET NULL (updated_by)
);

-- Cách mở từng cơ sở dữ liệu; không có dòng thì coi là 'open'.
CREATE TABLE eresource.resource_access (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  resource_id uuid NOT NULL,
  mode        text NOT NULL DEFAULT 'open' CHECK (mode IN ('open','proxy','campus')),
  PRIMARY KEY (tenant_id, resource_id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES eresource.resource ON DELETE CASCADE
);

-- Tên miền được phép làm đích chuyển hướng (chữ thường, punycode).
CREATE TABLE eresource.resource_domain (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  resource_id uuid NOT NULL,
  host        text NOT NULL CHECK (host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' AND length(host) <= 253),
  PRIMARY KEY (tenant_id, resource_id, host),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES eresource.resource ON DELETE CASCADE
);

-- Lượt mở theo ngày, ẩn danh: không có cột người dùng.
CREATE TABLE eresource.open_count (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  resource_id uuid NOT NULL,
  day         date NOT NULL,
  count       bigint NOT NULL CHECK (count > 0),
  PRIMARY KEY (tenant_id, resource_id, day),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES eresource.resource ON DELETE CASCADE
);
