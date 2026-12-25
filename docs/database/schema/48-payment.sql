-- Thu phí bằng chuyển khoản (docs/dac-ta/payment.md).

CREATE SCHEMA payment;

-- Tài khoản nhận tiền của trường, mỗi trường một. Quản trị trường khai.
CREATE TABLE payment.account (
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  bank_bin       text NOT NULL CHECK (bank_bin ~ '^[0-9]{6}$'),
  bank_name      text NOT NULL CHECK (length(bank_name) BETWEEN 1 AND 100),
  account_number text NOT NULL CHECK (account_number ~ '^[0-9A-Z]{4,19}$'),
  account_name   text NOT NULL CHECK (length(account_name) BETWEEN 1 AND 100),
  prefix         text NOT NULL CHECK (prefix ~ '^[A-Z]{2,4}$'),   -- đầu của mã nộp phí
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Tên cột trong tệp sao kê của ngân hàng. Không có dòng thì theo mặc định trong mã.
CREATE TABLE payment.statement_format (
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  column_ref     text NOT NULL CHECK (length(column_ref) BETWEEN 1 AND 100),
  column_date    text NOT NULL CHECK (length(column_date) BETWEEN 1 AND 100),
  column_amount  text NOT NULL CHECK (length(column_amount) BETWEEN 1 AND 100),
  column_content text NOT NULL CHECK (length(column_content) BETWEEN 1 AND 100),
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person
);

-- Mã nộp phí cố định của mỗi bạn đọc.
CREATE TABLE payment.reference (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  person_id  uuid NOT NULL,
  code       text NOT NULL CHECK (code ~ '^[A-Z]{2,4}[2-9A-HJKMNP-Z]{8}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, person_id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person ON DELETE CASCADE
);

-- Mỗi khoản tiền vào, từ sao kê hay cổng thanh toán.
CREATE TABLE payment.transaction (
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  bank_bin       text NOT NULL,
  account_number text NOT NULL,
  bank_ref       text NOT NULL CHECK (length(bank_ref) BETWEEN 1 AND 100),
  amount         numeric(12,0) NOT NULL CHECK (amount > 0),
  content        text NOT NULL CHECK (length(content) <= 500),
  occurred_on    date NOT NULL,
  source         text NOT NULL CHECK (source IN ('statement','gateway')),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','posted','ignored')),
  reason         text,                                   -- vì sao còn chờ
  person_id      uuid,
  posted         numeric(12,0),                          -- phần đã ghi vào sổ phí
  ledger_id      uuid,
  note           text CHECK (length(note) <= 500),       -- lý do bỏ qua
  excess_note    text CHECK (length(excess_note) <= 500),-- đã xử lý tiền thừa thế nào
  imported_by    uuid,
  imported_at    timestamptz NOT NULL DEFAULT now(),
  resolved_by    uuid,
  resolved_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, bank_bin, account_number, bank_ref),  -- tải lại sao kê không ghi hai lần
  UNIQUE (tenant_id, ledger_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, ledger_id) REFERENCES circulation.ledger,
  FOREIGN KEY (tenant_id, imported_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, resolved_by) REFERENCES iam.person,
  CHECK (CASE WHEN status = 'posted'
              THEN posted IS NOT NULL AND ledger_id IS NOT NULL AND person_id IS NOT NULL AND posted > 0 AND posted <= amount
              ELSE posted IS NULL AND ledger_id IS NULL END),
  CHECK (status <> 'ignored' OR note IS NOT NULL),
  CHECK (excess_note IS NULL OR posted < amount)
);
CREATE INDEX ON payment.transaction (tenant_id, status, imported_at DESC);

-- Đã ghi vào sổ phí thì chỉ còn ghi được cách xử lý tiền thừa.
CREATE FUNCTION payment.keep_posted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR
     (to_jsonb(NEW) - ARRAY['excess_note','resolved_by','resolved_at']) <> (to_jsonb(OLD) - ARRAY['excess_note','resolved_by','resolved_at']) THEN
    RAISE EXCEPTION 'posted payment is immutable' USING ERRCODE = 'UL480';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER transaction_keep_posted BEFORE UPDATE OR DELETE ON payment.transaction
  FOR EACH ROW WHEN (OLD.status = 'posted') EXECUTE FUNCTION payment.keep_posted();
