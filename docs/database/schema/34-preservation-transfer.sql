-- Nhập/xuất hàng loạt kiểu UniLib SAF (docs/dac-ta/bao-quan-thong-ke.md, mục 3.6). Schema `preservation` dùng chung với phần fixity
-- (tệp 32, nhánh khác làm), nên tạo có điều kiện và tệp này không tham chiếu bảng nào của tệp 32/33.

CREATE SCHEMA IF NOT EXISTS preservation;

-- Mỗi lần xuất hoặc nhập một gói. Xuất: API tạo dòng 'queued', worker nhận và ghi gói vào BULK_DIR. Nhập: API tạo dòng 'running',
-- thêm từng mục, trình duyệt gửi tệp, rồi hoàn tất hoặc hoàn tác.
CREATE TABLE preservation.transfer_job (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id              uuid NOT NULL DEFAULT uuidv7(),
  kind            text NOT NULL CHECK (kind IN ('export','import')),
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed','undone')),
  requested_by    uuid NOT NULL,
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),   -- tên gói
  options         jsonb NOT NULL DEFAULT '{}',                            -- xuất: bộ sưu tập, bao gồm bộ con, kèm tệp hay không
  total           integer NOT NULL DEFAULT 0 CHECK (total >= 0),
  processed       integer NOT NULL DEFAULT 0 CHECK (processed >= 0),
  dest_path       text,                                                   -- xuất: thư mục gói trong BULK_DIR
  manifest_sha256 bytea CHECK (octet_length(manifest_sha256) = 32),       -- băm của manifest-sha256.txt
  error           text CHECK (length(error) <= 2000),
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_until     timestamptz,                                            -- worker giữ việc; chết giữa chừng thì hết hạn là lượt khác làm lại
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES iam.person,
  CONSTRAINT transfer_job_progress CHECK (processed <= total OR kind = 'import')
);
CREATE INDEX transfer_job_queue ON preservation.transfer_job (tenant_id, created_at) WHERE kind = 'export' AND status IN ('queued','running');
CREATE INDEX transfer_job_recent ON preservation.transfer_job (tenant_id, kind, id DESC);

-- Từng mục của gói; với nhập đây cũng là mapfile (mục trong gói -> biểu ghi đã tạo).
CREATE TABLE preservation.transfer_item (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  job_id      uuid NOT NULL,
  seq         integer NOT NULL CHECK (seq > 0),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),       -- tên thư mục của mục trong gói, ví dụ 000001
  instance_id uuid,                                                       -- biểu ghi được xuất / đã tạo; null khi lỗi hoặc đã hoàn tác
  import_key  bytea CHECK (octet_length(import_key) = 32),                -- SHA-256(dublin_core.xml + contents); nhập lại cùng gói thì nhận ra
  status      text NOT NULL CHECK (status IN ('created','duplicate','error','exported','excluded','undone')),
  detail      jsonb NOT NULL DEFAULT '{}',                                -- tệp mong đợi (tên, SHA-256), lời báo lỗi, tệp bị bỏ qua khi xuất
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, job_id, seq),
  FOREIGN KEY (tenant_id, job_id) REFERENCES preservation.transfer_job ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE SET NULL (instance_id)
);
CREATE INDEX transfer_item_instance ON preservation.transfer_item (tenant_id, instance_id) WHERE instance_id IS NOT NULL;
