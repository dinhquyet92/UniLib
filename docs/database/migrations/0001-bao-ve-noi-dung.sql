-- Bản dựng trang của bản đọc (docs/dac-ta/bao-ve-noi-dung.md). Là tệp role 'page_images' trong repository.file, cùng
-- tài liệu số và phiên bản với bản 'reading'. file.processing = {"render": {...}, "outline": [{"title","page","children"}]}.
-- Mỗi trang là một khối ảnh WebP mã hoá AES-256-GCM ở bucket serving; ảnh chỉ giải mã được ở media-gateway.
CREATE TABLE repository.page_image (
  tenant_id uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  file_id   uuid NOT NULL,                     -- tệp role 'page_images'
  page      integer NOT NULL CHECK (page > 0),
  width     integer NOT NULL CHECK (width > 0),
  height    integer NOT NULL CHECK (height > 0),
  byte_size integer NOT NULL CHECK (byte_size > 0),   -- khối đã mã hoá
  PRIMARY KEY (tenant_id, file_id, page),
  FOREIGN KEY (tenant_id, file_id) REFERENCES repository.file ON DELETE CASCADE
);

-- Khoá dữ liệu (DEK) của một tệp page_images, đã bọc bằng khoá bọc (KEK) nằm ngoài CSDL, chỉ worker và media-gateway có.
-- Có dòng này mà không có KEK thì không mở được gì. revoked_at khác NULL (hoặc xoá dòng): ngừng phát ngay, dù khối còn trong kho.
CREATE TABLE repository.file_key (
  tenant_id   uuid NOT NULL DEFAULT tenancy.current_tenant() REFERENCES tenancy.tenant,
  file_id     uuid NOT NULL,
  kek_version integer NOT NULL CHECK (kek_version > 0),
  nonce       bytea NOT NULL CHECK (octet_length(nonce) = 12),
  wrapped     bytea NOT NULL CHECK (octet_length(wrapped) = 48),   -- 32 byte khoá + 16 byte tag
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  PRIMARY KEY (tenant_id, file_id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES repository.file ON DELETE CASCADE
);
