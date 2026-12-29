-- Duyệt theo khoa và kết quả kiểm trùng lặp (docs/dac-ta/phap-ly-vn.md, mục 3.6). Chỉ bật submission_target.unit_review sau khi mọi
-- máy đã lên bản mới: bản cũ chưa hiểu trạng thái 'unit_review'.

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
-- an-toan: chỉ nới danh sách trạng thái, giá trị cũ vẫn hợp lệ
ALTER TABLE repository.submission DROP CONSTRAINT submission_state_check;
ALTER TABLE repository.submission ADD CONSTRAINT submission_state_check CHECK (state IN
  ('draft','submitted','advisor_review','unit_review','library_review','changes_requested','approved','published','rejected')) NOT VALID;
ALTER TABLE repository.submission VALIDATE CONSTRAINT submission_state_check;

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
