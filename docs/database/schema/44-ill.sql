-- Liên thư viện: mượn của thư viện ngoài cho bạn đọc, và cho thư viện ngoài mượn (docs/dac-ta/ill-nhan-authority.md, mục 3.1).

CREATE SCHEMA ill;

CREATE TABLE ill.partner (                   -- thư viện ngoài; trao đổi bằng thư và phiếu in, thủ thư tự gửi
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id         uuid NOT NULL DEFAULT uuidv7(),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  email      text CHECK (length(email) <= 254),
  address    text CHECK (length(address) <= 500),
  note       text CHECK (length(note) <= 1000),
  active     boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE ill.request (
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  role          text NOT NULL CHECK (role IN ('borrower','lender')),   -- borrower: trường mượn; lender: trường cho mượn
  kind          text NOT NULL CHECK (kind IN ('loan','copy')),
  state         text NOT NULL DEFAULT 'requested'
                CHECK (state IN ('requested','approved','shipped','received','returned','cancelled')),
  person_id     uuid,                        -- bạn đọc nhờ mượn; NULL khi trường cho mượn, hoặc sau khi ẩn danh
  library_id    uuid,                        -- cơ sở xử lý; NULL: bạn đọc vừa gửi, chưa cơ sở nào nhận
  partner_id    uuid,
  item_id       uuid,                        -- bản in cho thư viện ngoài mượn
  title         text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  author        text CHECK (length(author) <= 300),
  isbn          text CHECK (length(isbn) <= 20),
  issn          text CHECK (length(issn) <= 20),
  citation      text CHECK (length(citation) <= 1000),
  pages         text CHECK (length(pages) <= 100),
  note          text CHECK (length(note) <= 1000),                      -- lời của bạn đọc hoặc thủ thư; xoá khi ẩn danh
  needed_by     date,
  due_at        timestamptz,
  fee_amount    numeric(12,0) CHECK (fee_amount >= 0),                  -- đồng; chỉ ghi nhớ, không vào sổ phí
  fee_note      text CHECK (length(fee_note) <= 500),
  reason        text CHECK (length(reason) BETWEEN 1 AND 500),          -- vì sao huỷ
  request_key   text NOT NULL CHECK (length(request_key) BETWEEN 8 AND 64),
  due_soon_for  timestamptz,                 -- hạn đã phát sự kiện nhắc, như circulation.loan
  overdue_for   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz,
  anonymized_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, request_key),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, partner_id) REFERENCES ill.partner,
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item,
  CONSTRAINT request_person CHECK (CASE role WHEN 'lender' THEN person_id IS NULL
                                             ELSE (person_id IS NULL) = (anonymized_at IS NOT NULL) END),
  CONSTRAINT request_anonymized CHECK (anonymized_at IS NULL OR closed_at IS NOT NULL),
  CONSTRAINT request_item CHECK (item_id IS NULL OR (role = 'lender' AND kind = 'loan')),
  CONSTRAINT request_handled CHECK (state IN ('requested','cancelled') OR (library_id IS NOT NULL AND partner_id IS NOT NULL)),
  CONSTRAINT request_lender CHECK (role = 'borrower' OR (library_id IS NOT NULL AND partner_id IS NOT NULL)),
  CONSTRAINT request_shipped_item CHECK (role = 'borrower' OR kind = 'copy' OR item_id IS NOT NULL OR state IN ('requested','approved','cancelled')),
  CONSTRAINT request_copy CHECK (kind = 'loan' OR state <> 'returned'),
  CONSTRAINT request_reason CHECK (state <> 'cancelled' OR reason IS NOT NULL OR anonymized_at IS NOT NULL),
  CONSTRAINT request_closed CHECK ((closed_at IS NOT NULL) = (state IN ('returned','cancelled') OR (state = 'received' AND kind = 'copy')))
);
-- Cuốn đang hứa hoặc đang ở chỗ đối tác. Vừa chặn hứa một cuốn cho hai nơi, vừa để trigger ở circulation.loan tra nhanh.
CREATE UNIQUE INDEX one_open_ill_per_item ON ill.request (tenant_id, item_id)
  WHERE role = 'lender' AND item_id IS NOT NULL AND state IN ('approved','shipped','received');
CREATE INDEX request_person_open ON ill.request (tenant_id, person_id, id);
CREATE INDEX request_inbox ON ill.request (tenant_id, role, state, id);
CREATE INDEX request_due ON ill.request (tenant_id, due_at) WHERE state = 'received' AND role = 'borrower' AND closed_at IS NULL;
CREATE INDEX request_closed_person ON ill.request (tenant_id, closed_at) WHERE role = 'borrower' AND anonymized_at IS NULL;

