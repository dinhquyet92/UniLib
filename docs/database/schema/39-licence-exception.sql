-- Căn cứ ngoại lệ bản quyền (docs/dac-ta/phap-ly-vn.md, mục 3.10). Giấy phép có basis = 'statutory_exception' chỉ mở được cho đọc khi
-- tài liệu số có một căn cứ đã duyệt và đủ điều kiện. Số 39 vì 37 đã dùng cho 37-restriction-guard.sql và 38 cho yêu cầu bản sao.

-- Loại ngoại lệ pháp chế đã duyệt cho trường dùng. Không có dòng: chưa duyệt, không chọn được.
CREATE TABLE access.exception_kind (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  kind         text NOT NULL CHECK (kind IN ('preservation','partial_copy','library_network','accessible')),
  document_ref text NOT NULL CHECK (length(document_ref) BETWEEN 1 AND 200),       -- văn bản duyệt của pháp chế
  active       boolean NOT NULL DEFAULT true,
  approved_by  uuid NOT NULL,                -- người ghi nhận việc duyệt
  approved_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES iam.person
);

-- Căn cứ của từng tài liệu số. Tra thị trường là tra cho đúng tác phẩm đó nên gắn với tài liệu, không gắn với giấy phép (một giấy
-- phép có thể đứng sau nhiều tài liệu). Có dòng nghĩa là người khai đã xác nhận: phi thương mại, ghi tác giả và nguồn, và chưa
-- thấy bản kỹ thuật số trên thị trường.
CREATE TABLE access.licence_exception (
  tenant_id         uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                uuid NOT NULL DEFAULT uuidv7(),
  digital_object_id uuid NOT NULL,
  kind              text NOT NULL,
  state             text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','approved','declined','revoked')),
  market_checked_by uuid NOT NULL,           -- người tra thị trường, cũng là người khai
  market_checked_on date NOT NULL,
  market_evidence   text NOT NULL CHECK (length(market_evidence) BETWEEN 1 AND 2000),   -- đã tra ở đâu, thấy gì
  copies            integer CHECK (copies > 0),        -- số bản các thư viện nắm giữ
  created_at        timestamptz NOT NULL DEFAULT now(),
  decided_by        uuid,
  decided_at        timestamptz,
  decision_note     text CHECK (length(decision_note) BETWEEN 1 AND 2000),
  revoked_by        uuid,
  revoked_at        timestamptz,
  revoke_reason     text CHECK (length(revoke_reason) BETWEEN 1 AND 2000),
  version           integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, digital_object_id) REFERENCES repository.digital_object,
  FOREIGN KEY (tenant_id, kind) REFERENCES access.exception_kind,
  FOREIGN KEY (tenant_id, market_checked_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, decided_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, revoked_by) REFERENCES iam.person,
  CONSTRAINT licence_exception_copies CHECK ((kind = 'library_network') = (copies IS NOT NULL)),
  CONSTRAINT licence_exception_decided CHECK ((state = 'proposed') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL)),
  CONSTRAINT licence_exception_declined CHECK (state <> 'declined' OR decision_note IS NOT NULL),
  CONSTRAINT licence_exception_revoked CHECK ((state = 'revoked') = (revoked_at IS NOT NULL)
    AND (revoked_at IS NULL) = (revoked_by IS NULL) AND (revoked_at IS NULL) = (revoke_reason IS NULL)),
  -- Người duyệt không phải người tra.
  CONSTRAINT licence_exception_two_people CHECK (decided_by IS NULL OR decided_by <> market_checked_by)
);
-- Đúng một loại cho mỗi tài liệu.
CREATE UNIQUE INDEX one_approved_exception ON access.licence_exception (tenant_id, digital_object_id) WHERE state = 'approved';
CREATE UNIQUE INDEX one_proposed_exception ON access.licence_exception (tenant_id, digital_object_id) WHERE state = 'proposed';

