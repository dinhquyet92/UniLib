-- UniLib - lược đồ lõi (PostgreSQL 18+)
-- Mỗi module NestJS sở hữu đúng một schema và chỉ ghi vào schema của mình.
-- Khoá ngoại xuyên schema chỉ được trỏ tới sáu bảng dữ liệu gốc: iam.person,
-- iam.library, catalog.instance, catalog.item, catalog.collection,
-- repository.digital_object.
-- Mỗi trường (tenant) có một CSDL riêng nạp từ tệp này, nên không bảng nào cần cột
-- tenant_id. Danh bạ các trường nằm ở control.sql.
-- Đây là lược đồ thiết kế: khi hiện thực, tách thành migration theo module.

BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist;   -- ràng buộc chống trùng lịch phòng
CREATE EXTENSION IF NOT EXISTS citext;

-- ============================================================ IAM
CREATE SCHEMA iam;

CREATE TABLE iam.library (                   -- cơ sở / chi nhánh / kho
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  code        text NOT NULL UNIQUE,
  name        jsonb NOT NULL,                -- {"vi": "...", "en": "..."}
  timezone    text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'
);

CREATE TABLE iam.person (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  external_id   text UNIQUE,                 -- mã SV/CB từ hệ thống đào tạo / nhân sự
  idp_subject   text UNIQUE,                 -- claim "sub" từ WSO2
  email         citext UNIQUE,
  full_name     text NOT NULL,
  status        text NOT NULL DEFAULT 'active'
                CHECK (status IN ('active','suspended','departed','erased')),
  source        text NOT NULL DEFAULT 'sis' CHECK (source IN ('sis','hr','local')),
  synced_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Một người có thể vừa là học viên cao học vừa là trợ giảng.
CREATE TABLE iam.affiliation (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  person_id   uuid NOT NULL REFERENCES iam.person ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN
              ('undergraduate','postgraduate','lecturer','staff','alumni','guest')),
  org_unit    text,                          -- mã khoa / viện
  valid       daterange NOT NULL,
  EXCLUDE USING gist (person_id WITH =, kind WITH =,
                      (coalesce(org_unit,'')) WITH =, valid WITH &&)
);

CREATE TABLE iam.role_grant (                -- vai trò nghiệp vụ, có phạm vi
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  person_id   uuid NOT NULL REFERENCES iam.person ON DELETE CASCADE,
  role        text NOT NULL,                 -- 'cataloger', 'circulation_desk', ...
  library_id  uuid REFERENCES iam.library,   -- NULL = toàn hệ thống
  granted_by  uuid REFERENCES iam.person,
  expires_at  timestamptz,
  UNIQUE NULLS NOT DISTINCT (person_id, role, library_id)
);

-- ============================================================ CATALOG
CREATE SCHEMA catalog;

