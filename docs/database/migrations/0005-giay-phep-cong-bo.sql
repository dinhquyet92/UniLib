-- Repository chuẩn (docs/dac-ta/repo-chuan.md): bảng thông tin giấy phép công bố. Chỉ thêm bảng mới, bản cũ chạy như không có gì.
CREATE TABLE access.licence_rights (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  licence_id  uuid NOT NULL,
  rights_uri  text CHECK (rights_uri ~ '^https?://'),
  statement   jsonb,
  holder      text,
  PRIMARY KEY (tenant_id, licence_id),
  FOREIGN KEY (tenant_id, licence_id) REFERENCES access.licence ON DELETE CASCADE
);
