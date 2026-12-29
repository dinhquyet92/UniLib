-- SIP2 và trạm tự mượn (docs/dac-ta/api-cong-khai.md, mục 3.7). Bảng nằm trong schema circulation đã tạo ở 40.

-- Chặn thẻ từ trạm (SIP2 lệnh 01) hoặc do thủ thư; chỉ thủ thư gỡ được, ở quầy, kèm lý do.
CREATE TABLE circulation.card_block (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  person_id     uuid NOT NULL,
  library_id    uuid,                                  -- cơ sở đặt trạm báo chặn; NULL: không rõ
  client_id     uuid,                                  -- máy báo chặn (iam.machine_client.id); NULL: thủ thư chặn
  card_retained boolean NOT NULL DEFAULT false,        -- trạm báo đã giữ thẻ lại
  reason        text NOT NULL CHECK (length(reason) BETWEEN 1 AND 255),
  created_at    timestamptz NOT NULL DEFAULT now(),
  released_at   timestamptz,
  released_by   uuid,
  release_reason text CHECK (length(release_reason) BETWEEN 1 AND 255),
  CHECK ((released_at IS NULL) = (released_by IS NULL)),
  CHECK ((released_at IS NULL) = (release_reason IS NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, client_id) REFERENCES iam.machine_client ON DELETE SET NULL (client_id),
  FOREIGN KEY (tenant_id, released_by) REFERENCES iam.person
);
-- Mỗi người chỉ có một dòng chưa gỡ: báo chặn lần hai là lặp lại, không thêm dòng.
CREATE UNIQUE INDEX one_open_card_block ON circulation.card_block (tenant_id, person_id) WHERE released_at IS NULL;

-- Thao tác gần nhất của mỗi cuốn ở mỗi trạm, để cầu nối SIP2 khởi động lại vẫn gửi lại đúng khoá idempotency.
CREATE TABLE circulation.kiosk_operation (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  client_id   uuid NOT NULL,
  barcode     text NOT NULL CHECK (length(barcode) BETWEEN 1 AND 128),
  fingerprint text NOT NULL CHECK (length(fingerprint) BETWEEN 1 AND 128),   -- SHA-256 của (trạm + nội dung tin SIP2 bỏ số thứ tự và checksum)
  key         text NOT NULL CHECK (length(key) BETWEEN 1 AND 128),
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, client_id, barcode),
  FOREIGN KEY (tenant_id, client_id) REFERENCES iam.machine_client ON DELETE CASCADE
);

-- Lệnh SIP2 mỗi trạm được bật. Mặc định trống: chỉ các lệnh đọc, mượn, trả, gia hạn.
CREATE TABLE circulation.kiosk_station (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  client_id    uuid NOT NULL,
  sip_commands text[] NOT NULL DEFAULT '{}'
    CHECK (sip_commands <@ ARRAY['01', '37'] AND array_position(sip_commands, NULL) IS NULL),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, client_id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES iam.machine_client ON DELETE CASCADE
);
