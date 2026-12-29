-- Lượt dùng theo quy tắc xử lý của COUNTER (docs/dac-ta/bao-quan-thong-ke.md, mục 3.3). Cùng schema analytics với tệp 80.
-- Không bảng nào có mã người, IP hay user-agent. Quyền hẹp đặt bằng policy như 65-engagement.sql: bảng tự tạo policy cho phép
-- thì 99-bao-ve.sql không mở cho cả trường nữa.

-- Khoá băm của từng ngày (giờ Việt Nam), sinh ngẫu nhiên, dùng chung giữa các API instance. Worker xoá sau khi hết ngày: từ đó
-- không ai tính lại được subject_hash, kể cả người có cả CSDL.
CREATE TABLE analytics.usage_key (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  day       date NOT NULL,
  key       bytea NOT NULL CHECK (octet_length(key) = 32),
  PRIMARY KEY (tenant_id, day)
);
CREATE POLICY read_key ON analytics.usage_key FOR SELECT USING (true);
CREATE POLICY add_key ON analytics.usage_key FOR INSERT WITH CHECK (true);
CREATE POLICY worker_purge ON analytics.usage_key FOR DELETE USING (pg_has_role('unilib_worker', 'MEMBER'));

-- Từng lượt xem trang biểu ghi (investigation), mở đọc hoặc tải (request). API chỉ ghi thêm, không đọc lại được; worker gom rồi
-- xoá sau 35 ngày. Không ai sửa được. Không đặt khoá ngoại: lượt dùng không được làm hỏng việc xoá biểu ghi.
CREATE TABLE analytics.usage_event (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  at                timestamptz NOT NULL,
  instance_id       uuid NOT NULL,
  digital_object_id uuid,
  kind              text NOT NULL CHECK (kind IN ('investigation', 'request')),
  subject_hash      bytea NOT NULL CHECK (octet_length(subject_hash) = 16),
  bot               boolean NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX usage_event_at ON analytics.usage_event (tenant_id, at);
CREATE POLICY add_event ON analytics.usage_event FOR INSERT WITH CHECK (true);
CREATE POLICY worker_read ON analytics.usage_event FOR SELECT USING (pg_has_role('unilib_worker', 'MEMBER'));
CREATE POLICY worker_purge ON analytics.usage_event FOR DELETE USING (pg_has_role('unilib_worker', 'MEMBER'));

-- Đã bỏ robot và bấm đúp, theo ngày Việt Nam và biểu ghi. Số liệu sống lâu hơn biểu ghi. Chỉ worker ghi.
CREATE TABLE analytics.item_usage_daily (
  tenant_id             uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  day                   date NOT NULL,
  instance_id           uuid NOT NULL,
  total_investigations  integer NOT NULL,
  unique_investigations integer NOT NULL,
  total_requests        integer NOT NULL,
  unique_requests       integer NOT NULL,
  PRIMARY KEY (tenant_id, day, instance_id),
  -- Mỗi request cũng là một investigation.
  CONSTRAINT item_usage_daily_order CHECK (
    unique_investigations BETWEEN 1 AND total_investigations AND unique_requests BETWEEN 0 AND total_requests
    AND total_requests <= total_investigations AND unique_requests <= unique_investigations
    AND (total_requests > 0) = (unique_requests > 0))
);
CREATE POLICY read_all ON analytics.item_usage_daily FOR SELECT USING (true);
CREATE POLICY worker_write ON analytics.item_usage_daily USING (pg_has_role('unilib_worker', 'MEMBER'));

-- Lượt không vào báo cáo: robot (worker đếm) và lượt bị bỏ vì bộ đệm của API đầy (API cộng dồn).
CREATE TABLE analytics.usage_excluded_daily (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  day       date NOT NULL,
  robots    integer NOT NULL DEFAULT 0 CHECK (robots >= 0),
  dropped   integer NOT NULL DEFAULT 0 CHECK (dropped >= 0),
  PRIMARY KEY (tenant_id, day)
);

-- Ngày bắt đầu đếm theo cách mới, và lần gom gần nhất. Trước counter_since chỉ có analytics.reading_daily.
CREATE TABLE analytics.setting_counter (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  counter_since date NOT NULL,
  rolled_at     timestamptz NOT NULL,
  PRIMARY KEY (tenant_id)
);
CREATE POLICY read_all ON analytics.setting_counter FOR SELECT USING (true);
CREATE POLICY worker_write ON analytics.setting_counter USING (pg_has_role('unilib_worker', 'MEMBER'));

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
