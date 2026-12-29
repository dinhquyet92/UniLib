-- Tài liệu số, tải tệp lên, nộp luận văn (docs/07, docs/13), chữ từng trang (docs/16).

CREATE SCHEMA repository;

CREATE TABLE repository.digital_object (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),     -- mã tệp cố định cho bên ngoài
  instance_id   uuid NOT NULL,
  label         text NOT NULL,               -- 'Toàn văn', 'Phụ lục', 'Dữ liệu'
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance
);
CREATE INDEX ON repository.digital_object (tenant_id, instance_id);

CREATE TABLE repository.file (               -- bất biến: sửa = thêm phiên bản mới
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  digital_object_id uuid NOT NULL,
  version           integer NOT NULL,
  role              text NOT NULL CHECK (role IN
                    ('original','reading','ocr_text','page_images','thumbnail','hls')),
  storage_key       text NOT NULL,
  media_type        text NOT NULL,
  byte_size         bigint NOT NULL CHECK (byte_size >= 0),
  sha256            bytea NOT NULL CHECK (octet_length(sha256) = 32),
  page_count        integer CHECK (page_count > 0),   -- NULL: tệp không chia trang
  has_text          boolean,                 -- false: bản quét chưa có lớp chữ; NULL: không rõ
  scan_status       text NOT NULL DEFAULT 'pending'
                    CHECK (scan_status IN ('pending','clean','infected','failed')),
  fixity_checked_at timestamptz,
  -- Kết quả kiểm toàn vẹn (docs/dac-ta/bao-quan-thong-ke.md, mục 3.1). Hai cột fixity_* không nằm trong danh sách cột của
  -- trigger touch_index (75-discovery.sql): kiểm định kỳ không được làm tài liệu thành "vừa sửa".
  fixity_state      text NOT NULL DEFAULT 'unchecked'
                    CHECK (fixity_state IN ('unchecked','ok','mismatch','missing','lost')),
  fixity_lease_until timestamptz,            -- worker đang kiểm (hoặc chờ kiểm lại) tới lúc này; hết hạn thì lượt khác làm
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, digital_object_id, version, role),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object,
  UNIQUE (tenant_id, storage_key)
);
CREATE INDEX ON repository.file (tenant_id, sha256);    -- phát hiện nộp trùng
CREATE INDEX file_fixity_due ON repository.file (tenant_id, fixity_checked_at NULLS FIRST) WHERE role IN ('original','reading');
-- Tệp cần kiểm lại gấp (thủ thư bấm "Kiểm lại", hoặc vừa nghi hỏng và chờ kiểm lần hai): đã từng kiểm mà fixity_checked_at bị xoá.
-- Rất ít dòng, nên việc tìm không phải quét cả đống tệp mới chưa kiểm.
CREATE INDEX file_fixity_urgent ON repository.file (tenant_id) WHERE fixity_checked_at IS NULL AND fixity_state <> 'unchecked';

