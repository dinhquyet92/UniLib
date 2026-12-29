-- Hạn chế công bố và bộ đếm công khai toàn văn (docs/dac-ta/phap-ly-vn.md, mục 3.6). Bảng của module repository.
-- Phần chặn trên access.policy và catalog.instance ở 37-restriction-guard.sql.

-- Hạn chế gắn với biểu ghi nên dùng được cả cho tài liệu không qua luồng nộp.
--   proposed: người nộp đề nghị; confirmed: GVHD xác nhận; active: đang có hiệu lực; lifted: đã gỡ.
-- Quá ngày xét lại vẫn còn hiệu lực: chỉ người có vai trò mới gỡ được, không việc nền nào tự gỡ.
CREATE TABLE repository.restriction (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  instance_id       uuid NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('fulltext','hidden')),   -- hạn chế toàn văn; ẩn cả biểu ghi
  state             text NOT NULL DEFAULT 'proposed' CHECK (state IN
                    ('proposed','confirmed','active','declined','cancelled','lifted')),
  basis             text NOT NULL CHECK (length(basis) BETWEEN 1 AND 2000),       -- căn cứ
  document_ref      text CHECK (length(document_ref) BETWEEN 1 AND 200),          -- số văn bản
  review_on         date,                    -- ngày xét lại
  reminded_at       timestamptz,             -- lần nhắc xét lại gần nhất
  requested_by      uuid NOT NULL,           -- người nộp đề nghị, hoặc nhân viên đặt thẳng
  requested_at      timestamptz NOT NULL DEFAULT now(),
  confirmed_by      uuid,                    -- GVHD
  confirmed_at      timestamptz,
  decided_by        uuid,
  decided_at        timestamptz,
  decision_note     text CHECK (length(decision_note) <= 2000),
  stopped_at        timestamptz,             -- khác NULL: "Ngừng phát và báo người phụ trách"; bằng file_key.revoked_at của các khoá đã thu hồi
  lift_requested_by uuid,
  lift_requested_at timestamptz,
  lift_reason       text CHECK (length(lift_reason) BETWEEN 1 AND 2000),
  lifted_by         uuid,
  lifted_at         timestamptz,
  version           integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, requested_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, decided_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, lift_requested_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, lifted_by) REFERENCES iam.person,
  CONSTRAINT restriction_confirmed CHECK (state <> 'confirmed' OR confirmed_by IS NOT NULL),
  CONSTRAINT restriction_decided CHECK (state NOT IN ('active','declined','lifted') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  -- Ngừng phát khẩn cấp thì chưa cần số văn bản; ngày xét lại luôn phải có.
  CONSTRAINT restriction_grounds CHECK (state NOT IN ('active','lifted') OR (review_on IS NOT NULL AND (document_ref IS NOT NULL OR stopped_at IS NOT NULL))),
  CONSTRAINT restriction_lifted CHECK ((state = 'lifted') = (lifted_at IS NOT NULL) AND (lifted_at IS NULL) = (lifted_by IS NULL)),
  -- Gỡ hạn chế cần hai người khác nhau.
  CONSTRAINT restriction_two_people CHECK (lifted_by IS NULL OR (lift_requested_by IS NOT NULL AND lifted_by <> lift_requested_by))
);
CREATE UNIQUE INDEX one_active_restriction ON repository.restriction (tenant_id, instance_id) WHERE state = 'active';
CREATE UNIQUE INDEX one_pending_restriction ON repository.restriction (tenant_id, instance_id) WHERE state IN ('proposed','confirmed');
CREATE INDEX restriction_review ON repository.restriction (tenant_id, review_on) WHERE state = 'active';

-- Biểu ghi đang bị ẩn. Nơi nào hiện nhan đề mà không lọc visibility thì hỏi hàm này.
CREATE FUNCTION repository.is_hidden(p_tenant uuid, p_instance uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT FROM repository.restriction r
                  WHERE r.tenant_id = p_tenant AND r.instance_id = p_instance AND r.state = 'active' AND r.kind = 'hidden')
$$;

