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

-- Duyệt theo khoa: người duyệt của từng khoa. Không phải vai trò, vì iam.role_grant chỉ có phạm vi cơ sở thư viện.
CREATE TABLE repository.unit_reviewer (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id          uuid NOT NULL DEFAULT uuidv7(),
  unit_code   text NOT NULL,
  reviewer_id uuid NOT NULL,
  added_by    uuid NOT NULL,
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, unit_code, reviewer_id),
  FOREIGN KEY (tenant_id, unit_code) REFERENCES iam.org_unit,
  FOREIGN KEY (tenant_id, reviewer_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, added_by) REFERENCES iam.person
);
CREATE INDEX ON repository.unit_reviewer (tenant_id, reviewer_id);

-- Người duyệt còn làm được việc: hồ sơ đang hoạt động và còn là giảng viên hay cán bộ của trường.
CREATE FUNCTION repository.active_reviewers(p_tenant uuid, p_unit text) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  SELECT u.reviewer_id FROM repository.unit_reviewer u JOIN iam.person p ON (p.tenant_id, p.id) = (u.tenant_id, u.reviewer_id)
   WHERE u.tenant_id = p_tenant AND u.unit_code = p_unit AND p.status = 'active'
     AND EXISTS (SELECT FROM iam.affiliation a WHERE (a.tenant_id, a.person_id) = (p.tenant_id, p.id)
                   AND a.kind IN ('lecturer','staff') AND a.valid @> (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
$$;

ALTER TABLE repository.submission_target ADD COLUMN unit_review boolean NOT NULL DEFAULT false;

-- Khoa phải duyệt bản nộp, chốt lúc nộp nên đổi cờ của loại nhận nộp giữa chừng không ảnh hưởng bản đang duyệt. NULL: không qua khoa.
ALTER TABLE repository.submission ADD COLUMN unit_code text;
ALTER TABLE repository.submission ADD FOREIGN KEY (tenant_id, unit_code) REFERENCES iam.org_unit;
ALTER TABLE repository.submission ADD CONSTRAINT submission_unit_review CHECK (state <> 'unit_review' OR unit_code IS NOT NULL);
CREATE INDEX submission_unit ON repository.submission (tenant_id, unit_code, state) WHERE unit_code IS NOT NULL;
ALTER TABLE repository.submission DROP CONSTRAINT submission_state_check;
ALTER TABLE repository.submission ADD CONSTRAINT submission_state_check CHECK (state IN
  ('draft','submitted','advisor_review','unit_review','library_review','changes_requested','approved','published','rejected'));

-- Kết quả kiểm trùng lặp. Bản đầu do thủ thư nhập tay (provider 'manual'). Tỷ lệ chỉ để người xem xét: không ràng buộc hay
-- trạng thái nào phụ thuộc vào nó. Chỉ thêm; nhập sai thì nhập lại, dòng mới nhất được hiện trước.
CREATE TABLE repository.similarity_check (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  submission_id uuid NOT NULL,
  provider      text NOT NULL DEFAULT 'manual' CHECK (length(provider) BETWEEN 1 AND 50),
  tool          text NOT NULL CHECK (length(tool) BETWEEN 1 AND 200),              -- tên công cụ
  report_ref    text CHECK (length(report_ref) BETWEEN 1 AND 200),                 -- số báo cáo
  percent       numeric(5,2) NOT NULL CHECK (percent BETWEEN 0 AND 100),
  conclusion    text NOT NULL CHECK (length(conclusion) BETWEEN 1 AND 2000),       -- kết luận của người xem
  checked_on    date NOT NULL,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, submission_id) REFERENCES repository.submission,
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
CREATE INDEX ON repository.similarity_check (tenant_id, submission_id, created_at);
CREATE TRIGGER similarity_check_append_only BEFORE UPDATE OR DELETE ON repository.similarity_check
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();
