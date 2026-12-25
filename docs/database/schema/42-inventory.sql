-- Kiểm kê kho (docs/dac-ta/inventory.md, mục 5). Kiểm kê chỉ ghi nhận và báo chênh lệch, không đổi bản sách.

CREATE SCHEMA inventory;

CREATE TABLE inventory.session (             -- một đợt kiểm kê của một cơ sở
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  library_id   uuid NOT NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  shelf_prefix text CHECK (length(shelf_prefix) BETWEEN 1 AND 50),   -- NULL: cả cơ sở
  started_by   uuid NOT NULL,
  started_at   timestamptz NOT NULL DEFAULT now(),
  closed_by    uuid,
  closed_at    timestamptz,
  expected     integer CHECK (expected >= 0),                        -- số bản đáng lẽ trên kệ, lúc chốt
  CHECK ((closed_at IS NULL) = (closed_by IS NULL)),
  CHECK ((closed_at IS NULL) = (expected IS NULL)),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, library_id) REFERENCES iam.library,
  FOREIGN KEY (tenant_id, started_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, closed_by) REFERENCES iam.person
);
-- Một phạm vi chỉ có một đợt đang mở, để hai người không quét vào hai đợt khác nhau mà tưởng là một.
CREATE UNIQUE INDEX one_open_inventory ON inventory.session (tenant_id, library_id, coalesce(shelf_prefix, ''))
  WHERE closed_at IS NULL;

CREATE TABLE inventory.scan (                -- quét lại cùng mã thì cập nhật, không thêm dòng
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  session_id uuid NOT NULL,
  code       text NOT NULL CHECK (length(code) BETWEEN 1 AND 128),   -- mã vạch hoặc UID thẻ RFID, đúng như đầu đọc gửi
  item_id    uuid,                                                   -- NULL: mã không có trong hệ thống
  shelf      text CHECK (length(shelf) BETWEEN 1 AND 50),
  scanned_by uuid NOT NULL,
  scanned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, session_id, code),
  FOREIGN KEY (tenant_id, session_id) REFERENCES inventory.session ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item ON DELETE SET NULL (item_id),
  FOREIGN KEY (tenant_id, scanned_by) REFERENCES iam.person
);
CREATE INDEX ON inventory.scan (tenant_id, session_id, item_id);
CREATE INDEX ON inventory.scan (tenant_id, session_id, scanned_at DESC);

CREATE TABLE inventory.finding (             -- chênh lệch, chụp lại lúc chốt đợt
  tenant_id      uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id             uuid NOT NULL DEFAULT uuidv7(),
  session_id     uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN
                 ('missing','misplaced','wrong_library','on_loan','reserved','lost_found','unknown')),
  item_id        uuid,
  code           text NOT NULL,              -- mã đã quét, hoặc mã vạch của bản không thấy
  expected_shelf text,
  found_shelf    text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, session_id) REFERENCES inventory.session ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, item_id) REFERENCES catalog.item ON DELETE SET NULL (item_id)
);
CREATE INDEX ON inventory.finding (tenant_id, session_id, kind);

-- Hai view dùng chung cho lúc quét và lúc chốt, để hai nơi không lệch nhau. security_invoker: RLS theo người gọi.

-- Nhận xét từng mã đã quét. Một cuốn chỉ một loại, theo thứ tự trong CASE; NULL là đúng chỗ.
CREATE VIEW inventory.judged_scan WITH (security_invoker = true) AS
  SELECT s.tenant_id, s.session_id, s.code, s.item_id, c.title, i.barcode, s.shelf, i.shelf AS expected_shelf, s.scanned_at,
         CASE
           WHEN i.id IS NULL THEN 'unknown'
           WHEN i.library_id <> x.library_id THEN 'wrong_library'
           WHEN i.condition IN ('lost','withdrawn') THEN 'lost_found'
           WHEN EXISTS (SELECT FROM circulation.loan o
                         WHERE o.tenant_id = i.tenant_id AND o.item_id = i.id AND o.returned_at IS NULL) THEN 'on_loan'
           WHEN EXISTS (SELECT FROM circulation.hold h
                         WHERE h.tenant_id = i.tenant_id AND h.item_id = i.id AND h.state = 'ready') THEN 'reserved'
           WHEN lower(btrim(s.shelf)) <> lower(btrim(i.shelf)) THEN 'misplaced'
           WHEN x.shelf_prefix IS NOT NULL
                AND NOT starts_with(lower(coalesce(i.shelf, '')), lower(x.shelf_prefix)) THEN 'misplaced'
         END AS kind
    FROM inventory.scan s
    JOIN inventory.session x ON (x.tenant_id, x.id) = (s.tenant_id, s.session_id)
    LEFT JOIN catalog.item i ON (i.tenant_id, i.id) = (s.tenant_id, s.item_id)
    LEFT JOIN catalog.instance c ON (c.tenant_id, c.id) = (i.tenant_id, i.instance_id);

-- Bản đáng lẽ đang nằm trên kệ trong phạm vi của đợt: không đang mượn, không đang giữ, không vừa trả sau khi mở đợt.
CREATE VIEW inventory.expected_item WITH (security_invoker = true) AS
  SELECT x.tenant_id, x.id AS session_id, i.id AS item_id, i.barcode, i.shelf
    FROM inventory.session x
    JOIN catalog.item i ON (i.tenant_id, i.library_id) = (x.tenant_id, x.library_id)
   WHERE i.condition = 'normal'
     AND (x.shelf_prefix IS NULL OR starts_with(lower(coalesce(i.shelf, '')), lower(x.shelf_prefix)))
     AND NOT EXISTS (SELECT FROM circulation.loan o WHERE o.tenant_id = i.tenant_id AND o.item_id = i.id
                      AND (o.returned_at IS NULL OR o.returned_at >= x.started_at))
     AND NOT EXISTS (SELECT FROM circulation.hold h
                      WHERE h.tenant_id = i.tenant_id AND h.item_id = i.id AND h.state = 'ready');