CREATE TABLE catalog.work (                  -- tác phẩm trừu tượng, gom các ấn bản
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  title       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE catalog.instance (              -- ấn bản cụ thể: thứ người dùng tìm thấy
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  work_id        uuid REFERENCES catalog.work,
  kind           text NOT NULL CHECK (kind IN
                 ('book','textbook','thesis','article','journal','dataset',
                  'audio','video','map','other')),
  title          text NOT NULL,
  subtitle       text,
  language       text NOT NULL DEFAULT 'vi',
  publisher      text,
  published_year smallint CHECK (published_year BETWEEN 1000 AND 2200),
  abstract       jsonb,                      -- song ngữ
  marc           jsonb,                      -- MARC21 dạng JSON, giữ nguyên không mất mát
  extra          jsonb NOT NULL DEFAULT '{}',
  visibility     text NOT NULL DEFAULT 'staff'   -- công bố là hành động chủ động
                 CHECK (visibility IN ('public','staff','withdrawn')),
  first_public_at timestamptz,               -- từng công bố thì khi gỡ phải báo "đã xoá"
  version        integer NOT NULL DEFAULT 1, -- khoá lạc quan khi nhiều người biên mục
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (visibility <> 'public' OR first_public_at IS NOT NULL)
);
CREATE INDEX ON catalog.instance (work_id);
CREATE INDEX instance_harvest ON catalog.instance (updated_at, id)  -- OAI-PMH
  WHERE first_public_at IS NOT NULL;

CREATE TABLE catalog.collection (            -- bộ sưu tập: "scope" của REST, "set" của OAI
  id        uuid PRIMARY KEY DEFAULT uuidv7(),
  parent_id uuid REFERENCES catalog.collection,
  code      text NOT NULL UNIQUE,
  name      jsonb NOT NULL
);
CREATE TABLE catalog.instance_collection (
  instance_id   uuid NOT NULL REFERENCES catalog.instance ON DELETE CASCADE,
  collection_id uuid NOT NULL REFERENCES catalog.collection,
  PRIMARY KEY (instance_id, collection_id)
);
CREATE INDEX ON catalog.instance_collection (collection_id);

CREATE TABLE catalog.identifier (
  instance_id uuid NOT NULL REFERENCES catalog.instance ON DELETE CASCADE,
  scheme      text NOT NULL CHECK (scheme IN
              ('isbn','issn','doi','handle','oclc','local')),
  value       text NOT NULL,                 -- đã chuẩn hoá (ISBN-13 bỏ gạch)
  PRIMARY KEY (scheme, value, instance_id)   -- ISBN thực tế có thể bị in trùng
);
CREATE INDEX ON catalog.identifier (instance_id);
CREATE UNIQUE INDEX one_target_per_handle     -- liên kết cố định chỉ trỏ một nơi
  ON catalog.identifier (value) WHERE scheme = 'handle';
CREATE SEQUENCE catalog.handle_suffix;        -- cấp số, không dùng lại

CREATE TABLE catalog.authority (             -- tên tác giả, đề mục đã kiểm soát
  id        uuid PRIMARY KEY DEFAULT uuidv7(),
  kind      text NOT NULL CHECK (kind IN ('person','organization','subject')),
  label     text NOT NULL,
  variants  text[] NOT NULL DEFAULT '{}',
  uri       text UNIQUE,                     -- ORCID, ROR, LCSH...
  person_id uuid REFERENCES iam.person       -- tác giả là người trong trường
);

CREATE TABLE catalog.contribution (
  instance_id  uuid NOT NULL REFERENCES catalog.instance ON DELETE CASCADE,
  position     smallint NOT NULL,
  authority_id uuid REFERENCES catalog.authority,
  display_name text NOT NULL,
  role         text NOT NULL DEFAULT 'author',  -- author, advisor, editor, translator
  PRIMARY KEY (instance_id, position)
);
CREATE INDEX ON catalog.contribution (authority_id);

CREATE TABLE catalog.instance_subject (
  instance_id  uuid NOT NULL REFERENCES catalog.instance ON DELETE CASCADE,
  authority_id uuid NOT NULL REFERENCES catalog.authority,
  PRIMARY KEY (instance_id, authority_id)
);

CREATE TABLE catalog.item (                  -- bản in vật lý
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  instance_id  uuid NOT NULL REFERENCES catalog.instance,
  library_id   uuid NOT NULL REFERENCES iam.library,
  barcode      text NOT NULL UNIQUE,
  rfid_uid     text UNIQUE,
  call_number  text,
  shelf        text,
  loan_type    text NOT NULL DEFAULT 'standard',  -- standard, short, reference
  condition    text NOT NULL DEFAULT 'normal'
               CHECK (condition IN ('normal','repair','lost','withdrawn'))
);
CREATE INDEX ON catalog.item (instance_id);

-- ============================================================ REPOSITORY (tài liệu số)
CREATE SCHEMA repository;

CREATE TABLE repository.digital_object (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),  -- mã tệp cố định cho bên ngoài
  instance_id   uuid NOT NULL REFERENCES catalog.instance,
  label         text NOT NULL,               -- 'Toàn văn', 'Phụ lục', 'Dữ liệu'
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON repository.digital_object (instance_id);

CREATE TABLE repository.file (               -- bất biến: sửa = thêm phiên bản mới
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  digital_object_id uuid NOT NULL REFERENCES repository.digital_object,
  version           integer NOT NULL,
  role              text NOT NULL CHECK (role IN
                    ('original','reading','ocr_text','page_images','thumbnail','hls')),
  storage_key       text NOT NULL UNIQUE,
  media_type        text NOT NULL,
  byte_size         bigint NOT NULL CHECK (byte_size >= 0),
  sha256            bytea NOT NULL CHECK (octet_length(sha256) = 32),
  scan_status       text NOT NULL DEFAULT 'pending'
                    CHECK (scan_status IN ('pending','clean','infected','failed')),
  fixity_checked_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (digital_object_id, version, role)
);
CREATE INDEX ON repository.file (sha256);    -- phát hiện nộp trùng

CREATE TABLE repository.submission (         -- nộp khoá luận, luận văn, bài báo
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  submitter_id  uuid NOT NULL REFERENCES iam.person,
  instance_id   uuid REFERENCES catalog.instance,   -- có khi được duyệt
  collection_id uuid NOT NULL REFERENCES catalog.collection,
  metadata      jsonb NOT NULL,
  state         text NOT NULL DEFAULT 'draft' CHECK (state IN
                ('draft','submitted','advisor_review','library_review',
                 'changes_requested','approved','published','rejected')),
  licence_agreed_at timestamptz,
  version       integer NOT NULL DEFAULT 1,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (state = 'draft' OR licence_agreed_at IS NOT NULL),
  CHECK (state <> 'published' OR instance_id IS NOT NULL)
);
CREATE INDEX ON repository.submission (state, updated_at);

-- ============================================================ ACCESS (quyền đọc)
CREATE SCHEMA access;

CREATE TABLE access.licence (                -- căn cứ pháp lý để phục vụ tài liệu
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  name              text NOT NULL,
  basis             text NOT NULL CHECK (basis IN
                    ('open_licence','public_domain','author_grant',
                     'publisher_contract','statutory_exception')),
  document_ref      text,                    -- số hợp đồng / tệp thoả thuận
  allow_download    boolean NOT NULL DEFAULT false,
  allow_print       boolean NOT NULL DEFAULT false,
  allow_ai          boolean NOT NULL DEFAULT false,  -- có được đưa vào chỉ mục AI
  concurrent_limit  integer CHECK (concurrent_limit > 0),  -- NULL = không giới hạn
  valid             daterange NOT NULL
);

CREATE TABLE access.policy (                 -- mặc định từ chối: không có dòng = không đọc
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  digital_object_id uuid NOT NULL REFERENCES repository.digital_object,
  licence_id        uuid NOT NULL REFERENCES access.licence,
  level             text NOT NULL CHECK (level IN
                    ('open','authenticated','read_online','controlled_loan','closed')),
  affiliations      text[],                  -- NULL = mọi nhóm đã đăng nhập
  course_ids        uuid[],                  -- NULL = không giới hạn theo học phần
  onsite_only       boolean NOT NULL DEFAULT false,
  embargo_until     date,
  UNIQUE (digital_object_id)
);

CREATE TABLE access.digital_loan (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  licence_id        uuid NOT NULL REFERENCES access.licence,
  digital_object_id uuid NOT NULL REFERENCES repository.digital_object,
  person_id         uuid NOT NULL REFERENCES iam.person,
  starts_at         timestamptz NOT NULL DEFAULT now(),
  due_at            timestamptz NOT NULL,
  ended_at          timestamptz,             -- trả sớm hoặc hết hạn (worker đóng)
  lcp_licence_id    text UNIQUE,             -- khi cấp bản đọc ngoại tuyến
  CHECK (due_at > starts_at)
);
CREATE UNIQUE INDEX one_open_digital_loan
  ON access.digital_loan (digital_object_id, person_id) WHERE ended_at IS NULL;
CREATE INDEX open_loans_by_object
  ON access.digital_loan (digital_object_id, due_at) WHERE ended_at IS NULL;

-- Mượn số có giới hạn bản đồng thời. Khoá dòng policy để tuần tự hoá các yêu cầu
-- trên cùng một tài liệu; tài liệu khác nhau không chặn nhau.
-- Trả về id lượt mượn, hoặc NULL nếu đã hết bản (bên gọi chuyển sang đặt chỗ).
CREATE FUNCTION access.borrow_digital(p_object uuid, p_person uuid, p_duration interval)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_licence uuid;
  v_limit   integer;
  v_loan    uuid;
BEGIN
  SELECT p.licence_id INTO v_licence
    FROM access.policy p
   WHERE p.digital_object_id = p_object
     AND p.level = 'controlled_loan'
     AND (p.embargo_until IS NULL OR p.embargo_until <= current_date)
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_lendable' USING ERRCODE = 'P0001';
  END IF;

  SELECT l.concurrent_limit INTO v_limit
    FROM access.licence l
   WHERE l.id = v_licence AND l.valid @> current_date;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'licence_expired' USING ERRCODE = 'P0001';
  END IF;

  -- Đóng lượt đã quá hạn nhưng worker chưa kịp dọn.
  UPDATE access.digital_loan SET ended_at = due_at
   WHERE digital_object_id = p_object AND ended_at IS NULL AND due_at <= clock_timestamp();

  -- Gọi lại khi đang mượn: trả về lượt hiện có (idempotent).
  SELECT id INTO v_loan FROM access.digital_loan
   WHERE digital_object_id = p_object AND person_id = p_person AND ended_at IS NULL;
  IF FOUND THEN RETURN v_loan; END IF;

  IF v_limit IS NOT NULL AND
     (SELECT count(*) FROM access.digital_loan
       WHERE digital_object_id = p_object AND ended_at IS NULL) >= v_limit THEN
    RETURN NULL;
  END IF;

  INSERT INTO access.digital_loan (licence_id, digital_object_id, person_id, starts_at, due_at)
  VALUES (v_licence, p_object, p_person, clock_timestamp(), clock_timestamp() + p_duration)
  RETURNING id INTO v_loan;
  RETURN v_loan;
END $$;

-- ============================================================ CIRCULATION (bản in)
CREATE SCHEMA circulation;

CREATE TABLE circulation.rule (              -- chính sách mượn là dữ liệu, không phải code
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  library_id    uuid REFERENCES iam.library, -- NULL = mọi cơ sở
  affiliation   text,                        -- NULL = mọi nhóm
  loan_type     text,                        -- NULL = mọi loại
  priority      integer NOT NULL,            -- số lớn thắng
  max_loans     integer NOT NULL CHECK (max_loans >= 0),
  loan_days     integer NOT NULL CHECK (loan_days >= 0),
  max_renewals  integer NOT NULL CHECK (max_renewals >= 0),
  fine_per_day  numeric(12,0) NOT NULL DEFAULT 0 CHECK (fine_per_day >= 0),
  fine_cap      numeric(12,0) CHECK (fine_cap >= 0)
);

CREATE TABLE circulation.loan (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  item_id        uuid NOT NULL REFERENCES catalog.item,
  person_id      uuid REFERENCES iam.person,  -- NULL sau khi ẩn danh hoá lịch sử
  library_id     uuid NOT NULL REFERENCES iam.library,
  checked_out_at timestamptz NOT NULL DEFAULT now(),
  due_at         timestamptz NOT NULL,
  returned_at    timestamptz,
  renewals       integer NOT NULL DEFAULT 0,
  rule_snapshot  jsonb NOT NULL,              -- luật áp dụng lúc mượn, tránh đổi hồi tố
  CHECK (person_id IS NOT NULL OR returned_at IS NOT NULL)
);
CREATE UNIQUE INDEX one_open_loan_per_item       -- một cuốn không thể ở hai nơi
  ON circulation.loan (item_id) WHERE returned_at IS NULL;
CREATE INDEX ON circulation.loan (person_id) WHERE returned_at IS NULL;
CREATE INDEX ON circulation.loan (due_at)    WHERE returned_at IS NULL;

CREATE TABLE circulation.hold (              -- hàng đợi đặt trước, theo ấn bản
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  instance_id    uuid NOT NULL REFERENCES catalog.instance,
  person_id      uuid NOT NULL REFERENCES iam.person,
  pickup_library uuid NOT NULL REFERENCES iam.library,
  item_id        uuid REFERENCES catalog.item,  -- gán khi có sách
  state          text NOT NULL DEFAULT 'waiting' CHECK (state IN
                 ('waiting','ready','fulfilled','expired','cancelled')),
  placed_at      timestamptz NOT NULL DEFAULT now(),
  pickup_until   timestamptz,
  CHECK (state <> 'ready' OR (item_id IS NOT NULL AND pickup_until IS NOT NULL))
);
CREATE UNIQUE INDEX one_active_hold
  ON circulation.hold (instance_id, person_id) WHERE state IN ('waiting','ready');
CREATE UNIQUE INDEX one_ready_hold_per_item
  ON circulation.hold (item_id) WHERE state = 'ready';
CREATE INDEX hold_queue ON circulation.hold (instance_id, placed_at) WHERE state = 'waiting';

CREATE TABLE circulation.ledger (            -- sổ cái phí phạt: chỉ thêm, không sửa
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  person_id    uuid NOT NULL REFERENCES iam.person,
  loan_id      uuid REFERENCES circulation.loan,
  kind         text NOT NULL CHECK (kind IN ('fine','lost_fee','payment','waiver')),
  amount       numeric(12,0) NOT NULL,       -- VND; dương = nợ, âm = giảm nợ
  external_ref text UNIQUE,                  -- mã giao dịch bên tài chính
  created_by   uuid REFERENCES iam.person,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind IN ('fine','lost_fee') AND amount > 0) OR
         (kind IN ('payment','waiver') AND amount < 0))
);
CREATE INDEX ON circulation.ledger (person_id);

