-- Tạo trường đầu tiên cùng nhận diện mặc định: phong cách A "học thuật, trang trọng"
-- mà nhà trường đã chọn. Chạy bằng tài khoản quản trị, sau schema.sql:
--
--   psql -v ON_ERROR_STOP=1 -v ma=truong1 -v ten='Trường Đại học ...' \
--        -v ten_mien=lib.truong.edu.vn -f docs/database/seed-truong-dau-tien.sql
--
-- Tên miền được coi là đã xác minh, vì người chạy lệnh này quản lý máy chủ.
-- Chạy lại lần hai sẽ báo lỗi trùng và không thay đổi gì.
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenancy.tenant (slug, name, status) VALUES (:'ma', :'ten', 'active')
RETURNING id AS tenant_id \gset
INSERT INTO tenancy.domain (domain, tenant_id, app, is_primary, verified_at)
VALUES (lower(:'ten_mien'), :'tenant_id', 'web', true, now()),
       ('admin.' || lower(:'ten_mien'), :'tenant_id', 'admin', true, now()),  -- ứng dụng thủ thư
       -- Nơi phát nội dung số. Phải cùng tên miền gốc với cổng, nếu không trình duyệt chặn cookie.
       ('media.' || lower(:'ten_mien'), :'tenant_id', 'media', true, now());

SELECT set_config('app.tenant_id', :'tenant_id', true) \g /dev/null
INSERT INTO platform.brand (version, status, published_at, school_name, library_name,
                            primary_color, accent_color, heading_font, corner)
VALUES (1, 'published', now(), jsonb_build_object('vi', :'ten'), '{"vi": "Thư viện UniLib"}',
        '#6b1426', '#e8c987', 'serif', 'square');

COMMIT;
