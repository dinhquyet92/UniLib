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
