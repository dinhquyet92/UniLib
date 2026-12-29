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

-- Nhà cung cấp (docs/dac-ta/serials-bo-sung.md mục 3.1). Đặt ở tầng 45 vì serial.subscription (46) trỏ tới.
-- Hai cột chuỗi cũ purchase_order.vendor và eresource.resource.provider giữ nguyên.
CREATE TABLE acquisition.vendor (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  code          text NOT NULL CHECK (code ~ '^[A-Za-z0-9._-]{1,30}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kind          text NOT NULL DEFAULT 'publisher' CHECK (kind IN ('publisher','agent','aggregator','other')),
  email         text CHECK (length(email) <= 200),
  phone         text CHECK (length(phone) <= 50),
  address       text CHECK (length(address) <= 500),
  tax_code      text CHECK (length(tax_code) <= 30),
  claim_email   text CHECK (length(claim_email) <= 200),          -- nơi thủ thư gửi thư đòi số
  order_format  text NOT NULL DEFAULT 'csv' CHECK (order_format IN ('csv','pdf','edifact')),
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
