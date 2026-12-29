-- Báo cáo theo thông tư, gói gửi Thư viện Quốc gia, theo dõi nộp luận án (đợt pháp lý, E5): schema và bảng mới, không đụng bảng cũ.
-- Cột người ở đây (created_by, updated_by, confirmed_by, closed_by, approved_by) đều là vết của nhân viên.

CREATE SCHEMA compliance;

-- Ngưỡng của từng chỉ số, theo văn bản và ngày áp dụng. Module nạp sẵn giá trị đề xuất; chưa có confirmed_by nghĩa là chưa ai đối
-- chiếu với văn bản gốc, và báo cáo không được kết luận "đạt" theo ngưỡng đó.
CREATE TABLE compliance.standard (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  indicator    text NOT NULL CHECK (indicator IN
               ('textbook_copies','reference_copies','digitised','internal_digital','seats','seat_area',
                'reading_area','closed_stack','open_stack','usage')),
  document     text NOT NULL CHECK (length(document) BETWEEN 1 AND 200),   -- 'Thông tư 14/2023/TT-BGDĐT'
  clause       text NOT NULL CHECK (length(clause) BETWEEN 1 AND 100),     -- 'Điều 4 khoản 2 điểm b'
  threshold    numeric(12,2) NOT NULL CHECK (threshold > 0),
  applies_from date NOT NULL,
  confirmed_by uuid,
  confirmed_at timestamptz,
  updated_by   uuid,                                                      -- NULL: giá trị nạp sẵn
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, indicator, applies_from),
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person,
  CONSTRAINT standard_confirmed CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL))
);

-- Cơ sở vật chất, nhân sự, kinh phí nhập tay theo cơ sở và năm. NULL là chưa có số liệu, không phải 0.
CREATE TABLE compliance.facility (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  library_id      uuid NOT NULL,
  year            smallint NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  seats           integer CHECK (seats >= 0),
  reading_area_m2 numeric(10,2) CHECK (reading_area_m2 >= 0),
  closed_area_m2  numeric(10,2) CHECK (closed_area_m2 >= 0),
  open_area_m2    numeric(10,2) CHECK (open_area_m2 >= 0),
  closed_copies   integer CHECK (closed_copies >= 0),       -- số bản ở kho đóng; phần còn lại của cơ sở tính là kho mở
  staff_count     integer CHECK (staff_count >= 0),
  budget_vnd      numeric(15,0) CHECK (budget_vnd >= 0),
  updated_by      uuid NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, library_id, year),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Bộ sưu tập được coi là tài liệu nội sinh (tính cả bộ con).
CREATE TABLE compliance.internal_collection (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  collection_id uuid NOT NULL,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, collection_id),
  FOREIGN KEY (tenant_id, collection_id) REFERENCES catalog.collection ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);

-- Báo cáo đã chốt: ảnh chụp số liệu và ngưỡng. Chỉ thêm; cần sửa thì chốt bản mới, có lý do. snapshot giữ nguyên văn chuỗi JSON đã băm
-- (jsonb đổi thứ tự khoá nên không băm lại được).
CREATE TABLE compliance.report (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id        uuid NOT NULL DEFAULT uuidv7(),
  year      smallint NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  revision  integer NOT NULL CHECK (revision > 0),
  snapshot  text NOT NULL,
  sha256    bytea NOT NULL,
  reason    text CHECK (length(reason) BETWEEN 1 AND 1000),
  closed_by uuid NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, year, revision),
  FOREIGN KEY (tenant_id, closed_by) REFERENCES iam.person,
  CONSTRAINT report_hash CHECK (sha256 = sha256(convert_to(snapshot, 'UTF8'))),
  CONSTRAINT report_reason CHECK (revision = 1 OR reason IS NOT NULL)
);
CREATE TRIGGER report_append_only BEFORE UPDATE OR DELETE ON compliance.report
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

