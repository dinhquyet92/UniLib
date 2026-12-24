-- Biểu ghi, bản in, bộ sưu tập, tên kiểm soát.

CREATE SCHEMA catalog;

CREATE TABLE catalog.work (                  -- tác phẩm trừu tượng, gom các ấn bản
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  title       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE catalog.instance (              -- ấn bản cụ thể: thứ người dùng tìm thấy
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  work_id        uuid,
  kind           text NOT NULL CHECK (kind IN
                 ('book','textbook','thesis','article','journal','dataset',
                  'audio','video','map','learning_object','learning_resource','other')),
  title          text NOT NULL,
  subtitle       text,
  language       text NOT NULL DEFAULT 'vi',
  publisher      text,
  published_year smallint CHECK (published_year BETWEEN 1000 AND 2200),
  abstract       jsonb,                      -- song ngữ
  marc           jsonb,                      -- MARC21 dạng JSON, giữ nguyên không mất mát
  import_id      uuid,                       -- lần nhập tệp MARC đã tạo ra biểu ghi này
  import_key     bytea,                      -- băm biểu ghi gốc: nhập lại cùng tệp không sinh bản trùng
  title_key      text COLLATE "C",           -- nhan đề rút gọn để dò trùng, trigger tự ghi
  title_tail     text COLLATE "C",           -- title_key viết ngược, dò khi phần đầu khác nhau
  extra          jsonb NOT NULL DEFAULT '{}',
  visibility     text NOT NULL DEFAULT 'staff'   -- công bố là hành động chủ động
                 CHECK (visibility IN ('public','staff','withdrawn')),
  first_public_at timestamptz,               -- từng công bố thì khi gỡ phải báo "đã xoá"
  version        integer NOT NULL DEFAULT 1, -- khoá lạc quan khi nhiều người biên mục
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (visibility <> 'public' OR first_public_at IS NOT NULL),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, work_id) REFERENCES catalog.work
);
CREATE INDEX ON catalog.instance (tenant_id, work_id);
CREATE INDEX instance_harvest ON catalog.instance (tenant_id, updated_at, id)  -- OAI-PMH
  WHERE first_public_at IS NOT NULL;
CREATE INDEX instance_newest ON catalog.instance (tenant_id, first_public_at DESC, id DESC)
  WHERE visibility = 'public';               -- LMS bấm Tìm với ô trống

CREATE INDEX instance_recent ON catalog.instance (tenant_id, updated_at DESC, id DESC);
CREATE INDEX ON catalog.instance (tenant_id, title_key);
CREATE INDEX ON catalog.instance (tenant_id, title_tail);
CREATE UNIQUE INDEX one_instance_per_import ON catalog.instance (tenant_id, import_key);

-- Bỏ dấu, dấu câu và chữ hoa: hai cách ghi một nhan đề ra cùng một khoá.
CREATE FUNCTION catalog.title_key(p_title text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT left(trim(regexp_replace(
    lower(public.unaccent(normalize(p_title, NFC))), '[^[:alnum:]]+', ' ', 'g')), 200)
$$;
CREATE FUNCTION catalog.set_title_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.title_key  := catalog.title_key(NEW.title);
  NEW.title_tail := reverse(NEW.title_key);
  RETURN NEW;
END $$;
CREATE TRIGGER title_key BEFORE INSERT OR UPDATE OF title, title_key, title_tail ON catalog.instance
  FOR EACH ROW EXECUTE FUNCTION catalog.set_title_key();

CREATE TABLE catalog.marc_import (           -- mỗi lần nhập một tệp MARC, để hoàn tác theo lô
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  file_name   text NOT NULL,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  undone_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
ALTER TABLE catalog.instance ADD FOREIGN KEY (tenant_id, import_id) REFERENCES catalog.marc_import;
CREATE INDEX ON catalog.instance (tenant_id, import_id);

CREATE TABLE catalog.collection (            -- bộ sưu tập: "scope" của REST, "set" của OAI
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id        uuid NOT NULL DEFAULT uuidv7(),
  parent_id uuid,
  code      text NOT NULL,
  name      jsonb NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES catalog.collection,
  UNIQUE (tenant_id, code)
);
CREATE TABLE catalog.instance_collection (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  instance_id   uuid NOT NULL,
  collection_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, instance_id, collection_id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, collection_id) REFERENCES catalog.collection
);
CREATE INDEX ON catalog.instance_collection (tenant_id, collection_id);

CREATE TABLE catalog.identifier (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  instance_id uuid NOT NULL,
  scheme      text NOT NULL CHECK (scheme IN
              ('isbn','issn','doi','handle','oclc','local')),
  value       text NOT NULL,                 -- đã chuẩn hoá (ISBN-13 bỏ gạch)
  PRIMARY KEY (tenant_id, scheme, value, instance_id),   -- ISBN thực tế có thể bị in trùng
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE
);
CREATE INDEX ON catalog.identifier (tenant_id, instance_id);
CREATE UNIQUE INDEX one_target_per_handle     -- liên kết cố định chỉ trỏ một nơi
  ON catalog.identifier (tenant_id, value) WHERE scheme = 'handle';
CREATE UNIQUE INDEX one_handle_per_instance   -- và mỗi tài liệu giữ mãi một liên kết
  ON catalog.identifier (tenant_id, instance_id) WHERE scheme = 'handle';
CREATE TABLE catalog.handle_counter (        -- mỗi trường một dãy số, không dùng lại
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  last_value  bigint NOT NULL,
  PRIMARY KEY (tenant_id)
);
-- Giữ khoá dòng đếm của trường đến hết giao dịch gọi nó: gọi trong giao dịch ngắn riêng,
-- không gọi giữa một lô nhập dài, nếu không mọi lần cấp handle khác của trường sẽ chờ.
CREATE FUNCTION catalog.next_handle_suffix() RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO catalog.handle_counter AS c (last_value) VALUES (1)
  ON CONFLICT (tenant_id) DO UPDATE SET last_value = c.last_value + 1
  RETURNING last_value
$$;

CREATE TABLE catalog.authority (             -- tên tác giả, đề mục đã kiểm soát
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id        uuid NOT NULL DEFAULT uuidv7(),
  kind      text NOT NULL CHECK (kind IN ('person','organization','subject')),
  label     text NOT NULL,
  variants  text[] NOT NULL DEFAULT '{}',
  uri       text,                            -- ORCID, ROR, LCSH...
  person_id uuid,                            -- tác giả là người trong trường
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, uri),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person
);

