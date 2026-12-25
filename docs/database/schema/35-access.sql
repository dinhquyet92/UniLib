-- Quyền đọc tài liệu số: giấy phép, chính sách, mượn số, phiên đọc.

CREATE SCHEMA access;

CREATE TABLE access.licence (                -- căn cứ pháp lý để phục vụ tài liệu
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  name              text NOT NULL,
  basis             text NOT NULL CHECK (basis IN
                    ('open_licence','public_domain','author_grant',
                     'publisher_contract','statutory_exception')),
  document_ref      text,                    -- số hợp đồng / tệp thoả thuận
  allow_download    boolean NOT NULL DEFAULT false,
  allow_print       boolean NOT NULL DEFAULT false,
  allow_ai          boolean NOT NULL DEFAULT false,  -- có được đưa vào chỉ mục AI
  concurrent_limit  integer CHECK (concurrent_limit > 0),  -- NULL = không giới hạn
  valid             daterange NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE access.policy (                 -- mặc định từ chối: không có dòng = không đọc
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  digital_object_id uuid NOT NULL,
  licence_id        uuid NOT NULL,
  level             text NOT NULL CHECK (level IN
                    ('open','authenticated','read_online','controlled_loan','closed')),
  affiliations      text[],                  -- NULL = mọi nhóm đã đăng nhập
  course_ids        uuid[],                  -- NULL = không giới hạn theo học phần
  onsite_only       boolean NOT NULL DEFAULT false,
  embargo_until     date,
  version           integer NOT NULL DEFAULT 1,       -- khoá lạc quan, như instance
  UNIQUE (tenant_id, digital_object_id),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object,
  FOREIGN KEY (tenant_id, licence_id) REFERENCES access.licence
);

CREATE TABLE access.digital_loan (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  licence_id        uuid NOT NULL,
  digital_object_id uuid NOT NULL,
  person_id         uuid NOT NULL,
  starts_at         timestamptz NOT NULL DEFAULT now(),
  due_at            timestamptz NOT NULL,
  ended_at          timestamptz,             -- trả sớm hoặc hết hạn (worker đóng)
  lcp_licence_id    text,                    -- khi cấp bản đọc ngoại tuyến
  CHECK (due_at > starts_at),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, licence_id) REFERENCES access.licence,
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  UNIQUE (tenant_id, lcp_licence_id)
);
CREATE UNIQUE INDEX one_open_digital_loan
  ON access.digital_loan (tenant_id, digital_object_id, person_id) WHERE ended_at IS NULL;
CREATE INDEX open_loans_by_object
  ON access.digital_loan (tenant_id, digital_object_id, due_at) WHERE ended_at IS NULL;

-- Ngày theo giờ Việt Nam, để embargo và giấy phép đổi ngày cùng lúc với ứng dụng dù máy chủ
-- CSDL chạy giờ UTC.
CREATE FUNCTION access.today() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
$$;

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
     AND (p.embargo_until IS NULL OR p.embargo_until <= access.today())
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_lendable' USING ERRCODE = 'P0001';
  END IF;

  SELECT l.concurrent_limit INTO v_limit
    FROM access.licence l
   WHERE l.id = v_licence AND l.valid @> access.today();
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

-- Một lần mở trình đọc. Vé đọc chỉ lưu băm; mỗi lần gia hạn thay vé mới. Vé chỉ dùng được
-- ở trình duyệt đã mở nó đầu tiên (device_hash). Đây là lịch sử đọc: xoá sau 30 ngày.
CREATE TABLE access.read_session (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  digital_object_id uuid NOT NULL,
  file_id           uuid NOT NULL,           -- ghim đúng tệp, có phiên bản mới cũng không lẫn trang
  person_id         uuid,                    -- NULL = khách đọc tài liệu mở
  onsite            boolean NOT NULL,        -- lúc cấp vé đang ở trong mạng thư viện
  ticket_hash       bytea NOT NULL CHECK (octet_length(ticket_hash) = 32),
  ticket_expires_at timestamptz NOT NULL,
  device_hash       bytea CHECK (octet_length(device_hash) = 32),
  started_at        timestamptz NOT NULL DEFAULT now(),
  closed_at         timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  UNIQUE (tenant_id, ticket_hash)
);
CREATE INDEX ON access.read_session (tenant_id, person_id, digital_object_id) WHERE closed_at IS NULL;
CREATE INDEX ON access.read_session (tenant_id, started_at);

-- Số trang đã phát cho từng người, gộp theo 10 phút, để giới hạn nhịp đọc. Xoá sau một ngày.
CREATE TABLE access.read_usage (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_id         uuid NOT NULL,
  digital_object_id uuid NOT NULL,
  slot              timestamptz NOT NULL,
  pages             double precision NOT NULL,
  PRIMARY KEY (tenant_id, person_id, digital_object_id, slot),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);

-- Thủ thư bấm "Đọc thử" bản nộp đang chờ duyệt ở ứng dụng quản trị (docs/13): được đọc ở cổng bạn đọc trong vài giờ.
-- Người hướng dẫn không cần dòng này.
CREATE TABLE access.review_grant (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_id   uuid NOT NULL,
  instance_id uuid NOT NULL,
  expires_at  timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, person_id, instance_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE
);

-- Tài liệu số nào đọc online được, trong khoảng ngày nào. security_invoker: view chạy bằng
-- quyền người gọi nên vẫn qua RLS; thiếu tuỳ chọn này là thấy dữ liệu của mọi trường.
CREATE VIEW access.online_object WITH (security_invoker = true) AS
  SELECT o.tenant_id, o.instance_id, o.id AS digital_object_id, o.label,
         CASE WHEN p.level = 'controlled_loan' OR p.onsite_only
                OR p.affiliations IS NOT NULL OR p.course_ids IS NOT NULL THEN 'restricted'
              WHEN p.level = 'open' THEN 'open'
              ELSE 'signed_in' END AS access,
         l.valid * daterange(p.embargo_until, NULL) AS ready
    FROM repository.digital_object o
    JOIN access.policy  p ON (p.tenant_id, p.digital_object_id) = (o.tenant_id, o.id)
    JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
   WHERE p.level <> 'closed'
     AND NOT isempty(l.valid * daterange(p.embargo_until, NULL))
     AND EXISTS (SELECT FROM repository.file f
                  WHERE (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id)
                    AND f.role IN ('reading','hls') AND f.scan_status = 'clean');