-- ============================================================ COURSE (học phần, học liệu)
CREATE SCHEMA course;

CREATE TABLE course.course (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  code        text NOT NULL UNIQUE,
  title       jsonb NOT NULL,
  org_unit    text
);
CREATE TABLE course.section (                -- lớp học phần theo học kỳ
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  course_id    uuid NOT NULL REFERENCES course.course,
  external_id  text NOT NULL UNIQUE,         -- khoá từ hệ thống đào tạo
  lti_context  text UNIQUE,                  -- khoá từ LMS: "{iss}|{deployment}|{context}"
  term         text NOT NULL,
  valid        daterange NOT NULL
);
CREATE TABLE course.enrolment (
  section_id  uuid NOT NULL REFERENCES course.section ON DELETE CASCADE,
  person_id   uuid NOT NULL REFERENCES iam.person ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('student','teacher','assistant')),
  PRIMARY KEY (section_id, person_id, role)
);
CREATE INDEX ON course.enrolment (person_id);

CREATE TABLE course.reading_item (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  course_id    uuid NOT NULL REFERENCES course.course,
  section_id   uuid REFERENCES course.section, -- NULL = áp dụng cho mọi lớp
  instance_id  uuid NOT NULL REFERENCES catalog.instance,
  requirement  text NOT NULL CHECK (requirement IN ('textbook','required','recommended')),
  locator      text,                         -- 'Chương 3, tr. 45-78'
  week         smallint,
  position     integer NOT NULL DEFAULT 0
);
CREATE INDEX ON course.reading_item (course_id, section_id);
CREATE INDEX ON course.reading_item (instance_id);

