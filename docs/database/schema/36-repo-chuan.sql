-- Repository chuẩn (docs/dac-ta/repo-chuan.md): thông tin giấy phép công bố cho bạn đọc và bên thu thập.

-- Địa chỉ giấy phép (Creative Commons, RightsStatements.org...), câu bản quyền và chủ sở hữu của một giấy phép.
-- Tách khỏi access.licence để không đổi bảng đã đóng băng; không có dòng nghĩa là chưa khai báo, không đoán.
CREATE TABLE access.licence_rights (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  licence_id  uuid NOT NULL,
  rights_uri  text CHECK (rights_uri ~ '^https?://'),
  statement   jsonb,                         -- câu bản quyền theo ngôn ngữ: {"vi": "...", "en": "..."}
  holder      text,
  PRIMARY KEY (tenant_id, licence_id),
  FOREIGN KEY (tenant_id, licence_id) REFERENCES access.licence ON DELETE CASCADE
);