-- Một lượt tải tệp lên, từ lúc nhận phần đầu tới lúc vào kho. Các phần nằm ở khu cách ly với
-- khoá '{id}/{số phần}'. Chỉ khi xong mới có dòng trong digital_object và file, nên tệp chưa quét
-- không bao giờ phát được. Worker giữ việc bằng lease: chết giữa chừng thì lượt khác làm lại.
CREATE TABLE repository.upload (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  instance_id       uuid NOT NULL,
  digital_object_id uuid NOT NULL DEFAULT uuidv7(),   -- tài liệu mới: mã sẽ dùng khi vào kho
  is_new            boolean NOT NULL,        -- false: phiên bản mới của tài liệu số đã có
  label             text,                    -- label và policy: chỉ cho tài liệu mới
  policy            jsonb,                   -- quyền đọc sẽ đặt; NULL = chưa cho ai đọc
  file_name         text NOT NULL,
  byte_size         bigint NOT NULL CHECK (byte_size > 0),
  part_size         integer NOT NULL CHECK (part_size > 0),
  received          integer NOT NULL DEFAULT 0,       -- số phần đã nhận, luôn liền nhau từ phần 1
  state             text NOT NULL DEFAULT 'receiving' CHECK (state IN
                    ('receiving','queued','scanning','storing',        -- đang làm
                     'done','rejected','infected','failed','cancelled')),
  problem           text,                    -- câu nói cho thủ thư
  version           integer,                 -- số phiên bản giữ chỗ từ khi bắt đầu cất vào kho
  attempts          integer NOT NULL DEFAULT 0,
  claim             uuid,                    -- lượt xử lý đang giữ việc
  next_at           timestamptz NOT NULL DEFAULT now(),  -- sớm nhất lúc này mới được (làm) lại
  cleaned_at        timestamptz,             -- đã xoá các phần ở khu cách ly
  created_by        uuid,                    -- NULL: lệnh ingest
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (is_new OR (label IS NULL AND policy IS NULL)),
  CHECK (NOT is_new OR label IS NOT NULL),
  CHECK (state NOT IN ('storing','done') OR version IS NOT NULL),
  UNIQUE (tenant_id, digital_object_id, version),     -- hai lượt không ghi chung một khoá tệp
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
CREATE INDEX ON repository.upload (tenant_id, instance_id);
CREATE INDEX upload_pending ON repository.upload (tenant_id, next_at)
  WHERE state IN ('queued','scanning','storing');

CREATE TABLE repository.submission (         -- nộp khoá luận, luận văn, bài báo
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  submitter_id  uuid NOT NULL,
  instance_id   uuid,                               -- có khi được duyệt
  collection_id uuid NOT NULL,
  metadata      jsonb NOT NULL,
  state         text NOT NULL DEFAULT 'draft' CHECK (state IN
                ('draft','submitted','advisor_review','library_review',
                 'changes_requested','approved','published','rejected')),
  licence_agreed_at timestamptz,
  version       integer NOT NULL DEFAULT 1,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (state = 'draft' OR licence_agreed_at IS NOT NULL),
  CHECK (state <> 'published' OR instance_id IS NOT NULL),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, submitter_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, collection_id) REFERENCES catalog.collection
);
CREATE INDEX ON repository.submission (tenant_id, state, updated_at);

-- Nộp và duyệt luận văn (docs/13).
-- Loại tài liệu nhận nộp. Trường khai lúc cài đặt; chưa có màn hình.
CREATE TABLE repository.submission_target (
  tenant_id        uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id               uuid NOT NULL DEFAULT uuidv7(),
  collection_id    uuid NOT NULL,             -- công bố xong thì vào bộ sưu tập này
  degree           text NOT NULL CHECK (degree IN ('bachelor','master','doctor')),
  label            jsonb NOT NULL,            -- {"vi": "Luận văn thạc sĩ"}
  open             boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, collection_id) REFERENCES catalog.collection
);

ALTER TABLE repository.submission
  ADD COLUMN target_id    uuid,
  ADD COLUMN advisor_id   uuid,
  ADD COLUMN access       jsonb,              -- quyền đọc thủ thư đặt khi duyệt, áp vào tài liệu số lúc công bố
  ADD COLUMN created_at   timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN submitted_at timestamptz,        -- lần nộp đầu: từ đây GVHD và thư viện mới thấy
  ADD COLUMN published_at timestamptz,
  ADD FOREIGN KEY (tenant_id, target_id) REFERENCES repository.submission_target,
  ADD FOREIGN KEY (tenant_id, advisor_id) REFERENCES iam.person,
  ADD CHECK (state = 'draft' OR submitted_at IS NOT NULL),
  ADD CHECK (state = 'draft' OR advisor_id IS NOT NULL),
  ADD CHECK (advisor_id IS DISTINCT FROM submitter_id),
  ADD CHECK (state NOT IN ('approved','published') OR access IS NOT NULL),
  ADD CHECK (state <> 'published' OR published_at IS NOT NULL);
CREATE UNIQUE INDEX one_submission_per_instance ON repository.submission (tenant_id, instance_id);
CREATE INDEX ON repository.submission (tenant_id, submitter_id);
CREATE INDEX ON repository.submission (tenant_id, advisor_id) WHERE advisor_id IS NOT NULL;

-- Đã công bố hoặc đã từ chối là xong: không quay lại trạng thái khác.
CREATE FUNCTION repository.submission_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state IN ('published','rejected') AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'submission % is final', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER submission_final BEFORE UPDATE OF state ON repository.submission
  FOR EACH ROW EXECUTE FUNCTION repository.submission_final();

