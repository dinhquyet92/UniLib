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
  expires_at   timestamptz,                  -- quá hạn thì từ chối như đã tắt; NULL: không hết hạn
  contact      text CHECK (length(contact) <= 200),   -- người phụ trách ở bên kia (docs/dac-ta/api-cong-khai.md, mục 3.6)
  replaces_id  uuid,                         -- client mới thay client cũ: chạy song song tới khi cũ hết hạn
  version      integer NOT NULL DEFAULT 1,   -- ETag của dòng này
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, client_id),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, replaces_id) REFERENCES iam.machine_client,
  CHECK (replaces_id IS DISTINCT FROM id)
);
