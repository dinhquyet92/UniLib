-- Giới hạn tốc độ của API (docs/dac-ta/api-cong-khai.md, mục 3.4). Bộ đếm nằm ở Valkey; đây chỉ là cấu hình của trường.
-- Trần của cả trường là tenancy.tenant.requests_per_s, do người vận hành đặt; quản trị trường chỉ đặt được thấp hơn.

CREATE TABLE platform.rate_limit_setting (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() PRIMARY KEY REFERENCES tenancy.tenant,
  mode       text NOT NULL DEFAULT 'observe' CHECK (mode IN ('off', 'observe', 'enforce')),   -- observe: chỉ đếm, không chặn
  version    integer NOT NULL DEFAULT 1,                 -- cũng là ETag của toàn bộ cấu hình, kể cả các dòng quy tắc
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

CREATE TABLE platform.rate_limit_rule (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id         uuid NOT NULL DEFAULT uuidv7(),
  -- ip, person: hạn mức mặc định cho từng IP, từng người (mỗi trường một dòng).
  -- campus: dải IP của trường, mỗi địa chỉ trong dải có hạn mức riêng. lms: dải IP của LMS, tính riêng, không trừ vào trường.
  -- client: một máy khai ở iam.machine_client.
  kind       text NOT NULL CHECK (kind IN ('ip', 'campus', 'lms', 'client', 'person')),
  network    cidr,
  client_id  text CHECK (client_id ~ '^[!-~]{1,200}$'),
  per_second integer NOT NULL CHECK (per_second > 0),
  burst      integer NOT NULL CHECK (burst >= per_second),
  note       text CHECK (length(note) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((kind IN ('campus', 'lms')) = (network IS NOT NULL)),
  CHECK ((kind = 'client') = (client_id IS NOT NULL))
);
CREATE UNIQUE INDEX rate_limit_rule_one_default ON platform.rate_limit_rule (tenant_id, kind) WHERE kind IN ('ip', 'person');
CREATE UNIQUE INDEX rate_limit_rule_one_client ON platform.rate_limit_rule (tenant_id, client_id) WHERE kind = 'client';
CREATE UNIQUE INDEX rate_limit_rule_one_network ON platform.rate_limit_rule (tenant_id, kind, network) WHERE network IS NOT NULL;
