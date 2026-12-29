-- Hạ tầng dùng chung: nhận diện trường, sự kiện, cờ tính năng, nhật ký kiểm toán. Đứng trước các module nghiệp vụ vì sổ chỉ thêm của
-- module nào cũng dùng platform.reject_change().

CREATE SCHEMA platform;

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
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  version        integer NOT NULL CHECK (version > 0),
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
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz,
  CHECK ((status = 'draft') = (published_at IS NULL)),
  -- Bản nháp được phép xấu; bản công bố phải đọc được (WCAG AA): chữ trắng trên
  -- màu chính, liên kết màu chính trên nền trắng, chữ đậm trên màu nhấn.
  CONSTRAINT brand_readable CHECK (status = 'draft' OR (
    platform.contrast(primary_color, '#ffffff') >= 4.5 AND
    platform.contrast(accent_color,  '#23181a') >= 4.5)),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, version),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
CREATE UNIQUE INDEX one_published_brand ON platform.brand (tenant_id) WHERE status = 'published';
CREATE UNIQUE INDEX one_draft_brand     ON platform.brand (tenant_id) WHERE status = 'draft';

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

-- Sự kiện nghiệp vụ, ghi cùng giao dịch với thay đổi. Worker đọc ra rồi giao cho các consumer (docs/dac-ta/events.md).
CREATE TABLE platform.outbox (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id              uuid NOT NULL DEFAULT uuidv7(),
  type            text NOT NULL               -- 'vn.edu.unilib.loan.created.v1'; sai dạng thì không consumer nào khớp
                  CHECK (type ~ '^vn\.edu\.unilib\.[a-z_]+\.[a-z_]+\.v[1-9][0-9]*$'),
  subject         text NOT NULL,
  data            jsonb NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  attempts        integer NOT NULL DEFAULT 0, -- số lần worker đã nhận sự kiện này để giao
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  published_at    timestamptz,                -- mọi consumer đã xử lý xong
  failed_at       timestamptz,                -- thử đủ số lần vẫn lỗi, chờ người xem
  PRIMARY KEY (tenant_id, id),
  CHECK (published_at IS NULL OR failed_at IS NULL)
);
CREATE INDEX outbox_pending ON platform.outbox (tenant_id, next_attempt_at, id)
  WHERE published_at IS NULL AND failed_at IS NULL;

-- Consumer nào đã xử lý sự kiện nào, ghi cùng giao dịch xử lý để giao lại không làm hai lần.
CREATE TABLE platform.inbox (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  event_id     uuid NOT NULL,
  consumer     text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, event_id, consumer)
);

-- Cờ tính năng theo trường. Không có dòng là tắt.
CREATE TABLE platform.feature (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  enabled    boolean NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Hệ thống ngoài nhận sự kiện (docs/dac-ta/events.md, mục 4). Không có khoá ký ở đây: khoá suy ra từ khoá gốc trong kho bí mật.
CREATE TABLE platform.webhook_endpoint (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id              uuid NOT NULL DEFAULT uuidv7(),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  url             text NOT NULL CHECK (url ~ '^https?://' AND length(url) <= 500),
  types           text[] NOT NULL CHECK (cardinality(types) > 0 AND array_position(types, NULL) IS NULL),
  enabled         boolean NOT NULL DEFAULT true,
  key_version     integer NOT NULL DEFAULT 1 CHECK (key_version > 0),
  old_key_until   timestamptz,                -- tới lúc này vẫn ký thêm bằng khoá trước đó
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);

-- Một sự kiện gửi cho một nơi nhận. Nội dung đọc từ outbox lúc gửi, nên xoá sự kiện là xoá luôn, không còn bản chép nào.
CREATE TABLE platform.webhook_delivery (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  event_id        uuid NOT NULL,
  endpoint_id     uuid NOT NULL,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  last_error      text,
  finished_at     timestamptz,
  PRIMARY KEY (tenant_id, event_id, endpoint_id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES platform.outbox ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, endpoint_id) REFERENCES platform.webhook_endpoint ON DELETE CASCADE,
  CHECK ((status = 'queued') = (finished_at IS NULL))
);
CREATE INDEX webhook_pending ON platform.webhook_delivery (tenant_id, next_attempt_at) WHERE status = 'queued';
CREATE INDEX ON platform.webhook_delivery (tenant_id, endpoint_id, status);

CREATE TABLE platform.idempotency_key (      -- API ghi an toàn khi gọi lại
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  client_id    text NOT NULL,
  key          text NOT NULL,
  request_hash bytea NOT NULL,
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, client_id, key)
);

