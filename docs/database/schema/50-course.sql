-- Học phần, lớp, học liệu (docs/15).

CREATE SCHEMA course;

CREATE TABLE course.course (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  code        text NOT NULL,
  title       jsonb NOT NULL,
  org_unit    text,
  synced_at   timestamptz,                   -- lần cuối nhận từ Quản lý đào tạo (CSV hoặc API)
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
CREATE TABLE course.section (                -- lớp học phần theo học kỳ
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  course_id    uuid NOT NULL,
  external_id  text NOT NULL,                -- khoá từ hệ thống đào tạo
  lti_context  text,                         -- khoá từ LMS: "{iss}|{deployment}|{context}"
  term         text NOT NULL,
  valid        daterange NOT NULL,
  planned_size integer CHECK (planned_size >= 0),  -- sĩ số dự kiến, dùng khi chưa có danh sách lớp
  synced_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, course_id) REFERENCES course.course,
  UNIQUE (tenant_id, external_id),
  UNIQUE (tenant_id, lti_context)
);
CREATE INDEX ON course.section (tenant_id, course_id);
CREATE TABLE course.enrolment (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  section_id  uuid NOT NULL,
  person_id   uuid NOT NULL,
  role        text NOT NULL CHECK (role IN ('student','teacher','assistant')),
  PRIMARY KEY (tenant_id, section_id, person_id, role),
  FOREIGN KEY (tenant_id, section_id) REFERENCES course.section ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);
CREATE INDEX ON course.enrolment (tenant_id, person_id);

-- Mỗi lần nhận dữ liệu học phần: tệp CSV do thủ thư nhập, hoặc sau này một lần đồng bộ qua API (docs/15).
CREATE TABLE course.feed_import (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  kind        text NOT NULL CHECK (kind IN ('sections','enrolments','readings')),
  source      text NOT NULL DEFAULT 'csv' CHECK (source IN ('csv','api')),
  file_name   text,
  summary     jsonb NOT NULL DEFAULT '{}',   -- số dòng thêm, sửa, bỏ qua
  created_by  uuid,                          -- NULL: việc nền
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person,
  CHECK ((source = 'csv') = (created_by IS NOT NULL AND file_name IS NOT NULL))
);

-- Một dòng của danh mục học liệu. Dòng từ đề cương giữ nguyên văn (citation) kể cả khi kho chưa có tài liệu đó.
CREATE TABLE course.reading_item (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  course_id     uuid NOT NULL,
  section_id    uuid,                         -- NULL = áp dụng cho mọi lớp
  instance_id   uuid,                         -- NULL = kho chưa có (hoặc chưa xác nhận)
  requirement   text NOT NULL CHECK (requirement IN ('textbook','required','recommended')),
  locator       text,                         -- 'Chương 3, tr. 45-78'
  week          smallint CHECK (week BETWEEN 1 AND 60),
  position      integer NOT NULL DEFAULT 0,
  citation      jsonb,                        -- {title, authors[], year, publisher, isbn[]} như trong đề cương
  citation_key  text,                         -- băm của mã học phần, nhan đề không dấu, năm, ISBN: nhập lại không trùng
  suggested_id  uuid,                         -- biểu ghi gần giống, chờ thủ thư xác nhận
  rejected_ids  uuid[] NOT NULL DEFAULT '{}', -- gợi ý thủ thư đã bảo không phải; không gợi ý lại
  matched_by    text CHECK (matched_by IN ('isbn','librarian')),
  import_id     uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, course_id) REFERENCES course.course,
  FOREIGN KEY (tenant_id, section_id) REFERENCES course.section,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, suggested_id) REFERENCES catalog.instance ON DELETE SET NULL (suggested_id),
  FOREIGN KEY (tenant_id, import_id) REFERENCES course.feed_import,
  UNIQUE (tenant_id, course_id, citation_key),
  CHECK (instance_id IS NOT NULL OR citation IS NOT NULL),
  CHECK (instance_id IS NULL OR suggested_id IS NULL),
  CHECK ((instance_id IS NULL) = (matched_by IS NULL)),
  CHECK (citation IS NULL OR coalesce(jsonb_typeof(citation -> 'title') = 'string', false))
);
CREATE INDEX ON course.reading_item (tenant_id, course_id, section_id);
CREATE INDEX ON course.reading_item (tenant_id, instance_id);
-- Một biểu ghi chỉ một lần trong danh mục của một học phần (hay của một lớp).
CREATE UNIQUE INDEX one_instance_per_list ON course.reading_item
  (tenant_id, course_id, coalesce(section_id, '00000000-0000-0000-0000-000000000000'), instance_id)
  WHERE instance_id IS NOT NULL;