CREATE TABLE ill.event (                     -- nhật ký trạng thái: chỉ thêm
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id         uuid NOT NULL DEFAULT uuidv7(),
  request_id uuid NOT NULL,
  state      text NOT NULL CHECK (state IN ('requested','approved','shipped','received','returned','cancelled')),
  actor_kind text NOT NULL CHECK (actor_kind IN ('reader','staff')),
  actor_id   uuid,                           -- chỉ thủ thư: bảng này không sửa được, nên không giữ mã bạn đọc để còn ẩn danh
  at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_actor CHECK ((actor_kind = 'staff') = (actor_id IS NOT NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES ill.request,
  FOREIGN KEY (tenant_id, actor_id) REFERENCES iam.person
);
CREATE INDEX event_request ON ill.event (tenant_id, request_id, id);
CREATE TRIGGER event_append_only BEFORE UPDATE OR DELETE ON ill.event
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

-- Thứ tự trạng thái. API đã kiểm trước; đây là hàng rào cuối.
CREATE FUNCTION ill.request_in_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state = 'requested' THEN RETURN NEW; END IF;
  ELSIF (OLD.state, NEW.state) IN (('requested','approved'), ('approved','shipped'), ('shipped','received'), ('received','returned'),
                                   ('requested','cancelled'), ('approved','cancelled')) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ill request state out of order' USING ERRCODE = 'UL207';
END $$;
CREATE TRIGGER request_in_order_insert BEFORE INSERT ON ill.request
  FOR EACH ROW EXECUTE FUNCTION ill.request_in_order();
CREATE TRIGGER request_in_order_update BEFORE UPDATE ON ill.request
  FOR EACH ROW WHEN (OLD.state <> NEW.state) EXECUTE FUNCTION ill.request_in_order();

-- Một cuốn không thể vừa cho bạn đọc mượn vừa cho đối tác mượn. Hai trigger cùng mã UL206, khoá dòng catalog.item trước khi
-- kiểm như các trigger ở 40-circulation.sql, nên hai giao dịch đến cùng lúc phải lần lượt.
CREATE FUNCTION ill.request_item_free() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM FROM catalog.item WHERE tenant_id = NEW.tenant_id AND id = NEW.item_id FOR UPDATE;
  IF EXISTS (SELECT FROM circulation.loan WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND returned_at IS NULL) THEN
    RAISE EXCEPTION 'item is not free to lend out' USING ERRCODE = 'UL206', DETAIL = 'on_loan';
  END IF;
  IF EXISTS (SELECT FROM circulation.hold WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND state = 'ready') THEN
    RAISE EXCEPTION 'item is not free to lend out' USING ERRCODE = 'UL206', DETAIL = 'held';
  END IF;
  IF EXISTS (SELECT FROM circulation.transfer
              WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND state IN ('requested','in_transit')) THEN
    RAISE EXCEPTION 'item is not free to lend out' USING ERRCODE = 'UL206', DETAIL = 'in_transit';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER request_item_free BEFORE INSERT OR UPDATE OF state, item_id ON ill.request
  FOR EACH ROW WHEN (NEW.item_id IS NOT NULL AND NEW.state IN ('approved','shipped')) EXECUTE FUNCTION ill.request_item_free();

CREATE FUNCTION ill.loan_not_lent_out() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM FROM catalog.item WHERE tenant_id = NEW.tenant_id AND id = NEW.item_id FOR UPDATE;
  -- 'received' cũng chặn: đối tác đã nhận sách nên sách không có ở thư viện, tới khi ghi 'returned'.
  IF EXISTS (SELECT FROM ill.request WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
                AND role = 'lender' AND state IN ('approved','shipped','received')) THEN
    RAISE EXCEPTION 'item is lent to another library' USING ERRCODE = 'UL206';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER loan_not_lent_out BEFORE INSERT ON circulation.loan
  FOR EACH ROW WHEN (NEW.returned_at IS NULL) EXECUTE FUNCTION ill.loan_not_lent_out();

-- Bạn đọc nhờ mượn gì là dữ liệu cá nhân. Hàng rào cuối, kể cả khi mã quên điều kiện WHERE: chỉ chính bạn đọc và thủ thư liên thư
-- viện của cơ sở đó thấy. Yêu cầu cho mượn không có bạn đọc nào, và quầy phải thấy thì trigger loan_not_lent_out mới chặn được.
CREATE POLICY owner_only ON ill.request
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid);
-- Bạn đọc xoá dữ liệu của mình: được bỏ liên kết và đánh dấu đã ẩn danh, không được sửa gì khác thành NULL.
-- UPDATE đòi cả dòng mới phải qua chính sách đọc, nên dòng đã ẩn danh (không còn người nào) phải đọc được.
CREATE POLICY anonymised_read ON ill.request FOR SELECT USING (person_id IS NULL AND anonymized_at IS NOT NULL);
CREATE POLICY anonymise_own ON ill.request FOR UPDATE
  USING (person_id = nullif(current_setting('app.person_id', true), '')::uuid)
  WITH CHECK (person_id IS NULL AND anonymized_at IS NOT NULL);
CREATE POLICY lender_read ON ill.request FOR SELECT USING (role = 'lender');
CREATE POLICY librarian ON ill.request
  USING (EXISTS (SELECT FROM iam.role_grant g
                  WHERE g.tenant_id = request.tenant_id AND g.role = 'ill_librarian'
                    AND g.person_id = nullif(current_setting('app.person_id', true), '')::uuid
                    AND (g.library_id IS NULL OR request.library_id IS NULL OR g.library_id = request.library_id)
                    AND (g.expires_at IS NULL OR g.expires_at > now())));
-- Việc nền (nhắc hạn, ẩn danh) chạy bằng tài khoản worker, vẫn trong một trường.
CREATE POLICY worker_upkeep ON ill.request
  USING (pg_has_role('unilib_worker', 'MEMBER'));
-- Thấy yêu cầu nào thì thấy nhật ký của yêu cầu đó.
CREATE POLICY with_request ON ill.event
  USING (EXISTS (SELECT FROM ill.request r WHERE r.tenant_id = event.tenant_id AND r.id = event.request_id));