-- ============================================================ SPACE (phòng, chỗ ngồi)
CREATE SCHEMA space;

CREATE TABLE space.room (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  library_id  uuid NOT NULL REFERENCES iam.library,
  name        text NOT NULL,
  capacity    integer NOT NULL CHECK (capacity > 0),
  features    text[] NOT NULL DEFAULT '{}'
);
CREATE TABLE space.booking (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  room_id     uuid NOT NULL REFERENCES space.room,
  person_id   uuid NOT NULL REFERENCES iam.person,
  slot        tstzrange NOT NULL CHECK (NOT isempty(slot)
                AND NOT lower_inf(slot) AND NOT upper_inf(slot)),
  state       text NOT NULL DEFAULT 'booked' CHECK (state IN
              ('booked','checked_in','no_show','cancelled')),
  CONSTRAINT no_double_booking
    EXCLUDE USING gist (room_id WITH =, slot WITH &&)
    WHERE (state IN ('booked','checked_in'))
);

-- ============================================================ ENGAGEMENT (dữ liệu riêng tư)
CREATE SCHEMA engagement;

CREATE TABLE engagement.annotation (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  person_id         uuid NOT NULL REFERENCES iam.person ON DELETE CASCADE,
  digital_object_id uuid NOT NULL,
  target            jsonb NOT NULL,          -- W3C Web Annotation selector
  body              text,
  shared_section_id uuid,                    -- NULL = riêng tư
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON engagement.annotation (person_id, digital_object_id);

-- Hàng rào cuối: kể cả khi code quên điều kiện WHERE, CSDL không trả ghi chú người khác.
ALTER TABLE engagement.annotation ENABLE ROW LEVEL SECURITY;
ALTER TABLE engagement.annotation FORCE  ROW LEVEL SECURITY;
CREATE POLICY owner_only ON engagement.annotation
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);
CREATE POLICY shared_read ON engagement.annotation FOR SELECT
  USING (shared_section_id = ANY (
    string_to_array(nullif(current_setting('app.section_ids', true), ''), ',')::uuid[]));

