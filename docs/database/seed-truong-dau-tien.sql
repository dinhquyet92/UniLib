-- Tạo trường đầu tiên cùng nhận diện mặc định: phong cách A "học thuật, trang trọng"
-- mà nhà trường đã chọn. Chạy bằng tài khoản quản trị, sau `pnpm db:apply`:
--
--   psql -v ON_ERROR_STOP=1 -v ma=truong1 -v ten='Trường Đại học ...' \
--        -v ten_mien=lib.truong.edu.vn -f docs/database/seed-truong-dau-tien.sql
--
-- Có tiền tố handle đã đăng ký thì thêm -v tien_to=20.500.xxxxx. Thêm sau cũng được, bằng
-- UPDATE tenancy.tenant SET handle_prefix = ...: worker sẽ cấp handle cho tài liệu đã công bố.
-- Không tự nghĩ ra tiền tố: handle đã phát đi thì không đổi được nữa.
--
-- Tên miền được coi là đã xác minh, vì người chạy lệnh này quản lý máy chủ.
-- Chạy lại lần hai sẽ báo lỗi trùng và không thay đổi gì.
\set ON_ERROR_STOP 1
BEGIN;

\if :{?tien_to} \else
  \set tien_to ''
\endif
INSERT INTO tenancy.tenant (slug, name, status, handle_prefix)
VALUES (:'ma', :'ten', 'active', nullif(:'tien_to', ''))
RETURNING id AS tenant_id \gset
INSERT INTO tenancy.domain (domain, tenant_id, app, is_primary, verified_at)
VALUES (lower(:'ten_mien'), :'tenant_id', 'web', true, now()),
       ('admin.' || lower(:'ten_mien'), :'tenant_id', 'admin', true, now()),  -- ứng dụng thủ thư
       -- Nơi phát nội dung số. Phải cùng tên miền gốc với cổng, nếu không trình duyệt chặn cookie.
       ('media.' || lower(:'ten_mien'), :'tenant_id', 'media', true, now()),
       -- Kho cho LMS và bên thu thập (docs/08-tuong-thich-dspace.md).
       ('kho.' || lower(:'ten_mien'), :'tenant_id', 'repo', true, now());

SELECT set_config('app.tenant_id', :'tenant_id', true) \g /dev/null
INSERT INTO platform.brand (version, status, published_at, school_name, library_name,
                            primary_color, accent_color, heading_font, corner)
VALUES (1, 'published', now(), jsonb_build_object('vi', :'ten'), '{"vi": "Thư viện UniLib"}',
        '#6b1426', '#e8c987', 'serif', 'square');

COMMIT;
