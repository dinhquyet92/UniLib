-- Token máy cho API công khai (docs/dac-ta/api-cong-khai.md, mục 3.6): hạn dùng, người phụ trách, thay thế, phiên bản.
-- Chỉ thêm cột có mặc định hoặc cho phép NULL, bản cũ vẫn chạy.
ALTER TABLE iam.machine_client ADD COLUMN expires_at timestamptz;
ALTER TABLE iam.machine_client ADD COLUMN contact text CHECK (length(contact) <= 200);
ALTER TABLE iam.machine_client ADD COLUMN replaces_id uuid;
ALTER TABLE iam.machine_client ADD COLUMN version integer NOT NULL DEFAULT 1;
ALTER TABLE iam.machine_client ADD FOREIGN KEY (tenant_id, replaces_id) REFERENCES iam.machine_client;
ALTER TABLE iam.machine_client ADD CHECK (replaces_id IS DISTINCT FROM id);
