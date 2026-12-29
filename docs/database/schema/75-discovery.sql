-- Hàng đợi cập nhật chỉ mục tìm kiếm và chỉ mục trang (docs/16, docs/17). Trigger đặt trên bảng của catalog, repository, access.

CREATE SCHEMA discovery;

-- Biểu ghi cần cập nhật lại trong OpenSearch. Trigger ghi cùng giao dịch với thay đổi, nên
-- mã mới hay lệnh SQL chạy tay đều không quên được. token đổi mỗi lần ghi: worker chỉ xoá
-- dòng nếu token còn nguyên, thay đổi đến giữa chừng sẽ được làm lại.
CREATE TABLE discovery.index_queue (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  instance_id uuid NOT NULL,
  token       uuid NOT NULL DEFAULT uuidv7(),
  PRIMARY KEY (tenant_id, instance_id)
);
CREATE INDEX index_queue_order ON discovery.index_queue (tenant_id, token);

CREATE FUNCTION discovery.enqueue(p_tenant uuid, p_instances uuid[]) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO discovery.index_queue (tenant_id, instance_id)
  SELECT p_tenant, id FROM (SELECT DISTINCT unnest(p_instances) AS id) x WHERE id IS NOT NULL
   ORDER BY id                               -- cùng thứ tự để hai giao dịch không khoá chéo
  ON CONFLICT (tenant_id, instance_id) DO UPDATE SET token = EXCLUDED.token
$$;

-- Tham số thứ nhất: thay đổi ở bảng này kéo theo những biểu ghi nào. Cũng ghi updated_at của biểu ghi,
-- để bên thu thập OAI-PMH thấy cả khi chỉ đổi tác giả, chủ đề, tệp hay quyền đọc.
CREATE FUNCTION discovery.touch() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb; t uuid; k uuid; ids uuid[];
BEGIN
  FOR r IN SELECT x FROM unnest(ARRAY[to_jsonb(OLD), to_jsonb(NEW)]) x WHERE x IS NOT NULL LOOP
    t := (r->>'tenant_id')::uuid;
    k := (r->>TG_ARGV[1])::uuid;
    ids := CASE TG_ARGV[0]
      WHEN 'instance' THEN ARRAY[k]
      WHEN 'object' THEN ARRAY(
        SELECT instance_id FROM repository.digital_object WHERE tenant_id = t AND id = k)
      WHEN 'licence' THEN ARRAY(
        SELECT o.instance_id FROM access.policy p
          JOIN repository.digital_object o ON (o.tenant_id, o.id) = (p.tenant_id, p.digital_object_id)
         WHERE p.tenant_id = t AND p.licence_id = k)
      WHEN 'authority' THEN ARRAY(
        SELECT instance_id FROM catalog.contribution WHERE tenant_id = t AND authority_id = k
        UNION SELECT instance_id FROM catalog.instance_subject WHERE tenant_id = t AND authority_id = k)
    END;
    -- Biểu ghi trước, hàng đợi sau: cùng thứ tự khoá với người đang sửa biểu ghi.
    IF TG_TABLE_NAME <> 'instance' THEN
      UPDATE catalog.instance i SET updated_at = now()
        FROM (SELECT id FROM catalog.instance WHERE tenant_id = t AND id = ANY (ids) AND updated_at < now()
               ORDER BY id FOR NO KEY UPDATE) x
       WHERE i.tenant_id = t AND i.id = x.id;
    END IF;
    PERFORM discovery.enqueue(t, ids);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON catalog.instance
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON catalog.contribution
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'instance_id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON catalog.instance_subject
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'instance_id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON catalog.identifier
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'instance_id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON catalog.instance_collection
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'instance_id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON repository.digital_object
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('instance', 'instance_id');
-- Chỉ các cột đổi nội dung bạn đọc nhận được: kiểm toàn vẹn định kỳ không được làm cả kho thành "vừa sửa".
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OF digital_object_id, version, role, media_type, byte_size, scan_status OR DELETE ON repository.file
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('object', 'digital_object_id');
CREATE TRIGGER touch_index AFTER INSERT OR UPDATE OR DELETE ON access.policy
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('object', 'digital_object_id');
CREATE TRIGGER touch_index AFTER UPDATE ON access.licence
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('licence', 'id');
CREATE TRIGGER touch_index AFTER UPDATE ON catalog.authority
  FOR EACH ROW EXECUTE FUNCTION discovery.touch('authority', 'id');