-- Một đợt gửi Thư viện Quốc gia. Hệ thống chỉ dựng gói; người phụ trách tự gửi rồi ghi lại.
CREATE TABLE compliance.delivery (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kinds             text[] NOT NULL CHECK (cardinality(kinds) > 0),
  published_from    date NOT NULL,                 -- ngày công bố đầu tiên, giờ Việt Nam, tính cả hai đầu
  published_to      date NOT NULL,
  state             text NOT NULL DEFAULT 'ready' CHECK (state IN ('building','ready','sent','confirmed','failed')),
  error             text CHECK (length(error) <= 2000),
  attempts          integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_until       timestamptz,                   -- worker đang chép toàn văn
  dest_path         text,                          -- thư mục toàn văn trên máy worker (BULK_DIR); NULL: không có toàn văn
  fulltext_built_at timestamptz,                   -- NULL: chưa chép, hoặc lựa chọn đã đổi từ lần chép trước
  package_sha256    bytea CHECK (octet_length(package_sha256) = 32),   -- gói tải về gần nhất
  sent_at           timestamptz,
  sent_by           uuid,
  receipt_no        text CHECK (length(receipt_no) BETWEEN 1 AND 200),
  confirmed_on      date,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  version           integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, sent_by) REFERENCES iam.person,
  CONSTRAINT delivery_range CHECK (published_from <= published_to),
  CONSTRAINT delivery_sent CHECK (state NOT IN ('sent','confirmed') OR (sent_at IS NOT NULL AND package_sha256 IS NOT NULL)),
  CONSTRAINT delivery_receipt CHECK (state <> 'confirmed' OR (receipt_no IS NOT NULL AND confirmed_on IS NOT NULL))
);
CREATE INDEX delivery_queue ON compliance.delivery (tenant_id, created_at) WHERE state = 'building';

CREATE TABLE compliance.delivery_item (
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  delivery_id    uuid NOT NULL,
  instance_id    uuid NOT NULL,
  status         text NOT NULL CHECK (status IN ('included','invalid','excluded')),
  problems       text[] NOT NULL DEFAULT '{}',     -- mã lý do: thiếu trường nào, vì sao bị loại
  fulltext_basis text CHECK (length(fulltext_basis) BETWEEN 10 AND 1000),   -- có: gửi kèm toàn văn, theo căn cứ này
  approved_by    uuid,                             -- người chọn gửi toàn văn
  fulltext_files jsonb,                            -- [{name, sha256, bytes}] sau khi worker chép
  PRIMARY KEY (tenant_id, delivery_id, instance_id),
  FOREIGN KEY (tenant_id, delivery_id) REFERENCES compliance.delivery ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, approved_by) REFERENCES iam.person,
  CONSTRAINT delivery_item_fulltext CHECK (fulltext_basis IS NULL OR (status = 'included' AND approved_by IS NOT NULL)),
  CONSTRAINT delivery_item_files CHECK (fulltext_files IS NULL OR fulltext_basis IS NOT NULL)
);
CREATE INDEX ON compliance.delivery_item (tenant_id, instance_id);

-- Tình trạng nộp luận án cho Thư viện Quốc gia. Nghĩa vụ nộp là của người bảo vệ: đây là ghi nhận. Không có dòng là chưa nộp.
CREATE TABLE compliance.thesis_deposit (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  instance_id  uuid NOT NULL,
  state        text NOT NULL CHECK (state IN ('not_submitted','submitted','not_applicable')),
  receipt_no   text CHECK (length(receipt_no) BETWEEN 1 AND 200),
  submitted_on date,
  reason       text CHECK (length(reason) BETWEEN 1 AND 1000),   -- vì sao không áp dụng
  updated_by   uuid NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, instance_id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person,
  CONSTRAINT thesis_deposit_receipt CHECK ((state = 'submitted') = (receipt_no IS NOT NULL AND submitted_on IS NOT NULL)),
  CONSTRAINT thesis_deposit_reason CHECK ((state = 'not_applicable') = (reason IS NOT NULL))
);
