-- Yêu cầu bản sao (docs/dac-ta/repo-chuan-yeu-cau-ban-sao.md): bạn đọc xin một bản sao của tệp họ chưa được đọc, thủ thư kho số duyệt.

CREATE TABLE access.copy_request (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  instance_id       uuid NOT NULL,
  digital_object_id uuid NOT NULL,
  person_id         uuid NOT NULL,
  reason            text CHECK (length(reason) BETWEEN 1 AND 1000),          -- lời của bạn đọc; xoá 12 tháng sau quyết định
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','revoked','expired')),
  decided_by        uuid,
  decided_at        timestamptz,
  decline_reason    text CHECK (length(decline_reason) BETWEEN 1 AND 1000),
  valid_until       timestamptz,                                             -- hạn tải
  downloads_left    integer CHECK (downloads_left >= 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  reason_purged_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, id, person_id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, decided_by) REFERENCES iam.person ON DELETE SET NULL (decided_by),
  CONSTRAINT copy_request_decided CHECK ((status = 'pending') = (decided_at IS NULL)),
  CONSTRAINT copy_request_approved CHECK (status <> 'approved' OR (valid_until IS NOT NULL AND downloads_left IS NOT NULL)),
  CONSTRAINT copy_request_declined CHECK (status <> 'declined' OR decline_reason IS NOT NULL OR reason_purged_at IS NOT NULL),
  CONSTRAINT copy_request_reason CHECK ((reason IS NULL) = (reason_purged_at IS NOT NULL))
);
CREATE UNIQUE INDEX copy_request_one_pending ON access.copy_request (tenant_id, person_id, digital_object_id) WHERE status = 'pending';
CREATE INDEX copy_request_person ON access.copy_request (tenant_id, person_id, created_at);
CREATE INDEX copy_request_inbox ON access.copy_request (tenant_id, status, id);

-- Lý do xin là dữ liệu cá nhân. Hàng rào cuối, kể cả khi mã quên điều kiện WHERE: chỉ chủ yêu cầu và thủ thư kho số còn hiệu lực
-- thấy; chỉ chủ yêu cầu tạo được. Đổi vé lấy tệp không có người đăng nhập, nên mã đặt app.person_id theo vé rồi mới đọc.
CREATE POLICY owner_only ON access.copy_request
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);
CREATE POLICY manager_read ON access.copy_request FOR SELECT
  USING (EXISTS (SELECT FROM iam.role_grant g
                  WHERE g.tenant_id = copy_request.tenant_id AND g.role = 'repository_manager'
                    AND g.person_id = nullif(current_setting('app.person_id', true), '')::uuid
                    AND (g.expires_at IS NULL OR g.expires_at > now())));
CREATE POLICY manager_decide ON access.copy_request FOR UPDATE
  USING (EXISTS (SELECT FROM iam.role_grant g
                  WHERE g.tenant_id = copy_request.tenant_id AND g.role = 'repository_manager'
                    AND g.person_id = nullif(current_setting('app.person_id', true), '')::uuid
                    AND (g.expires_at IS NULL OR g.expires_at > now())));
-- Việc nền (đóng yêu cầu hết hạn, xoá lý do cũ) chạy bằng tài khoản worker, vẫn trong một trường.
CREATE POLICY worker_upkeep ON access.copy_request
  USING (pg_has_role('unilib_worker', 'MEMBER'));

-- Vé tải: 120 giây, dùng một lần, chỉ lưu băm. Gắn với người xin và với trình duyệt đã bấm Tải (device_hash).
CREATE TABLE access.copy_download (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  request_id   uuid NOT NULL,
  person_id    uuid NOT NULL,
  device_hash  bytea NOT NULL CHECK (octet_length(device_hash) = 32),
  ticket_hash  bytea NOT NULL CHECK (octet_length(ticket_hash) = 32),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, ticket_hash),
  -- Vé chỉ gắn được với đúng người đã xin.
  FOREIGN KEY (tenant_id, request_id, person_id) REFERENCES access.copy_request (tenant_id, id, person_id) ON DELETE CASCADE
);
CREATE INDEX copy_download_request ON access.copy_download (tenant_id, request_id);