-- Căn cứ đã duyệt có cho mở ở mức này không. Chỉ liên thông thư viện được đọc trực tuyến, kiểu mượn có giới hạn, và số người đọc
-- cùng lúc không quá số bản nắm giữ. Bảo quản, sao một phần và bản dễ tiếp cận thì giữ 'closed'.
CREATE FUNCTION access.exception_covers(p_tenant uuid, p_object uuid, p_level text, p_limit integer) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_level = 'closed' OR EXISTS (
    SELECT FROM access.licence_exception e JOIN access.exception_kind k ON (k.tenant_id, k.kind) = (e.tenant_id, e.kind)
     WHERE e.tenant_id = p_tenant AND e.digital_object_id = p_object AND e.state = 'approved' AND k.active
       AND e.kind = 'library_network' AND p_level = 'controlled_loan' AND p_limit <= e.copies)
$$;

-- Chỉ xét lúc ghi: dòng 'statutory_exception' mở từ trước vẫn như cũ và nằm trong danh sách rà lại.
CREATE FUNCTION access.guard_exception_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM access.licence l WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.licence_id AND l.basis = 'statutory_exception'
                AND access.exception_covers(NEW.tenant_id, NEW.digital_object_id, NEW.level, l.concurrent_limit) IS NOT TRUE) THEN
    RAISE EXCEPTION 'digital object % has no approved exception for level %', NEW.digital_object_id, NEW.level USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_exception_policy BEFORE INSERT OR UPDATE OF level, licence_id, digital_object_id ON access.policy
  FOR EACH ROW WHEN (NEW.level <> 'closed') EXECUTE FUNCTION access.guard_exception_policy();

-- Đổi căn cứ hay số người đọc trên giấy phép đang đứng sau tài liệu mở cũng phải đủ điều kiện.
CREATE FUNCTION access.guard_exception_licence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.basis, NEW.concurrent_limit) IS DISTINCT FROM (OLD.basis, OLD.concurrent_limit)
     AND EXISTS (SELECT FROM access.policy p WHERE p.tenant_id = NEW.tenant_id AND p.licence_id = NEW.id
                    AND access.exception_covers(p.tenant_id, p.digital_object_id, p.level, NEW.concurrent_limit) IS NOT TRUE) THEN
    RAISE EXCEPTION 'licence % is used without an approved exception', NEW.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_exception_licence BEFORE UPDATE OF basis, concurrent_limit ON access.licence
  FOR EACH ROW WHEN (NEW.basis = 'statutory_exception') EXECUTE FUNCTION access.guard_exception_licence();

-- Đã duyệt thì không sửa nội dung, chỉ thu hồi; thu hồi thì phải đóng quyền đọc trước, trong cùng giao dịch.
CREATE FUNCTION access.guard_exception() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state IN ('declined','revoked') OR (OLD.state = 'approved' AND NEW.state <> 'revoked')
     OR (NEW.digital_object_id, NEW.kind, NEW.copies, NEW.market_checked_by, NEW.market_checked_on, NEW.market_evidence)
        IS DISTINCT FROM (OLD.digital_object_id, OLD.kind, OLD.copies, OLD.market_checked_by, OLD.market_checked_on, OLD.market_evidence) THEN
    RAISE EXCEPTION 'exception % cannot be changed', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF NEW.state = 'revoked' AND EXISTS (
       SELECT FROM access.policy p JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
        WHERE p.tenant_id = NEW.tenant_id AND p.digital_object_id = NEW.digital_object_id AND p.level <> 'closed' AND l.basis = 'statutory_exception') THEN
    RAISE EXCEPTION 'digital object % is still open', NEW.digital_object_id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_exception BEFORE UPDATE ON access.licence_exception FOR EACH ROW EXECUTE FUNCTION access.guard_exception();
CREATE TRIGGER licence_exception_keep BEFORE DELETE ON access.licence_exception FOR EACH ROW EXECUTE FUNCTION platform.reject_change();
