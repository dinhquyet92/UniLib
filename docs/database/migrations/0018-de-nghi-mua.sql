-- Đề nghị mua của bạn đọc (docs/dac-ta/serials-bo-sung.md). Chỉ thêm bảng, hàm mới; bản cũ chạy như không có gì.
CREATE TABLE acquisition.person_suggestion (  -- đề nghị mua của bạn đọc và giảng viên
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  person_id    uuid NOT NULL,
  request_key  text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 128),
  kind         text NOT NULL CHECK (kind IN ('book','journal','database','other')),
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  author       text CHECK (length(author) <= 300),
  publisher    text CHECK (length(publisher) <= 300),
  published_year smallint CHECK (published_year BETWEEN 1000 AND 2200),
  identifier   text CHECK (length(identifier) <= 20),           -- ISBN hoặc ISSN đã chuẩn hoá
  url          text CHECK (length(url) <= 500),
  reason       text CHECK (length(reason) <= 500),              -- lời của bạn đọc, dữ liệu cá nhân
  unit_code    text,
  need_copies  boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','reviewing','accepted','declined','duplicate','withdrawn')),
  decided_by   uuid,
  decided_at   timestamptz,
  decline_reason text CHECK (length(decline_reason) BETWEEN 1 AND 500),
  request_id   uuid,                           -- đề nghị mua được tạo khi chấp nhận
  instance_id  uuid,                           -- biểu ghi đã có khi trùng
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, person_id, request_key),
  CHECK ((status IN ('accepted','declined','duplicate')) = (decided_at IS NOT NULL)),
  CHECK (status <> 'declined' OR decline_reason IS NOT NULL),
  CHECK (status <> 'accepted' OR request_id IS NOT NULL),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, decided_by) REFERENCES iam.person ON DELETE SET NULL (decided_by),
  FOREIGN KEY (tenant_id, unit_code) REFERENCES iam.org_unit,
  FOREIGN KEY (tenant_id, request_id) REFERENCES acquisition.request ON DELETE SET NULL (request_id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE SET NULL (instance_id)
);
CREATE INDEX ON acquisition.person_suggestion (tenant_id, person_id, created_at);
CREATE INDEX ON acquisition.person_suggestion (tenant_id, status, created_at);
CREATE INDEX ON acquisition.person_suggestion (tenant_id, identifier) WHERE identifier IS NOT NULL;

-- Lý do và nhan đề bạn đọc viết là dữ liệu cá nhân: chỉ chính người đó và người giữ vai trò acquisitions còn hiệu lực đọc, ghi.
CREATE POLICY owner_only ON acquisition.person_suggestion
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);
CREATE POLICY acquisitions_staff ON acquisition.person_suggestion
  USING (EXISTS (SELECT FROM iam.role_grant g
                  WHERE g.tenant_id = person_suggestion.tenant_id AND g.role = 'acquisitions'
                    AND g.person_id = nullif(current_setting('app.person_id', true), '')::uuid
                    AND (g.expires_at IS NULL OR g.expires_at > now())));