-- Nhan đề để hiện ra ở nơi không lọc visibility (sổ mượn, bản xuất dữ liệu cá nhân, API công khai...).
CREATE FUNCTION repository.shown_title(p_tenant uuid, p_instance uuid, p_title text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_title IS NOT NULL AND repository.is_hidden(p_tenant, p_instance) THEN 'Tài liệu hạn chế' ELSE p_title END
$$;

-- Nhan đề bản nộp phải che với thủ thư không có vai trò repository_restricted: biểu ghi bị ẩn hay đang chờ quyết việc ẩn,
-- hoặc bị hạn chế toàn văn mà chưa công khai.
CREATE FUNCTION repository.is_masked(p_tenant uuid, p_instance uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT FROM repository.restriction r JOIN catalog.instance i ON (i.tenant_id, i.id) = (r.tenant_id, r.instance_id)
                  WHERE r.tenant_id = p_tenant AND r.instance_id = p_instance
                    AND ((r.state = 'active' AND (r.kind = 'hidden' OR i.visibility <> 'public'))
                         OR (r.state IN ('proposed','confirmed') AND r.kind = 'hidden')))
$$;

-- Để lọc danh sách dài: `id NOT IN (SELECT ...)` tính đúng một lần, còn is_hidden() trong WHERE chạy lại ở từng dòng.
CREATE FUNCTION repository.hidden_instances() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  SELECT instance_id FROM repository.restriction WHERE state = 'active' AND kind = 'hidden'
$$;

-- Tên chuẩn hay đề mục chỉ còn nằm trên biểu ghi bị ẩn: từ khoá của đề tài cũng nói lên đề tài, nên danh sách không hiện.
CREATE FUNCTION repository.hidden_headings() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  WITH hidden AS MATERIALIZED (SELECT h.id FROM repository.hidden_instances() h(id)), linked AS (
    SELECT s.authority_id FROM catalog.instance_subject s JOIN hidden h ON h.id = s.instance_id
    UNION SELECT c.authority_id FROM catalog.contribution c JOIN hidden h ON h.id = c.instance_id WHERE c.authority_id IS NOT NULL)
  SELECT l.authority_id FROM linked l
   WHERE NOT EXISTS (SELECT FROM catalog.instance_subject s WHERE s.authority_id = l.authority_id AND s.instance_id NOT IN (SELECT id FROM hidden))
     AND NOT EXISTS (SELECT FROM catalog.contribution c WHERE c.authority_id = l.authority_id AND c.instance_id NOT IN (SELECT id FROM hidden))
$$;

-- Ngày thông báo tuyển sinh của khoá, quyết định quy tắc nào áp dụng. NULL: chưa biết, màn hình hỏi chứ không đoán.
ALTER TABLE repository.submission ADD COLUMN admission_notice_on date;

-- Quy tắc công khai toàn văn theo bậc và ngày thông báo tuyển sinh. Mã nạp dòng mặc định cho từng trường ở lần dùng đầu
-- (doctor, từ 2027-01-01, 1 tháng và ít nhất 30 ngày), verified = false: chưa đối chiếu nguyên văn văn bản.
CREATE TABLE repository.publication_rule (
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  degree         text NOT NULL CHECK (degree IN ('bachelor','master','doctor')),
  effective_from date NOT NULL,              -- áp cho khoá thông báo tuyển sinh từ ngày này (gồm)
  months         integer NOT NULL CHECK (months BETWEEN 0 AND 60),
  min_days       integer NOT NULL CHECK (min_days BETWEEN 0 AND 2000),
  basis          text NOT NULL CHECK (length(basis) BETWEEN 1 AND 500),
  verified       boolean NOT NULL DEFAULT false,
  enabled        boolean NOT NULL DEFAULT true,
  version        integer NOT NULL DEFAULT 1,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, degree, effective_from),
  CHECK (months > 0 OR min_days > 0)         -- lấy mốc muộn hơn trong hai mốc
);