-- ============================================================ PLATFORM (hạ tầng dùng chung)
CREATE SCHEMA platform;

-- Một dòng duy nhất, ghi lúc tạo CSDL. Ứng dụng đối chiếu với trường suy ra từ
-- tên miền mỗi khi mở kết nối; lệch là từ chối, để cấu hình nhầm không thành rò rỉ.
CREATE TABLE platform.tenant_identity (
  singleton  boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  tenant_id  uuid NOT NULL,
  slug       text NOT NULL,
  CHECK (current_database() = 'unilib_' || slug)
);

-- Tỉ lệ tương phản WCAG 2.x giữa hai màu #rrggbb.
CREATE FUNCTION platform.luminance(hex text) RETURNS double precision
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT sum(w * CASE WHEN c <= 0.04045 THEN c / 12.92
                      ELSE power((c + 0.055) / 1.055, 2.4) END)
  FROM (SELECT w, get_byte(decode(substr(hex, 2), 'hex'), i) / 255.0::double precision AS c
        FROM (VALUES (0, 0.2126), (1, 0.7152), (2, 0.0722)) AS k(i, w)) AS x
$$;
CREATE FUNCTION platform.contrast(a text, b text) RETURNS double precision
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT (greatest(platform.luminance(a), platform.luminance(b)) + 0.05)
       / (least(platform.luminance(a), platform.luminance(b)) + 0.05)
