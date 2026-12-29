-- Nhà cung cấp và tạp chí định kỳ (docs/dac-ta/serials-bo-sung.md). Chỉ thêm bảng, hàm mới; bản cũ chạy như không có gì.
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

CREATE SCHEMA serial;

CREATE TABLE serial.subscription (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id              uuid NOT NULL DEFAULT uuidv7(),
  instance_id     uuid NOT NULL,
  vendor_id       uuid,
  library_id      uuid NOT NULL,                       -- nơi nhận số
  medium          text NOT NULL DEFAULT 'print' CHECK (medium IN ('print','electronic','both')),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','cancelled','expired')),
  starts_on       date NOT NULL,
  ends_on         date,
  call_number     text CHECK (length(call_number) <= 100),
  loan_type       text NOT NULL DEFAULT 'reference' CHECK (loan_type IN ('standard','short','reference')),
  loan_after_days integer CHECK (loan_after_days BETWEEN 1 AND 3650),   -- null: không đổi sang mượn được
  create_item     boolean NOT NULL DEFAULT true,
  barcode_prefix  text CHECK (barcode_prefix ~ '^[A-Za-z0-9._-]{1,20}$'),
  grace_days      integer NOT NULL DEFAULT 7 CHECK (grace_days BETWEEN 0 AND 365),
  claim_after_days integer NOT NULL DEFAULT 21 CHECK (claim_after_days BETWEEN 1 AND 365),
  max_claims      integer NOT NULL DEFAULT 3 CHECK (max_claims BETWEEN 1 AND 20),
  url             text CHECK (length(url) <= 500),
  price           bigint CHECK (price BETWEEN 0 AND 1000000000000),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES acquisition.vendor,
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
CREATE INDEX ON serial.subscription (tenant_id, instance_id);
CREATE INDEX ON serial.subscription (tenant_id, status);

CREATE TABLE serial.pattern (                -- chu kỳ phát hành, một dòng mỗi đăng ký
  tenant_id        uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  subscription_id  uuid NOT NULL,
  freq_unit        text NOT NULL CHECK (freq_unit IN ('day','week','month','quarter','year')),
  issues_per_unit  integer NOT NULL DEFAULT 1 CHECK (issues_per_unit BETWEEN 1 AND 366),
  units_per_issue  integer NOT NULL DEFAULT 1 CHECK (units_per_issue BETWEEN 1 AND 60),
  enum1_caption    text CHECK (length(enum1_caption) <= 20),
  enum2_caption    text CHECK (length(enum2_caption) <= 20),
  enum2_per_enum1  integer CHECK (enum2_per_enum1 BETWEEN 1 AND 366),
  chron_caption    text CHECK (length(chron_caption) <= 20),
  skip_months      integer[] NOT NULL DEFAULT '{}' CHECK (skip_months <@ ARRAY[1,2,3,4,5,6,7,8,9,10,11,12]),
  first_expected   date NOT NULL,
  first_enum1      integer NOT NULL DEFAULT 1 CHECK (first_enum1 BETWEEN 0 AND 100000),
  first_enum2      integer NOT NULL DEFAULT 1 CHECK (first_enum2 BETWEEN 0 AND 100000),
  lead_days        integer NOT NULL DEFAULT 0 CHECK (lead_days BETWEEN 0 AND 365),
  PRIMARY KEY (tenant_id, subscription_id),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES serial.subscription ON DELETE CASCADE
);

CREATE TABLE serial.binding (                -- đợt đóng tập
  tenant_id        uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id               uuid NOT NULL DEFAULT uuidv7(),
  subscription_id  uuid NOT NULL,
  volume_label     text NOT NULL CHECK (length(volume_label) BETWEEN 1 AND 100),
  status           text NOT NULL DEFAULT 'collecting' CHECK (status IN ('collecting','out','bound')),
  vendor_id        uuid,
  sent_on          date,
  returned_on      date,
  cost             bigint CHECK (cost BETWEEN 0 AND 1000000000000),
  item_id          uuid,                       -- bản in của tập đã đóng
  PRIMARY KEY (tenant_id, id),
  CHECK (status <> 'bound' OR returned_on IS NOT NULL),
  CHECK (status = 'collecting' OR sent_on IS NOT NULL),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES serial.subscription,
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES acquisition.vendor,
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item ON DELETE SET NULL (item_id)
);
CREATE INDEX ON serial.binding (tenant_id, subscription_id);

CREATE TABLE serial.issue (                  -- một số báo
  tenant_id        uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id               uuid NOT NULL DEFAULT uuidv7(),
  subscription_id  uuid NOT NULL,
  seq              integer NOT NULL CHECK (seq >= 0),
  enum1            integer NOT NULL DEFAULT 0 CHECK (enum1 >= 0),
  enum2            integer NOT NULL DEFAULT 0 CHECK (enum2 >= 0),
  chron_year       integer CHECK (chron_year BETWEEN 1000 AND 2200),
  chron_month      integer CHECK (chron_month BETWEEN 1 AND 12),
  label            text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  kind             text NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular','supplement','combined','index')),
  expected_on      date NOT NULL,
  received_on      date,
  status           text NOT NULL DEFAULT 'expected'
                   CHECK (status IN ('expected','arrived','late','claimed','missing','unavailable','bound')),
  missing_reason   text CHECK (missing_reason IN ('never_received','sold_out','damaged','lost')),
  item_id          uuid,
  binding_id       uuid,
  claim_count      integer NOT NULL DEFAULT 0 CHECK (claim_count >= 0),
  receive_key      text CHECK (length(receive_key) BETWEEN 1 AND 128),
  note             text CHECK (length(note) <= 500),
  PRIMARY KEY (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, subscription_id, enum1, enum2, kind),
  UNIQUE (tenant_id, receive_key),
  CHECK (status NOT IN ('arrived','bound') OR received_on IS NOT NULL),
  CHECK (item_id IS NULL OR status IN ('arrived','bound')),
  CHECK (status <> 'missing' OR missing_reason IS NOT NULL),
  CHECK (binding_id IS NULL OR status = 'bound'),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES serial.subscription ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item ON DELETE SET NULL (item_id),
  FOREIGN KEY (tenant_id, binding_id) REFERENCES serial.binding ON DELETE SET NULL (binding_id)
);
CREATE INDEX ON serial.issue (tenant_id, subscription_id, expected_on);
CREATE INDEX serial_issue_due ON serial.issue (tenant_id, expected_on) WHERE status = 'expected';
CREATE INDEX ON serial.issue (tenant_id, status) WHERE status IN ('late','claimed');

CREATE TABLE serial.claim (                  -- một lần đòi số
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  issue_id    uuid NOT NULL,
  vendor_id   uuid,
  sent_by     uuid NOT NULL,
  sent_at     timestamptz NOT NULL DEFAULT now(),
  channel     text NOT NULL DEFAULT 'file' CHECK (channel IN ('file','email_manual','phone')),
  reply_note  text CHECK (length(reply_note) <= 500),
  replied_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, issue_id) REFERENCES serial.issue ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES acquisition.vendor,
  FOREIGN KEY (tenant_id, sent_by) REFERENCES iam.person
);
CREATE INDEX ON serial.claim (tenant_id, issue_id);
