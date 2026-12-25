-- Thống kê và báo cáo kiểm định (docs/dac-ta/analytics.md). Chỉ số đếm, không bảng nào có mã người.

CREATE SCHEMA analytics;

-- Lượt đọc online theo ngày (giờ Việt Nam), gom từ access.read_session trước khi phiên đọc bị xoá. Không đặt khoá
-- ngoại: số liệu sống lâu hơn tệp. requests đã bỏ mở lặp trong 30 giây, unique_requests tính mỗi người, mỗi giờ một lượt.
CREATE TABLE analytics.reading_daily (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  day               date NOT NULL,
  digital_object_id uuid NOT NULL,
  instance_id       uuid NOT NULL,
  requests          integer NOT NULL CHECK (requests > 0),
  unique_requests   integer NOT NULL CHECK (unique_requests > 0),
  PRIMARY KEY (tenant_id, day, digital_object_id)
);

-- Lượt dùng ẩn danh do module khác ghi qua Analytics.record(), ví dụ 'assistant.question'.
CREATE TABLE analytics.usage_daily (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  day       date NOT NULL,
  name      text NOT NULL CHECK (name ~ '^[a-z_]{1,40}\.[a-z_]{1,40}$'),
  count     bigint NOT NULL CHECK (count > 0),
  PRIMARY KEY (tenant_id, day, name)
);

-- Ngưỡng của báo cáo kiểm định. Không có dòng thì dùng mặc định trong mã; mặc định là giả định chờ đối chiếu văn bản.
CREATE TABLE analytics.setting (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  textbook_per_1000 integer NOT NULL CHECK (textbook_per_1000 BETWEEN 1 AND 1000),
  required_per_1000 integer NOT NULL CHECK (required_per_1000 BETWEEN 1 AND 1000),
  coverage_percent  integer NOT NULL CHECK (coverage_percent BETWEEN 1 AND 100),
  unused_months     integer NOT NULL CHECK (unused_months BETWEEN 1 AND 60),
  updated_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);