$$;

-- Nhận diện thương hiệu của trường, có phiên bản. Chỉ lưu giá trị, không lưu CSS.
CREATE TABLE platform.brand (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  version        integer NOT NULL UNIQUE CHECK (version > 0),
  status         text NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft','published','archived')),
  school_name    jsonb NOT NULL CHECK (school_name ? 'vi'),    -- {"vi": "...", "en": "..."}
  library_name   jsonb NOT NULL CHECK (library_name ? 'vi'),
  primary_color  text NOT NULL CHECK (primary_color ~ '^#[0-9a-f]{6}$'),
  accent_color   text NOT NULL CHECK (accent_color  ~ '^#[0-9a-f]{6}$'),
  heading_font   text NOT NULL DEFAULT 'serif'  CHECK (heading_font IN ('serif','sans')),
  corner         text NOT NULL DEFAULT 'square' CHECK (corner IN ('square','soft','round')),
  logo_key       text,                       -- khoá tệp trong bucket serving của trường
  favicon_key    text,
  hero_key       text,                       -- ảnh trang chủ; trống thì dùng tranh mặc định
  contact        jsonb NOT NULL DEFAULT '{}',-- địa chỉ, điện thoại, email ở chân trang
  created_by     uuid REFERENCES iam.person,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz,
  CHECK ((status = 'draft') = (published_at IS NULL)),
  -- Bản nháp được phép xấu; bản công bố phải đọc được (WCAG AA): chữ trắng trên
  -- màu chính, liên kết màu chính trên nền trắng, chữ đậm trên màu nhấn.
  CONSTRAINT brand_readable CHECK (status = 'draft' OR (
    platform.contrast(primary_color, '#ffffff') >= 4.5 AND
    platform.contrast(accent_color,  '#23181a') >= 4.5))
);
CREATE UNIQUE INDEX one_published_brand ON platform.brand ((true)) WHERE status = 'published';
CREATE UNIQUE INDEX one_draft_brand     ON platform.brand ((true)) WHERE status = 'draft';

