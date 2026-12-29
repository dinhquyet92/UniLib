-- Sửa metadata hàng loạt (docs/dac-ta/bao-quan-thong-ke.md, mục 3.5): chọn, xem trước, áp theo lô, hoàn tác.
-- Cùng schema `preservation` với tệp 32 (fixity); tệp này không tham chiếu bảng nào của tệp 32.

CREATE SCHEMA IF NOT EXISTS preservation;

CREATE TABLE preservation.bulk_edit (         -- một lượt sửa: chọn tập biểu ghi và danh sách thao tác cố định
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  id           uuid NOT NULL DEFAULT uuidv7(),
  created_by   uuid,
  selection    jsonb NOT NULL,                 -- bộ lọc hoặc danh sách mã đã dán, để người sau đọc lại lượt này
  operations   jsonb NOT NULL,                 -- danh mục thao tác đã kiểm, không phải câu lệnh tự do
  instance_ids uuid[] NOT NULL,                -- tập biểu ghi đã chốt lúc tạo
  state        text NOT NULL DEFAULT 'draft'
               CHECK (state IN ('draft','previewed','applying','applied','undoing','undone')),
  snapshot     jsonb,                          -- updated_at của biểu ghi sẽ đổi, lúc xem trước: khoá lạc quan khi áp
  preview      jsonb,                          -- số đếm lúc xem trước: total, changed, unchanged, errors
  previewed_at timestamptz,
  applied_by   uuid,
  applied_at   timestamptz,                    -- lúc bấm Áp dụng
  finished_at  timestamptz,                    -- lúc lô cuối xong; hoàn tác được 30 ngày tính từ đây
  undone_by    uuid,
  undone_at    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES iam.person ON DELETE SET NULL (created_by),
  FOREIGN KEY (tenant_id, applied_by) REFERENCES iam.person ON DELETE SET NULL (applied_by),
  FOREIGN KEY (tenant_id, undone_by) REFERENCES iam.person ON DELETE SET NULL (undone_by),
  CONSTRAINT bulk_edit_size CHECK (cardinality(instance_ids) BETWEEN 1 AND 5000),
  CONSTRAINT bulk_edit_ops CHECK (jsonb_typeof(operations) = 'array' AND jsonb_array_length(operations) BETWEEN 1 AND 10),
  CONSTRAINT bulk_edit_applied CHECK ((state IN ('draft','previewed')) = (applied_at IS NULL)),
  CONSTRAINT bulk_edit_snapshot CHECK (state = 'draft' OR snapshot IS NOT NULL)
);
CREATE INDEX bulk_edit_recent ON preservation.bulk_edit (tenant_id, created_at DESC, id);
CREATE INDEX bulk_edit_working ON preservation.bulk_edit (tenant_id, created_at) WHERE state IN ('applying','undoing');

CREATE TABLE preservation.bulk_change (       -- một biểu ghi trong một lượt: trước, sau, và vì sao bỏ qua
  tenant_id    uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  bulk_edit_id uuid NOT NULL,
  instance_id  uuid NOT NULL,
  state        text NOT NULL DEFAULT 'pending'
               CHECK (state IN ('pending','applied','unchanged','conflict','error','undone','undo_conflict')),
  seen_at      timestamptz NOT NULL,           -- updated_at của biểu ghi lúc xem trước
  before       jsonb,                          -- chỉ các trường đã sửa, giá trị cũ
  after        jsonb,                          -- cùng các trường, giá trị mới
  message      text CHECK (length(message) <= 500),
  applied_at   timestamptz,
  undone_at    timestamptz,
  PRIMARY KEY (tenant_id, bulk_edit_id, instance_id),
  FOREIGN KEY (tenant_id, bulk_edit_id) REFERENCES preservation.bulk_edit ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES catalog.instance ON DELETE CASCADE,
  CONSTRAINT bulk_change_applied CHECK ((state IN ('applied','undone','undo_conflict')) = (before IS NOT NULL AND after IS NOT NULL AND applied_at IS NOT NULL))
);
-- Hoàn tác chỉ lượt gần nhất của mỗi biểu ghi: tìm lượt áp sau một lượt khác.
CREATE INDEX bulk_change_instance ON preservation.bulk_change (tenant_id, instance_id, applied_at) WHERE state = 'applied';
CREATE INDEX bulk_change_todo ON preservation.bulk_change (tenant_id, bulk_edit_id, state);
