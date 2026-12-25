-- Trợ lý AI: tài liệu được phép dùng, đoạn văn kèm vector, hạn mức chi phí (docs/dac-ta/assistant.md).

CREATE SCHEMA assistant;

-- Bản đọc nào giấy phép cho đưa chữ vào AI ngay lúc này: bản đọc sạch mới nhất, chưa tính biểu ghi đã công bố hay chưa.
-- Gợi ý cho biên mục viên đọc view này, vì biên mục thường làm trước khi công bố.
-- security_invoker: view chạy bằng quyền người gọi nên vẫn qua RLS.
CREATE VIEW assistant.licensed_object WITH (security_invoker = true) AS
  SELECT o.tenant_id, o.id AS digital_object_id, o.instance_id, f.id AS file_id
    FROM repository.digital_object o
    JOIN access.policy  p ON (p.tenant_id, p.digital_object_id) = (o.tenant_id, o.id)
    JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
    CROSS JOIN LATERAL (
      SELECT f.id FROM repository.file f
       WHERE (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id) AND f.role = 'reading' AND f.scan_status = 'clean'
       ORDER BY f.version DESC LIMIT 1) f
   WHERE l.allow_ai AND l.valid @> access.today() AND (p.embargo_until IS NULL OR p.embargo_until <= access.today())
     -- controlled_loan giới hạn số người đọc cùng lúc, mà hỏi trợ lý thì không chiếm chỗ nào.
     AND p.level IN ('open','authenticated','read_online') AND NOT p.onsite_only
     AND NOT EXISTS (SELECT FROM repository.submission s       -- bản nộp đang duyệt
                      WHERE (s.tenant_id, s.instance_id) = (o.tenant_id, o.instance_id) AND s.state <> 'published');

-- Bản đọc nào được đưa vào chỉ mục hỏi đáp ngay lúc này. Chỗ duy nhất định nghĩa điều này: cả lúc lập chỉ mục lẫn mỗi lần hỏi
-- đều đọc view này. Đây là điều kiện của tài liệu; người hỏi có được đọc không thì vẫn do decide.ts quyết.
CREATE VIEW assistant.eligible_object WITH (security_invoker = true) AS
  SELECT o.tenant_id, o.digital_object_id, o.instance_id, o.file_id
    FROM assistant.licensed_object o
    JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
   WHERE i.visibility = 'public'
     AND EXISTS (SELECT FROM course.reading_item r
                   JOIN course.section s ON (s.tenant_id, s.course_id) = (r.tenant_id, r.course_id) AND (r.section_id IS NULL OR r.section_id = s.id)
                  WHERE (r.tenant_id, r.instance_id) = (o.tenant_id, o.instance_id) AND s.valid @> access.today());

-- Mỗi tài liệu số đã hoặc đang đưa vào chỉ mục. Worker giữ việc bằng claim tới next_at: chết giữa chừng thì lượt khác làm tiếp.
CREATE TABLE assistant.document (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  digital_object_id uuid NOT NULL,
  file_id           uuid NOT NULL,
  model             text NOT NULL,             -- mô hình vector và cách cắt đoạn; đổi thì làm lại từ đầu
  claim             uuid,
  next_at           timestamptz NOT NULL DEFAULT now(),
  attempts          integer NOT NULL DEFAULT 0,
  problem           text,                      -- lý do lần hỏng gần nhất
  embedded_at       timestamptz,               -- mọi đoạn đã có vector trong assistant.chunk
  indexed_at        timestamptz,               -- đã ghi vào OpenSearch
  PRIMARY KEY (tenant_id, digital_object_id),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, file_id) REFERENCES repository.file ON DELETE CASCADE,
  CHECK (indexed_at IS NULL OR embedded_at IS NOT NULL)
);

-- Một đoạn trong một trang. Không giữ chữ: đọc lại từ repository.page_text, nên trang bị thay thì đoạn mất theo.
CREATE TABLE assistant.chunk (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  digital_object_id uuid NOT NULL,
  file_id           uuid NOT NULL,
  page              integer NOT NULL,
  start_at          integer NOT NULL CHECK (start_at >= 0),  -- vị trí theo đơn vị UTF-16 của JavaScript, không dùng với substr
  length            integer NOT NULL CHECK (length > 0),
  embedding         real[] NOT NULL CHECK (cardinality(embedding) > 0),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, file_id, page, start_at),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES assistant.document ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, file_id, page) REFERENCES repository.page_text ON DELETE CASCADE
);
CREATE INDEX ON assistant.chunk (tenant_id, digital_object_id);

-- Hạn mức theo ngày, đồng. Không có dòng thì theo mặc định trong mã.
CREATE TABLE assistant.budget (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_daily numeric(12,0) NOT NULL CHECK (person_daily >= 0),
  school_daily numeric(12,0) NOT NULL CHECK (school_daily >= 0),
  index_daily  numeric(12,0) NOT NULL CHECK (index_daily >= 0),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Đã tiêu trong ngày (giờ Việt Nam), gồm cả phần đang giữ trước cho lời gọi chưa xong. Một lời gọi có thể dưới một đồng.
CREATE TABLE assistant.spend_day (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  day       date NOT NULL,
  purpose   text NOT NULL CHECK (purpose IN ('question','index')),
  cost      numeric(16,4) NOT NULL CHECK (cost >= 0),
  PRIMARY KEY (tenant_id, day, purpose)
);
-- Theo người, chỉ để giữ hạn mức. Xoá sau 30 ngày.
CREATE TABLE assistant.spend_person (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  day       date NOT NULL,
  person_id uuid NOT NULL,
  cost      numeric(16,4) NOT NULL CHECK (cost >= 0),
  PRIMARY KEY (tenant_id, day, person_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);

-- Học phần giảng viên đã tắt hỏi đáp AI. Không có dòng là đang bật. Chỉ lọc lúc hỏi, chỉ mục giữ nguyên.
CREATE TABLE assistant.course_off (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  course_id  uuid NOT NULL,
  off_by     uuid NOT NULL,
  off_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, course_id),
  FOREIGN KEY (tenant_id, course_id) REFERENCES course.course ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, off_by) REFERENCES iam.person
);