CREATE INDEX ON catalog.authority (tenant_id, kind, label);

CREATE TABLE catalog.contribution (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  instance_id  uuid NOT NULL,
  position     smallint NOT NULL,
  authority_id uuid,
  display_name text NOT NULL,
  role         text NOT NULL DEFAULT 'author',  -- author, advisor, editor, translator
  PRIMARY KEY (tenant_id, instance_id, position),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, authority_id) REFERENCES catalog.authority
);
CREATE INDEX ON catalog.contribution (tenant_id, authority_id);

CREATE TABLE catalog.instance_subject (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  instance_id  uuid NOT NULL,
  authority_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, instance_id, authority_id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, authority_id) REFERENCES catalog.authority
);

CREATE TABLE catalog.item (                  -- bản in vật lý
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  instance_id  uuid NOT NULL,
  library_id   uuid NOT NULL,
  barcode      text NOT NULL,
  rfid_uid     text,
  call_number  text,
  shelf        text,
  loan_type    text NOT NULL DEFAULT 'standard',  -- standard, short, reference
  condition    text NOT NULL DEFAULT 'normal'
               CHECK (condition IN ('normal','repair','lost','withdrawn')),
  version      integer NOT NULL DEFAULT 1,      -- khoá lạc quan, như instance
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library,
  UNIQUE (tenant_id, barcode),
  UNIQUE (tenant_id, rfid_uid)
);
CREATE INDEX ON catalog.item (tenant_id, instance_id);
-- Khoa của tài liệu: khoá luận, luận văn, giáo trình do khoa biên soạn. Mã khoa không đổi được, nên không cần ON UPDATE.
ALTER TABLE catalog.instance ADD COLUMN org_unit text;
ALTER TABLE catalog.instance ADD FOREIGN KEY (tenant_id, org_unit) REFERENCES iam.org_unit;
CREATE INDEX ON catalog.instance (tenant_id, org_unit) WHERE org_unit IS NOT NULL;

-- Lần nhập từ tệp MARC hay từ bảng tính (Excel, CSV). Hoàn tác dùng chung.
ALTER TABLE catalog.marc_import ADD COLUMN format text NOT NULL DEFAULT 'marc' CHECK (format IN ('marc','sheet'));

-- Bộ sưu tập không được là cha của chính nó, kể cả qua nhiều cấp.
CREATE FUNCTION catalog.no_collection_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL AND EXISTS (
       WITH RECURSIVE up AS (
         SELECT id, parent_id FROM catalog.collection WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id
         UNION
         SELECT c.id, c.parent_id FROM catalog.collection c JOIN up ON c.tenant_id = NEW.tenant_id AND c.id = up.parent_id)
       SELECT FROM up WHERE id = NEW.id) THEN
    RAISE EXCEPTION 'collection cycle' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER collection_no_cycle BEFORE INSERT OR UPDATE OF parent_id ON catalog.collection FOR EACH ROW
  EXECUTE FUNCTION catalog.no_collection_cycle();
