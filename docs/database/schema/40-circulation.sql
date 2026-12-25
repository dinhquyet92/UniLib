-- Mượn trả bản in, đặt trước, sổ phí phạt (docs/14).

CREATE SCHEMA circulation;

CREATE TABLE circulation.rule (              -- chính sách mượn là dữ liệu, không phải code
  tenant_id     uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id            uuid NOT NULL DEFAULT uuidv7(),
  library_id    uuid,                        -- NULL = mọi cơ sở
  affiliation   text,                        -- NULL = mọi nhóm
  loan_type     text,                        -- NULL = mọi loại
  priority      integer NOT NULL,            -- số lớn thắng
  max_loans     integer NOT NULL CHECK (max_loans >= 0),
  loan_days     integer NOT NULL CHECK (loan_days >= 0),
  max_renewals  integer NOT NULL CHECK (max_renewals >= 0),
  fine_per_day  numeric(12,0) NOT NULL DEFAULT 0 CHECK (fine_per_day >= 0),
  fine_cap      numeric(12,0) CHECK (fine_cap >= 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library
);

CREATE TABLE circulation.loan (
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  item_id        uuid NOT NULL,
  person_id      uuid,                        -- NULL sau khi ẩn danh hoá lịch sử
  library_id     uuid NOT NULL,
  checked_out_at timestamptz NOT NULL DEFAULT now(),
  due_at         timestamptz NOT NULL,
  returned_at    timestamptz,
  renewals       integer NOT NULL DEFAULT 0,
  rule_snapshot  jsonb NOT NULL,              -- luật áp dụng lúc mượn, tránh đổi hồi tố
  CHECK (person_id IS NOT NULL OR returned_at IS NOT NULL),
  CHECK (returned_at IS NULL OR returned_at >= checked_out_at),
  CHECK (renewals >= 0),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library
);
CREATE UNIQUE INDEX one_open_loan_per_item       -- một cuốn không thể ở hai nơi
  ON circulation.loan (tenant_id, item_id) WHERE returned_at IS NULL;
CREATE INDEX ON circulation.loan (tenant_id, person_id) WHERE returned_at IS NULL;
CREATE INDEX ON circulation.loan (tenant_id, due_at)    WHERE returned_at IS NULL;

CREATE TABLE circulation.hold (              -- hàng đợi đặt trước, theo ấn bản
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  instance_id    uuid NOT NULL,
  person_id      uuid NOT NULL,
  pickup_library uuid NOT NULL,
  item_id        uuid,                          -- gán khi có sách
  state          text NOT NULL DEFAULT 'waiting' CHECK (state IN
                 ('waiting','ready','fulfilled','expired','cancelled')),
  placed_at      timestamptz NOT NULL DEFAULT now(),
  pickup_until   timestamptz,
  CHECK (state <> 'ready' OR (item_id IS NOT NULL AND pickup_until IS NOT NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance,
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, pickup_library) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item
);
CREATE UNIQUE INDEX one_active_hold
  ON circulation.hold (tenant_id, instance_id, person_id) WHERE state IN ('waiting','ready');
CREATE UNIQUE INDEX one_ready_hold_per_item
  ON circulation.hold (tenant_id, item_id) WHERE state = 'ready';
CREATE INDEX hold_queue ON circulation.hold (tenant_id, instance_id, placed_at) WHERE state = 'waiting';

CREATE TABLE circulation.ledger (            -- sổ cái phí phạt: chỉ thêm, không sửa
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  person_id    uuid NOT NULL,
  loan_id      uuid,
  kind         text NOT NULL CHECK (kind IN ('fine','lost_fee','payment','waiver')),
  amount       numeric(12,0) NOT NULL,       -- VND; dương = nợ, âm = giảm nợ
  external_ref text,                         -- mã giao dịch bên tài chính
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind IN ('fine','lost_fee') AND amount > 0) OR
         (kind IN ('payment','waiver') AND amount < 0)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, loan_id) REFERENCES circulation.loan,
  UNIQUE (tenant_id, external_ref),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person
);
CREATE INDEX ON circulation.ledger (tenant_id, person_id);
CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON circulation.ledger
  FOR EACH ROW EXECUTE FUNCTION platform.reject_change();

