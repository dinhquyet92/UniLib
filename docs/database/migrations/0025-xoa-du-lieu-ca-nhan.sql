-- Xoá và ẩn danh dữ liệu cá nhân (docs/dac-ta/phap-ly-vn.md, mục 3.3, 5). Mở rộng: nới NOT NULL, thêm cột và bảng.

ALTER TABLE access.digital_loan ALTER COLUMN person_id DROP NOT NULL;
ALTER TABLE access.digital_loan ADD CONSTRAINT digital_loan_check1 CHECK (person_id IS NOT NULL OR ended_at IS NOT NULL);
ALTER TABLE space.booking ALTER COLUMN person_id DROP NOT NULL;
ALTER TABLE space.booking ADD CONSTRAINT booking_check CHECK (person_id IS NOT NULL OR state <> 'booked');

ALTER TABLE privacy.request
  ADD COLUMN erase_requested_by uuid,
  ADD COLUMN erase_approved_by uuid,
  ADD COLUMN erase_summary jsonb,
  ADD FOREIGN KEY (tenant_id, erase_requested_by) REFERENCES iam.person,
  ADD FOREIGN KEY (tenant_id, erase_approved_by) REFERENCES iam.person,
  ADD CONSTRAINT two_people CHECK (erase_approved_by IS NULL OR erase_approved_by <> erase_requested_by);

CREATE TABLE privacy.erased_identity (
  tenant_id  uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  code_hash  bytea NOT NULL CHECK (length(code_hash) = 32),
  request_id uuid,
  erased_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, code_hash),
  FOREIGN KEY (tenant_id, request_id) REFERENCES privacy.request
);
