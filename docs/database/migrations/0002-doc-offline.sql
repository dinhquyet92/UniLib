-- Đọc offline (docs/dac-ta/doc-offline.md): sổ thiết bị của bạn đọc, yêu cầu thêm máy và đặt lại, cờ cho phép offline theo tài liệu.

-- Đọc offline (docs/dac-ta/doc-offline.md): trình duyệt đã đăng ký để lưu đệm mã hoá trang đã đọc. Tối đa 3 máy còn hiệu lực
-- mỗi bạn đọc, kiểm trong mã; máy chính duyệt máy mới. Khoá riêng của máy không rời trình duyệt; ở đây chỉ có khoá công khai.
CREATE TABLE access.reader_device (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  person_id    uuid NOT NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  public_key   jsonb NOT NULL,                       -- JWK ECDSA P-256
  is_primary   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  seq          integer NOT NULL DEFAULT 1,           -- bộ đếm mở khoá: hai bản chép cùng seq thì bản đến sau bị phát hiện
  revoked_at   timestamptz,
  revoked_by   text CHECK (revoked_by IN ('self', 'primary', 'reset', 'librarian', 'idle', 'fork')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE UNIQUE INDEX reader_device_one_primary ON access.reader_device (tenant_id, person_id) WHERE is_primary AND revoked_at IS NULL;
CREATE INDEX reader_device_person ON access.reader_device (tenant_id, person_id, created_at);

-- Yêu cầu thêm máy (add, chờ máy chính duyệt bằng mã 6 số) hoặc đặt lại khi mất máy chính (reset, chờ 24 giờ).
CREATE TABLE access.device_request (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  person_id    uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('add', 'reset')),
  device_name  text NOT NULL CHECK (length(device_name) BETWEEN 1 AND 60),
  public_key   jsonb NOT NULL,
  code_hash    bytea CHECK (octet_length(code_hash) = 32),
  attempts     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  effective_at timestamptz,                          -- reset: hết thời gian chờ thì mọi máy cũ bị thu hồi
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'cancelled', 'expired', 'locked', 'done')),
  device_id    uuid,                                 -- máy được tạo khi duyệt hoặc khi reset có hiệu lực
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  CHECK ((kind = 'add') = (code_hash IS NOT NULL)),
  CHECK ((kind = 'reset') = (effective_at IS NOT NULL))
);
CREATE INDEX device_request_person ON access.device_request (tenant_id, person_id, status);

-- Nhà xuất bản không cho lưu offline thì để false; mặc định không cho.
ALTER TABLE access.policy ADD COLUMN offline_allowed boolean NOT NULL DEFAULT false;
