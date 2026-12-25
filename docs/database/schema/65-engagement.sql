-- Dữ liệu riêng tư của bạn đọc: ghi chú, trang đang đọc. Bảng ở đây tự tạo policy cho phép, nên chỉ chủ nhân thấy.

CREATE SCHEMA engagement;

CREATE TABLE engagement.annotation (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  person_id         uuid NOT NULL,
  digital_object_id uuid NOT NULL,
  target            jsonb NOT NULL,          -- W3C Web Annotation selector
  body              text CHECK (length(body) <= 4000),
  shared_section_id uuid,                    -- NULL = riêng tư
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, shared_section_id) REFERENCES course.section ON DELETE SET NULL (shared_section_id)
);
CREATE INDEX ON engagement.annotation (tenant_id, person_id, digital_object_id);

-- Hàng rào cuối: kể cả khi code quên điều kiện WHERE, CSDL không trả ghi chú người khác.
CREATE POLICY owner_only ON engagement.annotation
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);
CREATE POLICY shared_read ON engagement.annotation FOR SELECT
  USING (shared_section_id = ANY (
    string_to_array(nullif(current_setting('app.section_ids', true), ''), ',')::uuid[]));

-- Trang đang đọc dở, để mở tiếp ở thiết bị khác.
CREATE TABLE engagement.reading_position (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_id         uuid NOT NULL,
  digital_object_id uuid NOT NULL,
  page              integer NOT NULL CHECK (page > 0),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, person_id, digital_object_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object ON DELETE CASCADE
);
CREATE POLICY owner_only ON engagement.reading_position
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);

-- Tủ sách: tài liệu bạn đọc lưu lại. Không chia sẻ.
CREATE TABLE engagement.shelf (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  person_id   uuid NOT NULL,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, id, person_id),
  UNIQUE (tenant_id, person_id, name),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);
CREATE POLICY owner_only ON engagement.shelf
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);

CREATE TABLE engagement.shelf_item (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  shelf_id    uuid NOT NULL,
  person_id   uuid NOT NULL,                 -- lặp lại chủ tủ để RLS không phải tra bảng khác
  instance_id uuid NOT NULL,
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, shelf_id, instance_id),
  FOREIGN KEY (tenant_id, shelf_id, person_id) REFERENCES engagement.shelf (tenant_id, id, person_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE
);
CREATE POLICY owner_only ON engagement.shelf_item
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);
