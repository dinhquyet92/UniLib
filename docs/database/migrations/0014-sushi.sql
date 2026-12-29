-- Khoá SUSHI (docs/dac-ta/bao-quan-thong-ke.md, mục 3.4). Chỉ thêm bảng mới, bản cũ chạy như không có gì.

-- Khoá của từng bên thu thập báo cáo qua SUSHI (mục 3.4). Chỉ giữ băm; khoá là 32 byte ngẫu nhiên nên SHA-256 một lần là đủ.
CREATE TABLE analytics.sushi_client (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  customer_id  text NOT NULL CHECK (customer_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  requestor_id text NOT NULL CHECK (requestor_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  api_key_hash bytea NOT NULL CHECK (octet_length(api_key_hash) = 32),
  key_last4    text NOT NULL CHECK (length(key_last4) = 4),
  enabled      boolean NOT NULL DEFAULT true,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, customer_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
