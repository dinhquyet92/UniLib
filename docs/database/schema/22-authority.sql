-- Kiểm soát tên tác giả, đề mục (docs/dac-ta/ill-nhan-authority.md, mục 3.3). Tầng 22: sau catalog, trước repository.
-- Bảng gốc catalog.authority ở 20-catalog.sql; ở đây chỉ có phần mở rộng, tham chiếu và nhật ký gộp.

CREATE TABLE catalog.authority_ext (         -- dữ liệu mở rộng 1:1; không có dòng nghĩa là chưa ai bổ sung gì
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  authority_id uuid NOT NULL,
  source       text NOT NULL DEFAULT 'local' CHECK (source IN ('local','marc','viaf','lcsh')),
  source_ref   text,
  same_as      text[] NOT NULL DEFAULT '{}',   -- uri khác của cùng người, cùng đề mục (gồm uri của biểu ghi đã gộp vào)
  note         text,                           -- ghi chú nội bộ
  scope_note   text,                           -- phạm vi dùng của đề mục
  marc         jsonb,                          -- bản MARC authority gốc, nếu nhập từ tệp
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  PRIMARY KEY (tenant_id, authority_id),
  FOREIGN KEY (tenant_id, authority_id) REFERENCES catalog.authority ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES iam.person ON DELETE SET NULL (updated_by)
);

CREATE TABLE catalog.authority_ref (         -- "xem thêm"; mã ghi cả hai chiều trong cùng giao dịch
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  from_id   uuid NOT NULL,
  to_id     uuid NOT NULL,
  kind      text NOT NULL CHECK (kind IN ('see_also','broader','narrower')),   -- to_id là gì của from_id
  PRIMARY KEY (tenant_id, from_id, to_id),   -- hai tên chỉ có một quan hệ
  CONSTRAINT authority_ref_not_self CHECK (from_id <> to_id),
  FOREIGN KEY (tenant_id, from_id) REFERENCES catalog.authority ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, to_id) REFERENCES catalog.authority ON DELETE CASCADE
);
CREATE INDEX authority_ref_back ON catalog.authority_ref (tenant_id, to_id);

-- Một lần gộp from vào into, đủ dữ liệu để hoàn tác. from_id và into_id cố ý không có khoá ngoại: from bị xoá khi gộp,
-- into có thể bị gộp tiếp vào nơi khác.
CREATE TABLE catalog.authority_merge (
  tenant_id            uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id                   uuid NOT NULL DEFAULT uuidv7(),
  kind                 text NOT NULL CHECK (kind IN ('person','organization','subject')),
  from_id              uuid NOT NULL,
  into_id              uuid NOT NULL,
  from_snapshot        jsonb NOT NULL,       -- nguyên dòng authority, authority_ext và tham chiếu của from
  into_variants_before text[] NOT NULL,
  added                jsonb NOT NULL,       -- những gì lần gộp này thêm vào into; hoàn tác chỉ lấy lại đúng phần đó
  state                text NOT NULL DEFAULT 'applied' CHECK (state IN ('applied','undone')),
  counts               jsonb NOT NULL,
  merged_by            uuid NOT NULL,
  merged_at            timestamptz NOT NULL DEFAULT now(),
  undone_by            uuid,
  undone_at            timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT authority_merge_not_self CHECK (from_id <> into_id),
  CONSTRAINT authority_merge_undone CHECK ((state = 'undone') = (undone_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, merged_by) REFERENCES iam.person,
  FOREIGN KEY (tenant_id, undone_by) REFERENCES iam.person
);
CREATE UNIQUE INDEX authority_merge_one_applied ON catalog.authority_merge (tenant_id, from_id) WHERE state = 'applied';
CREATE INDEX authority_merge_into ON catalog.authority_merge (tenant_id, into_id) WHERE state = 'applied';
CREATE INDEX authority_merge_recent ON catalog.authority_merge (tenant_id, merged_at DESC, id DESC);

-- Từng liên kết trỏ tới from lúc gộp. Biểu ghi bị xoá thì dòng của nó đi theo: không còn gì để trả lại.
CREATE TABLE catalog.authority_merge_link (
  tenant_id          uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  merge_id           uuid NOT NULL,
  relation           text NOT NULL CHECK (relation IN ('contribution','subject')),
  instance_id        uuid NOT NULL,
  position           smallint NOT NULL DEFAULT 0,       -- chỗ của người trong biểu ghi; đề mục thì luôn là 0
  display_name       text,                              -- tên ghi trên tài liệu lúc gộp: để nhận ra chỗ đã bị sửa tay
  was_linked_to_into boolean NOT NULL DEFAULT false,    -- biểu ghi đã có sẵn đề mục into: hoàn tác không được gỡ nó
  PRIMARY KEY (tenant_id, merge_id, relation, instance_id, position),
  CONSTRAINT authority_merge_link_shape CHECK ((relation = 'contribution') = (display_name IS NOT NULL)),
  FOREIGN KEY (tenant_id, merge_id) REFERENCES catalog.authority_merge ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE
);
CREATE INDEX authority_merge_link_instance ON catalog.authority_merge_link (tenant_id, instance_id);

-- Khung phân loại do trường tự nhập (mục 3.3.6); không đóng gói bảng DDC, UDC.
CREATE TABLE catalog.class_scheme (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  code      text NOT NULL CHECK (code IN ('ddc','udc','local')),
  name      text NOT NULL,
  PRIMARY KEY (tenant_id, code)
);
CREATE TABLE catalog.class_node (
  tenant_id       uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  scheme          text NOT NULL,
  notation        text NOT NULL,
  caption         text NOT NULL,
  parent_notation text,
  PRIMARY KEY (tenant_id, scheme, notation),
  CONSTRAINT class_node_not_self CHECK (parent_notation <> notation),
  FOREIGN KEY (tenant_id, scheme) REFERENCES catalog.class_scheme ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, scheme, parent_notation) REFERENCES catalog.class_node
);
CREATE INDEX class_node_children ON catalog.class_node (tenant_id, scheme, parent_notation);