CREATE TABLE platform.audit_log (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid,
  actor_kind  text NOT NULL CHECK (actor_kind IN ('person','client','system')),
  action      text NOT NULL,                 -- 'access.policy.update'
  resource    text NOT NULL,
  ip          inet,
  detail      jsonb NOT NULL DEFAULT '{}',   -- không chứa nội dung đọc của bạn đọc
  PRIMARY KEY (tenant_id, at, id)
) PARTITION BY RANGE (at);
CREATE INDEX ON platform.audit_log (tenant_id, resource, at);  -- "ai đã sửa biểu ghi này"
CREATE INDEX ON platform.audit_log (tenant_id, action, at DESC);    -- màn hình nhật ký: lọc theo hành động
CREATE INDEX ON platform.audit_log (tenant_id, actor_id, at DESC);  -- lọc theo chủ thể
-- Không có phân vùng DEFAULT: dòng nằm trong DEFAULT sẽ chặn việc gắn phân vùng theo tháng
-- chồng lên khoảng đó. Phân vùng theo tháng do platform.ensure_audit_partitions() tạo (xem dưới).

-- Chỉ thêm: chặn sửa/xoá. Tài khoản ứng dụng không phải chủ sở hữu bảng nên
-- không tắt được trigger. Hết hạn lưu trữ thì gỡ cả phân vùng, không DELETE (xem drop_expired_audit_partitions).
CREATE FUNCTION platform.reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER audit_append_only  BEFORE UPDATE OR DELETE ON platform.audit_log
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

-- Nhật ký kiểm toán không có phân vùng DEFAULT, nên hết phân vùng là mọi thao tác có ghi nhật ký
-- đều lỗi. Trả về số tháng SAU tháng này đã có phân vùng liền nhau (tính tới 12); -1: tháng này cũng thiếu.
CREATE FUNCTION platform.audit_months_ahead() RETURNS integer
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(min(i), 13) - 1 FROM generate_series(0, 12) i
   WHERE NOT EXISTS (
     SELECT FROM pg_catalog.pg_inherits h JOIN pg_catalog.pg_class c ON c.oid = h.inhrelid
      WHERE h.inhparent = 'platform.audit_log'::regclass AND c.relname = 'audit_log_' ||
            to_char(date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => i), 'YYYYMM'))
$$;

