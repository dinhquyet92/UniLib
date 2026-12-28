-- Duyệt kho (docs/dac-ta/repo-chuan-duyet-kho.md): cột, trigger, chỉ mục. Bản cũ không biết cột mới nên vẫn chạy.
-- Chỉ mục tạo thường (không CONCURRENTLY, xem README): bảng contribution lớn thì chạy lúc ít việc.
ALTER TABLE catalog.contribution ADD COLUMN name_key text COLLATE "C";

CREATE FUNCTION catalog.set_name_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.name_key := catalog.title_key(NEW.display_name);
  RETURN NEW;
END $$;
CREATE TRIGGER name_key BEFORE INSERT OR UPDATE OF display_name, name_key ON catalog.contribution
  FOR EACH ROW EXECUTE FUNCTION catalog.set_name_key();

CREATE INDEX contribution_browse ON catalog.contribution (tenant_id, role, name_key, instance_id);
CREATE INDEX instance_year ON catalog.instance (tenant_id, published_year DESC NULLS LAST, id DESC)
  WHERE visibility = 'public';
CREATE INDEX instance_title_browse ON catalog.instance (tenant_id, title_key, id)
  WHERE visibility = 'public';
CREATE INDEX instance_subject_browse ON catalog.instance_subject (tenant_id, authority_id, instance_id);