-- Các con số mặc định là giả định, sửa theo quy chế của trường.
ALTER TABLE circulation.rule
  ADD COLUMN max_holds        integer       NOT NULL DEFAULT 5 CHECK (max_holds >= 0),
  ADD COLUMN hold_pickup_days integer       NOT NULL DEFAULT 3 CHECK (hold_pickup_days BETWEEN 1 AND 60),
  ADD COLUMN max_debt         numeric(12,0) NOT NULL DEFAULT 0 CHECK (max_debt >= 0),   -- nợ vượt mức này thì chặn mượn
  ADD COLUMN lost_fee         numeric(12,0) NOT NULL DEFAULT 0 CHECK (lost_fee >= 0),   -- gợi ý phí mất sách
  ADD CHECK (loan_days BETWEEN 0 AND 366),
  ADD CHECK (fine_cap IS NULL OR fine_cap >= fine_per_day);

-- Lượt mượn đóng vì trả hay vì mất. Có returned_at thì phải có outcome, và ngược lại.
ALTER TABLE circulation.loan
  ADD COLUMN outcome text CHECK (outcome IN ('returned','lost')),
  ADD CONSTRAINT loan_outcome CHECK ((returned_at IS NULL) = (outcome IS NULL));

ALTER TABLE circulation.ledger ADD COLUMN note text CHECK (length(note) <= 500);  -- lý do miễn giảm
-- Trả hai lần, hay hai quầy cùng nhận trả, không phạt hai lần.
CREATE UNIQUE INDEX one_fine_per_loan ON circulation.ledger (tenant_id, loan_id) WHERE kind = 'fine';
CREATE UNIQUE INDEX one_lost_fee_per_loan ON circulation.ledger (tenant_id, loan_id) WHERE kind = 'lost_fee';
CREATE INDEX ON circulation.hold (tenant_id, person_id) WHERE state IN ('waiting','ready');
CREATE INDEX ON circulation.hold (tenant_id, pickup_until) WHERE state = 'ready';
CREATE INDEX ON circulation.loan (tenant_id, returned_at) WHERE returned_at IS NOT NULL AND person_id IS NOT NULL;

-- Mượn liên cơ sở: một cuốn đi từ cơ sở này sang cơ sở khác, cho một lượt đặt trước hoặc (hold_id NULL) về lại cơ sở chủ.
CREATE TABLE circulation.transfer (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  item_id      uuid NOT NULL,
  from_library uuid NOT NULL,
  to_library   uuid NOT NULL,
  hold_id      uuid,
  state        text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','in_transit','received','cancelled')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  shipped_at   timestamptz,
  received_at  timestamptz,
  CHECK (from_library <> to_library),
  CHECK (state NOT IN ('in_transit','received') OR shipped_at IS NOT NULL),
  CHECK ((state = 'received') = (received_at IS NOT NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item,
  FOREIGN KEY (tenant_id, from_library) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, to_library) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, hold_id) REFERENCES circulation.hold
);
CREATE UNIQUE INDEX one_open_transfer_per_item ON circulation.transfer (tenant_id, item_id) WHERE state IN ('requested','in_transit');
CREATE UNIQUE INDEX one_open_transfer_per_hold ON circulation.transfer (tenant_id, hold_id) WHERE state IN ('requested','in_transit');

-- Cuốn đang được mượn hay đang giữ cho người đặt trước thì không điều chuyển được.
CREATE FUNCTION circulation.transfer_item_free() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM FROM catalog.item WHERE tenant_id = NEW.tenant_id AND id = NEW.item_id FOR UPDATE;
  IF EXISTS (SELECT FROM circulation.loan WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND returned_at IS NULL)
     OR EXISTS (SELECT FROM circulation.hold WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND state = 'ready') THEN
    RAISE EXCEPTION 'item is not free to move' USING ERRCODE = 'UL205';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER transfer_item_free BEFORE INSERT ON circulation.transfer
  FOR EACH ROW EXECUTE FUNCTION circulation.transfer_item_free();

