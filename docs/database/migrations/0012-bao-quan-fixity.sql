-- Kiểm toàn vẹn tệp (docs/dac-ta/bao-quan-thong-ke.md, mục 3.1, 5): hai cột mới ở repository.file và schema preservation.
-- Kiểu mở rộng: chỉ thêm. Bản cũ không ghi hai cột mới (đều có mặc định) nên vẫn chạy như không có gì xảy ra.
-- Hai cột không nằm trong danh sách cột của trigger touch_index (75-discovery.sql), nên không đổi hàng đợi chỉ mục.

ALTER TABLE repository.file ADD COLUMN fixity_state text NOT NULL DEFAULT 'unchecked'
  CHECK (fixity_state IN ('unchecked','ok','mismatch','missing','lost'));
ALTER TABLE repository.file ADD COLUMN fixity_lease_until timestamptz;
CREATE INDEX file_fixity_due ON repository.file (tenant_id, fixity_checked_at NULLS FIRST) WHERE role IN ('original','reading');
-- Tệp cần kiểm lại gấp (thủ thư bấm "Kiểm lại", hoặc vừa nghi hỏng và chờ kiểm lần hai): đã từng kiểm mà fixity_checked_at bị xoá.
-- Rất ít dòng, nên việc tìm không phải quét cả đống tệp mới chưa kiểm.
CREATE INDEX file_fixity_urgent ON repository.file (tenant_id) WHERE fixity_checked_at IS NULL AND fixity_state <> 'unchecked';

CREATE SCHEMA preservation;

-- Cài đặt ngân sách I/O của việc kiểm, một dòng mỗi trường. Không có dòng thì dùng mặc định trong mã
-- (22:00 đến 05:00 giờ Việt Nam, 8 MB/s, 90 ngày). Các cột từ consecutive_errors trở xuống là trạng thái do worker ghi.
CREATE TABLE preservation.setting (
  tenant_id          uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  window_start_hour  smallint NOT NULL DEFAULT 22 CHECK (window_start_hour BETWEEN 0 AND 23),
  window_end_hour    smallint NOT NULL DEFAULT 5 CHECK (window_end_hour BETWEEN 0 AND 23),  -- bằng giờ bắt đầu: chạy cả ngày
  max_mbps           integer NOT NULL DEFAULT 8 CHECK (max_mbps BETWEEN 1 AND 1000),
  interval_days      integer NOT NULL DEFAULT 90 CHECK (interval_days BETWEEN 7 AND 365),
  updated_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  consecutive_errors integer NOT NULL DEFAULT 0 CHECK (consecutive_errors >= 0),   -- lần đọc kho lỗi liên tiếp
  storage_alert_at   timestamptz,            -- lúc báo "kho không đọc được"; NULL: kho đọc được
  last_run_at        timestamptz,
  last_run_files     integer CHECK (last_run_files >= 0),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Kết quả kiểm. Chỉ thêm. Chỉ ghi dòng lỗi, dòng gỡ lỗi (ok sau khi từng nghi) và dòng khôi phục, không ghi mỗi lần ok để
-- bảng không phình. Không đặt khoá ngoại: nhật ký sống lâu hơn tệp. Không chứa đường dẫn kho.
CREATE TABLE preservation.fixity_check (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id              uuid NOT NULL DEFAULT uuidv7(),
  file_id         uuid NOT NULL,
  checked_at      timestamptz NOT NULL DEFAULT now(),
  bucket          text NOT NULL CHECK (bucket IN ('originals','serving')),
  outcome         text NOT NULL CHECK (outcome IN ('ok','mismatch','missing','error')),
  attempt         smallint NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 2),  -- 1: lần đầu thấy; 2: kiểm lại để xác nhận
  expected_sha256 bytea CHECK (octet_length(expected_sha256) = 32),
  actual_sha256   bytea CHECK (octet_length(actual_sha256) = 32),
  bytes           bigint CHECK (bytes >= 0),
  duration_ms     integer CHECK (duration_ms >= 0),
  detail          text CHECK (length(detail) <= 500),   -- tên lỗi, không có đường dẫn
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ON preservation.fixity_check (tenant_id, file_id, checked_at DESC);
CREATE INDEX ON preservation.fixity_check (tenant_id, checked_at DESC);
CREATE TRIGGER fixity_check_append_only BEFORE UPDATE OR DELETE ON preservation.fixity_check
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

-- Sự kiện bảo quản theo tên trường của PREMIS (Event: type, dateTime, outcome, detail, linking object, linking agent).
-- Chưa xuất XML PREMIS. Chỉ thêm.
CREATE TABLE preservation.event (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id              uuid NOT NULL DEFAULT uuidv7(),
  event_type      text NOT NULL CHECK (event_type IN
                  ('fixity_check','fixity_resolve','ingestion','restore','bulk_edit','export')),
  event_at        timestamptz NOT NULL DEFAULT now(),
  outcome         text NOT NULL CHECK (outcome IN ('success','failure')),
  outcome_detail  text CHECK (length(outcome_detail) <= 2000),
  linking_type    text CHECK (linking_type IN ('file','instance','job')),
  linking_object  uuid,                      -- mã tệp (hoặc biểu ghi, lượt việc); không đặt khoá ngoại vì nhật ký sống lâu hơn
  agent_kind      text NOT NULL DEFAULT 'system' CHECK (agent_kind IN ('system','person')),
  agent_id        uuid,
  CHECK ((agent_kind = 'person') = (agent_id IS NOT NULL)),
  CHECK ((linking_type IS NULL) = (linking_object IS NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, agent_id) REFERENCES iam.person
);
CREATE INDEX ON preservation.event (tenant_id, linking_object, event_at DESC);
CREATE INDEX ON preservation.event (tenant_id, event_type, event_at DESC);
CREATE TRIGGER event_append_only BEFORE UPDATE OR DELETE ON preservation.event
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();