-- Tạo phân vùng cho tháng này và 3 tháng tới, trả về audit_months_ahead(). Worker gọi lúc khởi động và
-- định kỳ. Chạy bằng quyền chủ sở hữu vì tài khoản của worker không tạo được bảng, nên cố ý không có
-- tham số: người gọi không chọn được tên bảng, khoảng thời gian hay số lượng.
--   * Ranh giới tháng luôn theo giờ UTC, không theo múi giờ của kết nối. Theo kết nối thì hai lần gọi
--     từ hai múi giờ cho khoảng chồng nhau (lỗi) hoặc hở vài giờ (không ghi được nhật ký).
--   * ATTACH chỉ khoá nhẹ bảng cha: thao tác đang ghi nhật ký không phải chờ. PARTITION OF thì khoá hẳn.
--   * Đủ phân vùng rồi thì không khoá gì. Hai worker gọi cùng lúc thì lần lượt; chờ quá 3 giây thì
--     báo lỗi để lần sau thử lại, không bắt ai chờ theo.
-- Hết hạn lưu trữ thì gỡ cả phân vùng, không DELETE (platform.drop_expired_audit_partitions(), dưới).
CREATE FUNCTION platform.ensure_audit_partitions() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '3s' AS $$
DECLARE this_month timestamp := date_trunc('month', now() AT TIME ZONE 'UTC'); m timestamp; part text;
BEGIN
  IF platform.audit_months_ahead() >= 3 THEN RETURN platform.audit_months_ahead(); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform.audit_log', 0));
  FOR i IN 0..3 LOOP
    m := this_month + make_interval(months => i);
    part := format('platform.%I', 'audit_log_' || to_char(m, 'YYYYMM'));
    CONTINUE WHEN EXISTS (SELECT FROM pg_catalog.pg_inherits
                           WHERE inhparent = 'platform.audit_log'::regclass AND inhrelid = to_regclass(part));
    EXECUTE format('CREATE TABLE %s (LIKE platform.audit_log INCLUDING ALL)', part);
    PERFORM tenancy.protect(part::regclass);           -- bảo vệ trước khi có dòng nào
    EXECUTE format('ALTER TABLE platform.audit_log ATTACH PARTITION %s FOR VALUES FROM (%L) TO (%L)', part,
                   to_char(m, 'YYYY-MM-DD "00:00+00"'), to_char(m + interval '1 month', 'YYYY-MM-DD "00:00+00"'));
  END LOOP;
  RETURN platform.audit_months_ahead();
END $$;

-- Gỡ phân vùng đã quá hạn lưu trữ 24 tháng (docs/03, mục 3.4), trả về số phân vùng đã gỡ. Worker gọi
-- cùng lúc với hàm trên. Cố ý không có tham số, cùng lý do: người gọi không chọn được bảng hay thời hạn.
--   * Chỉ gỡ phân vùng có cả tháng nằm trước mốc "đầu tháng này theo giờ UTC lùi 24 tháng", nên luôn còn
--     đủ 24 tháng trọn vẹn cộng tháng đang chạy. Kiểm cả tên lẫn ranh giới thật của phân vùng.
--   * DROP một phân vùng phải khoá hẳn bảng cha. Lúc chờ khoá, thao tác ghi nhật ký mới cũng phải chờ theo,
--     nên chỉ chờ tối đa 1 giây rồi báo lỗi để lần sau thử lại. Không có gì để gỡ thì không khoá gì.
--   * DROP chứ không DELETE: trigger chỉ thêm vẫn chặn mọi lệnh xoá từng dòng.
CREATE FUNCTION platform.drop_expired_audit_partitions() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '1s' AS $$
DECLARE
  keep_from timestamptz := (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '24 months') AT TIME ZONE 'UTC';
  part regclass; n integer := 0;
BEGIN
  FOR part IN
    SELECT c.oid::regclass FROM pg_catalog.pg_inherits h
      JOIN pg_catalog.pg_class c ON c.oid = h.inhrelid
      JOIN pg_catalog.pg_namespace s ON s.oid = c.relnamespace
     WHERE h.inhparent = 'platform.audit_log'::regclass AND s.nspname = 'platform'
       AND c.relname ~ '^audit_log_[0-9]{6}$'
       AND to_timestamp(substr(c.relname, 11), 'YYYYMM')::timestamp AT TIME ZONE 'UTC' < keep_from
       AND (regexp_match(pg_catalog.pg_get_expr(c.relpartbound, c.oid), 'TO \(''([^'']+)''\)'))[1]::timestamptz <= keep_from
     ORDER BY c.relname
  LOOP
    IF n = 0 THEN PERFORM pg_advisory_xact_lock(hashtextextended('platform.audit_log', 0)); END IF;
    EXECUTE format('DROP TABLE %s', part);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
