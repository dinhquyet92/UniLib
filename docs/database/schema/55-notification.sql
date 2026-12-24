-- Thông báo cho bạn đọc (docs/dac-ta/notification.md).

CREATE SCHEMA notification;

-- Mẫu thư trường đã sửa. Không có dòng thì dùng mẫu gốc trong mã.
CREATE TABLE notification.template (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  key        text NOT NULL,
  lang       text NOT NULL CHECK (lang IN ('vi','en')),
  subject    text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200 AND subject !~ '[\r\n]'),
  body       text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key, lang),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Lựa chọn của bạn đọc. Không có dòng thì theo mặc định trong mã.
CREATE TABLE notification.preference (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_id  uuid NOT NULL,
  email      boolean NOT NULL DEFAULT true,
  lang       text NOT NULL DEFAULT 'vi' CHECK (lang IN ('vi','en')),
  quiet_from time,                            -- cả hai trống: lúc nào cũng gửi
  quiet_to   time,
  PRIMARY KEY (tenant_id, person_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  CHECK ((quiet_from IS NULL) = (quiet_to IS NULL) AND quiet_from <> quiet_to)
);

-- Giờ này có nằm trong khoảng yên lặng không; khoảng được phép qua nửa đêm.
CREATE FUNCTION notification.quiet_at(at time, quiet_from time, quiet_to time) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN quiet_from IS NULL THEN false
              WHEN quiet_from < quiet_to THEN at >= quiet_from AND at < quiet_to
              ELSE at >= quiet_from OR at < quiet_to END
$$;

-- Hàng chờ và kết quả gửi. Không chép địa chỉ email vào đây: đọc từ hồ sơ lúc gửi.
CREATE TABLE notification.message (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id              uuid NOT NULL DEFAULT uuidv7(),
  person_id       uuid NOT NULL,
  template        text NOT NULL,
  data            jsonb NOT NULL DEFAULT '{}',        -- không có nhan đề
  ref             text,                               -- đối tượng, 'loans/<mã>': để huỷ khi không còn đúng
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','sending','sent','failed','skipped')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(), -- sending: quá giờ này là worker đã chết, gửi lại
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  CHECK ((status IN ('sent','failed','skipped')) = (finished_at IS NOT NULL))
);
CREATE INDEX message_waiting ON notification.message (tenant_id, person_id, template) WHERE status IN ('queued','sending');
CREATE INDEX message_ref     ON notification.message (tenant_id, ref) WHERE status = 'queued';
CREATE INDEX message_created ON notification.message (tenant_id, created_at);