-- Cuốn đang giữ cho người đặt trước thì không ai khác mượn được, và cuốn đang được mượn thì không giữ cho ai được.
-- Cả hai trigger khoá dòng catalog.item trước khi kiểm, nên hai giao dịch đến cùng lúc phải lần lượt.
CREATE FUNCTION circulation.hold_ready_not_on_loan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM FROM catalog.item WHERE tenant_id = NEW.tenant_id AND id = NEW.item_id AND instance_id = NEW.instance_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'hold item belongs to another instance' USING ERRCODE = 'UL203';
  END IF;
  IF EXISTS (SELECT FROM circulation.loan
              WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND returned_at IS NULL) THEN
    RAISE EXCEPTION 'item is on loan' USING ERRCODE = 'UL202';
  END IF;
  IF EXISTS (SELECT FROM circulation.transfer
              WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND state IN ('requested','in_transit')) THEN
    RAISE EXCEPTION 'item is in transit' USING ERRCODE = 'UL204';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hold_ready_not_on_loan BEFORE INSERT OR UPDATE OF state, item_id ON circulation.hold
  FOR EACH ROW WHEN (NEW.state = 'ready') EXECUTE FUNCTION circulation.hold_ready_not_on_loan();

CREATE FUNCTION circulation.loan_not_held_for_other() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM FROM catalog.item WHERE tenant_id = NEW.tenant_id AND id = NEW.item_id FOR UPDATE;
  IF EXISTS (SELECT FROM circulation.hold
              WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND state = 'ready'
                AND person_id IS DISTINCT FROM NEW.person_id) THEN
    RAISE EXCEPTION 'item is held for another reader' USING ERRCODE = 'UL201';
  END IF;
  IF EXISTS (SELECT FROM circulation.transfer
              WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id AND state IN ('requested','in_transit')) THEN
    RAISE EXCEPTION 'item is in transit' USING ERRCODE = 'UL204';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER loan_not_held_for_other BEFORE INSERT OR UPDATE OF item_id ON circulation.loan
  FOR EACH ROW WHEN (NEW.returned_at IS NULL) EXECUTE FUNCTION circulation.loan_not_held_for_other();

-- Nhắc hạn (docs/dac-ta/circulation-nang-cao.md). remind_days: nhắc trước hạn mấy ngày, 0 là không nhắc.
ALTER TABLE circulation.rule ADD COLUMN remind_days integer NOT NULL DEFAULT 2 CHECK (remind_days BETWEEN 0 AND 30);
-- Hạn trả đã phát sự kiện nhắc. Gia hạn đổi due_at nên được nhắc lại.
ALTER TABLE circulation.loan
  ADD COLUMN due_soon_for timestamptz,
  ADD COLUMN overdue_for  timestamptz;

-- Ngày cơ sở đóng cửa: hạn trả, hạn lấy sách lùi qua các ngày này, và không tính tiền phạt (docs/dac-ta/circulation-nang-cao.md).
CREATE TABLE circulation.calendar (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  library_id uuid NOT NULL,
  day        date NOT NULL,
  note       text CHECK (length(note) <= 200),
  PRIMARY KEY (tenant_id, library_id, day),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library
);

-- Ghi đè chặn tại quầy: thủ thư xin, người khác duyệt, dùng cho đúng một lượt mượn (docs/dac-ta/circulation-nang-cao.md).
CREATE TABLE circulation.override (
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  person_id    uuid NOT NULL,
  item_id      uuid NOT NULL,
  blocks       text[] NOT NULL CHECK (cardinality(blocks) > 0 AND blocks <@ ARRAY['has_debt','has_overdue','limit_reached']),
  reason       text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  state        text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected','used')),
  decided_by   uuid,
  decided_at   timestamptz,
  loan_id      uuid,
  CHECK ((state = 'pending') = (decided_by IS NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (state NOT IN ('approved','used') OR decided_by <> requested_by),   -- không tự duyệt
  CHECK ((state = 'used') = (loan_id IS NOT NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item,
  FOREIGN KEY (tenant_id, requested_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, decided_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, loan_id) REFERENCES circulation.loan
);
CREATE UNIQUE INDEX one_open_override ON circulation.override (tenant_id, person_id, item_id) WHERE state IN ('pending','approved');
CREATE INDEX ON circulation.override (tenant_id, requested_at);
