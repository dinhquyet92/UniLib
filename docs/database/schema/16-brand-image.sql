-- Logo, biểu tượng trình duyệt, ảnh trang chủ (docs/09, mục 9.4). Tệp người dùng tải lên nằm ở 'source' cho tới khi
-- worker quét virus và vẽ lại trong container cách ly; chỉ bản vẽ lại ('image', PNG hoặc WebP) được phát ra ngoài.
-- platform.brand giữ mã ảnh ở logo_key, favicon_key, hero_key.
CREATE TABLE platform.brand_image (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id         uuid NOT NULL DEFAULT uuidv7(),
  kind       text NOT NULL CHECK (kind IN ('logo','favicon','hero')),
  state      text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','done','rejected')),
  problem    text,                                -- câu nói cho quản trị trường
  source     bytea CHECK (length(source) <= 5 * 1024 * 1024),
  image      bytea,
  media_type text CHECK (media_type IN ('image/png','image/webp')),
  attempts   integer NOT NULL DEFAULT 0,
  next_at    timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'done') = (image IS NOT NULL AND media_type IS NOT NULL)),
  CHECK ((state = 'queued') = (source IS NOT NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
CREATE INDEX ON platform.brand_image (tenant_id, next_at) WHERE state = 'queued';