-- Lịch sử duyệt. Chỉ thêm, không sửa, không xoá.
CREATE TABLE repository.submission_event (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  submission_id uuid NOT NULL,
  actor_id      uuid NOT NULL,
  from_state    text NOT NULL,
  to_state      text NOT NULL,
  note          text CHECK (length(note) <= 4000),
  at            timestamptz NOT NULL DEFAULT now(),
  CHECK (to_state NOT IN ('changes_requested','rejected') OR length(trim(note)) > 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, submission_id) REFERENCES repository.submission,
  FOREIGN KEY (tenant_id, actor_id) REFERENCES iam.person
);
CREATE INDEX ON repository.submission_event (tenant_id, submission_id, at);
CREATE TRIGGER submission_event_append_only BEFORE UPDATE OR DELETE ON repository.submission_event
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

-- Biểu ghi của bản nộp chỉ được công khai khi bản nộp đã được thư viện duyệt, kể cả từ màn hình biên mục.
CREATE FUNCTION repository.guard_submission_publish() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM repository.submission s
              WHERE s.tenant_id = NEW.tenant_id AND s.instance_id = NEW.id
                AND s.state NOT IN ('approved','published')) THEN
    RAISE EXCEPTION 'instance % belongs to a submission not yet approved', NEW.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_submission_publish BEFORE UPDATE OF visibility ON catalog.instance
  FOR EACH ROW WHEN (NEW.visibility = 'public' AND OLD.visibility <> 'public')
  EXECUTE FUNCTION repository.guard_submission_publish();

-- Toàn văn (docs/16).
-- Kết quả của bộ xử lý cách ly cho bản đọc: {"removed": {"javascript": 1, ...}, "ocr": {"tried": 12,
-- "recognised": 11, "skipped": 0, "engine": "..."}, "ocrProblem": null}. NULL: tệp vào kho khi chưa có bộ xử lý.
ALTER TABLE repository.file ADD COLUMN processing jsonb;

-- Chữ từng trang của bản đọc mới nhất mỗi tài liệu số, có sẵn trong PDF hoặc do OCR. Nguồn để dựng
-- chỉ mục trang và đoạn trích; OpenSearch chỉ trả về mã. Có phiên bản mới thì chữ của bản cũ bị xoá.
CREATE TABLE repository.page_text (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  file_id   uuid NOT NULL,
  page      integer NOT NULL CHECK (page > 0),
  body      text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  PRIMARY KEY (tenant_id, file_id, page),
  FOREIGN KEY (tenant_id, file_id) REFERENCES repository.file ON DELETE CASCADE
);

-- Bản dựng trang của bản đọc (docs/dac-ta/bao-ve-noi-dung.md). Là tệp role 'page_images' trong repository.file, cùng
-- tài liệu số và phiên bản với bản 'reading'. file.processing = {"render": {...}, "outline": [{"title","page","children"}]}.
-- Mỗi trang là một khối ảnh WebP mã hoá AES-256-GCM ở bucket serving; ảnh chỉ giải mã được ở media-gateway.
CREATE TABLE repository.page_image (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  file_id   uuid NOT NULL,                     -- tệp role 'page_images'
  page      integer NOT NULL CHECK (page > 0),
  width     integer NOT NULL CHECK (width > 0),
  height    integer NOT NULL CHECK (height > 0),
  byte_size integer NOT NULL CHECK (byte_size > 0),   -- khối đã mã hoá
  PRIMARY KEY (tenant_id, file_id, page),
  FOREIGN KEY (tenant_id, file_id) REFERENCES repository.file ON DELETE CASCADE
);

-- Khoá dữ liệu (DEK) của một tệp page_images, đã bọc bằng khoá bọc (KEK) nằm ngoài CSDL, chỉ worker và media-gateway có.
-- Có dòng này mà không có KEK thì không mở được gì. revoked_at khác NULL (hoặc xoá dòng): ngừng phát ngay, dù khối còn trong kho.
CREATE TABLE repository.file_key (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  file_id     uuid NOT NULL,
  kek_version integer NOT NULL CHECK (kek_version > 0),
  nonce       bytea NOT NULL CHECK (octet_length(nonce) = 12),
  wrapped     bytea NOT NULL CHECK (octet_length(wrapped) = 48),   -- 32 byte khoá + 16 byte tag
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  PRIMARY KEY (tenant_id, file_id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES repository.file ON DELETE CASCADE
);
