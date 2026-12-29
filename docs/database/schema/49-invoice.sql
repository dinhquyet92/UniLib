-- Năm tài chính, quỹ nhiều cấp, hoá đơn, tệp đơn đặt, đề nghị mua của bạn đọc
-- (docs/dac-ta/serials-bo-sung.md). Bảng request, purchase_order, receipt, budget của 45 không sửa.

CREATE TABLE acquisition.fiscal_year (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  year       integer NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  starts_on  date NOT NULL,
  ends_on    date NOT NULL,
  status     text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','open','closed')),
  PRIMARY KEY (tenant_id, year),
  CHECK (ends_on >= starts_on),
  CONSTRAINT fiscal_year_no_overlap EXCLUDE USING gist (tenant_id WITH =, daterange(starts_on, ends_on, '[]') WITH &&)
);

CREATE TABLE acquisition.fund (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  fiscal_year  integer NOT NULL,
  code         text NOT NULL CHECK (code ~ '^[A-Za-z0-9._-]{1,30}$'),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  parent_id    uuid,
  unit_code    text,                           -- quỹ của một khoa (tuỳ chọn)
  allocated    bigint NOT NULL DEFAULT 0 CHECK (allocated BETWEEN 0 AND 1000000000000),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen','closed')),
  external_code text CHECK (length(external_code) <= 50),   -- mã mục lục ngân sách của trường, để trống
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, fiscal_year, code),
  UNIQUE (tenant_id, id, fiscal_year),
  CHECK (parent_id IS DISTINCT FROM id),
  FOREIGN KEY (tenant_id, fiscal_year) REFERENCES acquisition.fiscal_year,
  FOREIGN KEY (tenant_id, parent_id, fiscal_year) REFERENCES acquisition.fund (tenant_id, id, fiscal_year),
  FOREIGN KEY (tenant_id, unit_code) REFERENCES iam.org_unit
);
CREATE INDEX ON acquisition.fund (tenant_id, parent_id);

-- Không chu trình, tối đa 3 cấp.
CREATE FUNCTION acquisition.check_fund_tree() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE depth integer;
BEGIN
  IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;
  WITH RECURSIVE up AS (
    SELECT id, parent_id, 1 AS d FROM acquisition.fund WHERE (tenant_id, id) = (NEW.tenant_id, NEW.parent_id)
    UNION ALL
    SELECT f.id, f.parent_id, up.d + 1 FROM acquisition.fund f JOIN up ON (f.tenant_id, f.id) = (NEW.tenant_id, up.parent_id)
     WHERE up.id <> NEW.id AND up.d < 10)
  SELECT max(d) INTO depth FROM up;
  IF EXISTS (WITH RECURSIVE up AS (
               SELECT id, parent_id FROM acquisition.fund WHERE (tenant_id, id) = (NEW.tenant_id, NEW.parent_id)
               UNION ALL
               SELECT f.id, f.parent_id FROM acquisition.fund f JOIN up ON (f.tenant_id, f.id) = (NEW.tenant_id, up.parent_id))
             SELECT FROM up WHERE id = NEW.id) THEN
    RAISE EXCEPTION 'Quỹ không được là cha của chính nó' USING ERRCODE = '23514';
  END IF;
  IF depth >= 3 THEN
    RAISE EXCEPTION 'Quỹ tối đa 3 cấp' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fund_tree BEFORE INSERT OR UPDATE OF parent_id ON acquisition.fund
  FOR EACH ROW EXECUTE FUNCTION acquisition.check_fund_tree();

CREATE TABLE acquisition.request_fund (      -- một đề nghị một quỹ
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  request_id  uuid NOT NULL,
  fund_id     uuid NOT NULL,
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, request_id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES acquisition.request ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, fund_id) REFERENCES acquisition.fund,
  FOREIGN KEY (tenant_id, assigned_by) REFERENCES iam.person
);
CREATE INDEX ON acquisition.request_fund (tenant_id, fund_id);

CREATE TABLE acquisition.order_vendor (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  order_id   uuid NOT NULL,
  vendor_id  uuid NOT NULL,
  PRIMARY KEY (tenant_id, order_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES acquisition.purchase_order ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES acquisition.vendor
);

CREATE TABLE acquisition.order_dispatch (    -- mỗi lần xuất tệp đơn đặt
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  order_id      uuid NOT NULL,
  format        text NOT NULL CHECK (format IN ('csv','html')),
  exported_by   uuid NOT NULL,
  exported_at   timestamptz NOT NULL DEFAULT now(),
  content_hash  text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES acquisition.purchase_order ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, exported_by) REFERENCES iam.person
);
CREATE INDEX ON acquisition.order_dispatch (tenant_id, order_id);