-- Khoảng khách không đăng nhập đọc được toàn văn của một bản nộp. Gián đoạn thì đóng khoảng cũ, đếm lại bằng khoảng mới.
CREATE TABLE repository.open_period (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  submission_id uuid NOT NULL,
  opened_at     timestamptz NOT NULL,
  checked_at    timestamptz NOT NULL,        -- lần gần nhất việc nền xác nhận còn công khai
  closed_at     timestamptz,
  close_reason  text CHECK (close_reason IN ('not_public','restricted','out_of_scope')),
  met_at        timestamptz,                 -- lúc ghi nhận đủ thời gian
  months        integer,                     -- quy tắc lúc ghi nhận đủ, để đổi quy tắc sau này không đổi kết luận cũ
  min_days      integer,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, submission_id) REFERENCES repository.submission,
  CHECK (checked_at >= opened_at),
  CHECK (closed_at >= opened_at),
  CHECK ((closed_at IS NULL) = (close_reason IS NULL)),
  CHECK (met_at IS NULL OR (months IS NOT NULL AND min_days IS NOT NULL))
);
CREATE UNIQUE INDEX one_open_period ON repository.open_period (tenant_id, submission_id) WHERE closed_at IS NULL;
CREATE UNIQUE INDEX one_met_period ON repository.open_period (tenant_id, submission_id) WHERE met_at IS NOT NULL;
CREATE INDEX ON repository.open_period (tenant_id, submission_id, opened_at);

-- CSDL tự giữ hạn chế công bố (docs/dac-ta/phap-ly-vn.md, mục 3.6), kể cả với thao tác từ màn hình biên mục hay lệnh SQL chạy tay.
-- Cả hai chiều: đang hạn chế thì không mở được; còn đang mở thì không đặt được hạn chế (bên đặt phải đóng trước, cùng giao dịch).

-- Còn hạn chế thì chính sách đọc chỉ được là 'closed'. Khoá dòng biểu ghi để không lọt qua một hạn chế đang được đặt cùng lúc.
CREATE FUNCTION access.guard_restricted_policy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_instance uuid;
BEGIN
  SELECT i.id INTO v_instance
    FROM repository.digital_object o JOIN catalog.instance i ON (i.tenant_id, i.id) = (o.tenant_id, o.instance_id)
   WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.digital_object_id
     FOR NO KEY UPDATE OF i;
  IF EXISTS (SELECT FROM repository.restriction r
              WHERE r.tenant_id = NEW.tenant_id AND r.instance_id = v_instance AND r.state = 'active') THEN
    RAISE EXCEPTION 'instance % is restricted', v_instance USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_restricted_policy BEFORE INSERT OR UPDATE ON access.policy
  FOR EACH ROW WHEN (NEW.level <> 'closed') EXECUTE FUNCTION access.guard_restricted_policy();

-- Biểu ghi bị ẩn thì không công khai được.
CREATE FUNCTION repository.guard_hidden_instance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF repository.is_hidden(NEW.tenant_id, NEW.id) THEN
    RAISE EXCEPTION 'instance % is hidden', NEW.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_hidden_instance BEFORE INSERT OR UPDATE OF visibility ON catalog.instance
  FOR EACH ROW WHEN (NEW.visibility = 'public') EXECUTE FUNCTION repository.guard_hidden_instance();

CREATE FUNCTION repository.guard_restriction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state IN ('declined','cancelled','lifted') THEN
    RAISE EXCEPTION 'restriction % is final', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.instance_id <> OLD.instance_id OR (OLD.state = 'active' AND NEW.state NOT IN ('active','lifted'))) THEN
    RAISE EXCEPTION 'restriction % can only be lifted', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF NEW.state = 'active' THEN
    PERFORM 1 FROM catalog.instance i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.instance_id FOR NO KEY UPDATE;
    IF EXISTS (SELECT FROM access.policy p JOIN repository.digital_object o ON (o.tenant_id, o.id) = (p.tenant_id, p.digital_object_id)
                WHERE o.tenant_id = NEW.tenant_id AND o.instance_id = NEW.instance_id AND p.level <> 'closed')
       OR (NEW.kind = 'hidden' AND EXISTS (SELECT FROM catalog.instance i
                WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.instance_id AND i.visibility = 'public')) THEN
      RAISE EXCEPTION 'instance % is still open', NEW.instance_id USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_restriction BEFORE INSERT OR UPDATE ON repository.restriction
  FOR EACH ROW EXECUTE FUNCTION repository.guard_restriction();
-- Hạn chế không xoá, chỉ gỡ.
CREATE TRIGGER restriction_keep BEFORE DELETE ON repository.restriction
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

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