-- Bản đọc cần cập nhật trong chỉ mục trang. Trigger ghi cùng giao dịch, giống discovery.index_queue.
CREATE TABLE discovery.page_queue (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  file_id   uuid NOT NULL,
  token     uuid NOT NULL DEFAULT uuidv7(),
  PRIMARY KEY (tenant_id, file_id)
);
CREATE INDEX page_queue_order ON discovery.page_queue (tenant_id, token);

-- Theo câu lệnh, không theo dòng: một tệp 500 trang chỉ ghi một dòng hàng đợi.
CREATE FUNCTION discovery.touch_pages() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO discovery.page_queue (tenant_id, file_id)
  SELECT DISTINCT tenant_id, file_id FROM changed ORDER BY 1, 2
  ON CONFLICT (tenant_id, file_id) DO UPDATE SET token = EXCLUDED.token;
  RETURN NULL;
END $$;
CREATE TRIGGER touch_pages_added AFTER INSERT ON repository.page_text
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION discovery.touch_pages();
CREATE TRIGGER touch_pages_removed AFTER DELETE ON repository.page_text
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION discovery.touch_pages();

-- Chữ của tài liệu bị hạn chế công bố không nằm trong chỉ mục trang (docs/dac-ta/phap-ly-vn.md, mục 3.6): đặt hay gỡ hạn chế thì
-- xếp lại mọi bản đọc của biểu ghi, trình lập chỉ mục tự xoá hoặc ghi lại.
CREATE FUNCTION discovery.touch_restricted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO discovery.page_queue (tenant_id, file_id)
  SELECT f.tenant_id, f.id FROM repository.file f
    JOIN repository.digital_object o ON (o.tenant_id, o.id) = (f.tenant_id, f.digital_object_id)
   WHERE o.tenant_id = NEW.tenant_id AND o.instance_id = NEW.instance_id AND f.role = 'reading' ORDER BY f.id
  ON CONFLICT (tenant_id, file_id) DO UPDATE SET token = EXCLUDED.token;
  RETURN NULL;
END $$;
CREATE TRIGGER touch_pages_restricted AFTER INSERT OR UPDATE OF state ON repository.restriction
  FOR EACH ROW WHEN (NEW.state IN ('active','lifted')) EXECUTE FUNCTION discovery.touch_restricted();

-- Nhật ký tìm kiếm ẩn danh (docs/dac-ta/events.md, mục 3). Cố ý không có người tìm, địa chỉ IP hay giờ chính xác, để không
-- ghép được với nhật ký truy cập. Mã dòng cũng vì vậy mà ngẫu nhiên: uuidv7 chứa thời điểm tới mili giây.
CREATE TABLE discovery.search_log (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  searched_at  timestamptz NOT NULL DEFAULT date_trunc('hour', now(), 'UTC')
               CHECK (searched_at = date_trunc('hour', searched_at, 'UTC')),
  query        text NOT NULL CHECK (query <> ''),
  results      integer NOT NULL CHECK (results >= 0), -- số tài liệu khớp đúng; chỉ có kết quả gần giống thì là 0
  patron_group text,                                  -- iam.affiliation.kind; NULL: chưa đăng nhập
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX search_log_time ON discovery.search_log (tenant_id, searched_at);

-- Phần còn lại sau 90 ngày. query = '': mọi câu hiếm trong tuần cộng lại.
CREATE TABLE discovery.search_weekly (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  week      date NOT NULL,                            -- thứ hai, theo giờ Việt Nam
  query     text NOT NULL,
  searches  bigint NOT NULL CHECK (searches > 0),
  misses    bigint NOT NULL CHECK (misses BETWEEN 0 AND searches),
  PRIMARY KEY (tenant_id, week, query)
);