-- Bản đã công bố chỉ được đổi trạng thái, để quay lại đúng bản cũ.
CREATE FUNCTION platform.freeze_brand() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.status = 'draft'
     OR to_jsonb(NEW) - 'status' - 'published_at' <> to_jsonb(OLD) - 'status' - 'published_at' THEN
    RAISE EXCEPTION 'published brand is read-only' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER brand_freeze BEFORE UPDATE OR DELETE ON platform.brand FOR EACH ROW
  WHEN (OLD.status <> 'draft') EXECUTE FUNCTION platform.freeze_brand();

CREATE TABLE platform.outbox (               -- ghi cùng giao dịch nghiệp vụ
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  type          text NOT NULL,               -- 'vn.edu.unilib.loan.created.v1'
  subject       text NOT NULL,
  data          jsonb NOT NULL,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz
);
CREATE INDEX outbox_pending ON platform.outbox (id) WHERE published_at IS NULL;

CREATE TABLE platform.inbox (                -- bên nhận khử trùng lặp
  consumer     text NOT NULL,
  event_id     uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);

CREATE TABLE platform.idempotency_key (      -- API ghi an toàn khi gọi lại
  client_id    text NOT NULL,
  key          text NOT NULL,
  request_hash bytea NOT NULL,
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, key)
);

CREATE TABLE platform.audit_log (
  id          uuid NOT NULL DEFAULT uuidv7(),
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid,
  actor_kind  text NOT NULL CHECK (actor_kind IN ('person','client','system')),
  action      text NOT NULL,                 -- 'access.policy.update'
  resource    text NOT NULL,
  ip          inet,
  detail      jsonb NOT NULL DEFAULT '{}',   -- không chứa nội dung đọc của bạn đọc
  PRIMARY KEY (at, id)
) PARTITION BY RANGE (at);
CREATE TABLE platform.audit_log_default PARTITION OF platform.audit_log DEFAULT;

-- Chỉ thêm: chặn sửa/xoá. Tài khoản ứng dụng không phải chủ sở hữu bảng nên
-- không tắt được trigger. Hết hạn lưu trữ thì gỡ cả phân vùng, không DELETE.
CREATE FUNCTION platform.reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER audit_append_only  BEFORE UPDATE OR DELETE ON platform.audit_log
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();
CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON circulation.ledger
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

COMMIT;