CREATE TABLE acquisition.invoice (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  vendor_id     uuid NOT NULL,
  invoice_no    text NOT NULL CHECK (length(invoice_no) BETWEEN 1 AND 100),
  invoice_date  date NOT NULL,
  due_date      date,
  fiscal_year   integer NOT NULL,
  extra_amount  bigint NOT NULL DEFAULT 0 CHECK (extra_amount BETWEEN 0 AND 1000000000000),  -- vận chuyển, thuế
  total         bigint NOT NULL CHECK (total BETWEEN 0 AND 1000000000000),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','approved','paid','cancelled')),
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  approved_by   uuid,
  approved_at   timestamptz,
  paid_by       uuid,
  paid_on       date,
  payment_ref   text CHECK (length(payment_ref) <= 100),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, vendor_id, invoice_no),
  CHECK (due_date IS NULL OR due_date >= invoice_date),
  CHECK (status NOT IN ('approved','paid') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK (status <> 'paid' OR (paid_on IS NOT NULL AND paid_by IS NOT NULL)),
  CHECK (approved_by IS NULL OR approved_by <> created_by),
  CHECK (paid_by IS NULL OR paid_by <> created_by),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES acquisition.vendor,
  FOREIGN KEY (tenant_id, fiscal_year) REFERENCES acquisition.fiscal_year,
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, approved_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, paid_by) REFERENCES iam.person
);
CREATE INDEX ON acquisition.invoice (tenant_id, status, invoice_date);

CREATE TABLE acquisition.invoice_line (
  tenant_id                  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                         uuid NOT NULL DEFAULT uuidv7(),
  invoice_id                 uuid NOT NULL,
  line_no                    integer NOT NULL CHECK (line_no > 0),
  request_id                 uuid,
  subscription_id            uuid,             -- đăng ký tạp chí (serial.subscription)
  eresource_subscription_id  uuid,
  description                text NOT NULL CHECK (length(description) BETWEEN 1 AND 500),
  quantity                   integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 100000),
  unit_price                 bigint NOT NULL CHECK (unit_price BETWEEN 0 AND 1000000000000),
  amount                     bigint NOT NULL CHECK (amount BETWEEN 0 AND 1000000000000),
  fund_id                    uuid NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, invoice_id, line_no),
  CHECK (amount = quantity::bigint * unit_price),
  CHECK (num_nonnulls(request_id, subscription_id, eresource_subscription_id) <= 1),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES acquisition.invoice ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, request_id) REFERENCES acquisition.request,
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES serial.subscription,
  FOREIGN KEY (tenant_id, eresource_subscription_id) REFERENCES eresource.subscription,
  FOREIGN KEY (tenant_id, fund_id) REFERENCES acquisition.fund
);
CREATE INDEX ON acquisition.invoice_line (tenant_id, request_id) WHERE request_id IS NOT NULL;
CREATE INDEX ON acquisition.invoice_line (tenant_id, fund_id);

CREATE TABLE acquisition.person_suggestion (  -- đề nghị mua của bạn đọc và giảng viên
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  person_id    uuid NOT NULL,
  request_key  text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 128),
  kind         text NOT NULL CHECK (kind IN ('book','journal','database','other')),
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  author       text CHECK (length(author) <= 300),
  publisher    text CHECK (length(publisher) <= 300),
  published_year smallint CHECK (published_year BETWEEN 1000 AND 2200),
  identifier   text CHECK (length(identifier) <= 20),           -- ISBN hoặc ISSN đã chuẩn hoá
  url          text CHECK (length(url) <= 500),
  reason       text CHECK (length(reason) <= 500),              -- lời của bạn đọc, dữ liệu cá nhân
  unit_code    text,
  need_copies  boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','reviewing','accepted','declined','duplicate','withdrawn')),
  decided_by   uuid,
  decided_at   timestamptz,
  decline_reason text CHECK (length(decline_reason) BETWEEN 1 AND 500),
  request_id   uuid,                           -- đề nghị mua được tạo khi chấp nhận
  instance_id  uuid,                           -- biểu ghi đã có khi trùng
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, person_id, request_key),
  CHECK ((status IN ('accepted','declined','duplicate')) = (decided_at IS NOT NULL)),
  CHECK (status <> 'declined' OR decline_reason IS NOT NULL),
  CHECK (status <> 'accepted' OR request_id IS NOT NULL),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, decided_by) REFERENCES iam.person ON DELETE SET NULL (decided_by),
  FOREIGN KEY (tenant_id, unit_code) REFERENCES iam.org_unit,
  FOREIGN KEY (tenant_id, request_id) REFERENCES acquisition.request ON DELETE SET NULL (request_id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE SET NULL (instance_id)
);
CREATE INDEX ON acquisition.person_suggestion (tenant_id, person_id, created_at);
CREATE INDEX ON acquisition.person_suggestion (tenant_id, status, created_at);
CREATE INDEX ON acquisition.person_suggestion (tenant_id, identifier) WHERE identifier IS NOT NULL;

-- Lý do và nhan đề bạn đọc viết là dữ liệu cá nhân: chỉ chính người đó và người giữ vai trò acquisitions còn hiệu lực đọc, ghi.
CREATE POLICY owner_only ON acquisition.person_suggestion
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);
CREATE POLICY acquisitions_staff ON acquisition.person_suggestion
  USING (EXISTS (SELECT FROM iam.role_grant g
                  WHERE g.tenant_id = person_suggestion.tenant_id AND g.role = 'acquisitions'
                    AND g.person_id = nullif(current_setting('app.person_id', true), '')::uuid
                    AND (g.expires_at IS NULL OR g.expires_at > now())));
