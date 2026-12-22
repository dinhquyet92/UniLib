#!/usr/bin/env bash
# Kiểm tra ranh giới giữa các trường và cấu hình thương hiệu trên một cụm
# PostgreSQL 18 TRỐNG, tài khoản superuser (đặt PGHOST, PGPORT, PGUSER như psql).
# Tạo CSDL unilib_control, unilib_mau1, unilib_mau2 và vai trò app_*; xoá khi xong.
set -euo pipefail
cd "$(dirname "$0")"
Q() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }
pass=0
ok()   { pass=$((pass + 1)); echo "OK   $1"; }
bad()  { echo "SAI  $1" >&2; exit 1; }
eq()   { [ "$2" = "$3" ] && ok "$1" || bad "$1: nhận '$2', mong đợi '$3'"; }
fail() { # nhãn, mã lỗi hoặc đoạn thông báo mong đợi, rồi tham số psql
  local label=$1 want=$2 out; shift 2
  if out=$(Q -v VERBOSITY=verbose "$@" 2>&1); then bad "$label: đáng lẽ phải bị từ chối"; fi
  grep -qF -- "$want" <<<"$out" && ok "$label" || bad "$label: $out"
}
if [ "$(Q -d postgres -c "SELECT count(*) FROM pg_database WHERE datname IN ('unilib_control','unilib_mau1','unilib_mau2')")" != 0 ]; then
  echo "Đã có CSDL trùng tên, dừng lại để không xoá nhầm." >&2; exit 2
fi
cleanup() {
  for d in unilib_control unilib_mau1 unilib_mau2; do Q -d postgres -c "DROP DATABASE IF EXISTS $d WITH (FORCE)" 2>/dev/null; done
  for r in app_router app_mau1 app_mau2; do Q -d postgres -c "DROP ROLE IF EXISTS $r" 2>/dev/null; done
}
trap cleanup EXIT

Q -d postgres -c "CREATE DATABASE unilib_control"
Q -d unilib_control -f control.sql 2>/dev/null
Q -d postgres -c "CREATE ROLE app_router LOGIN"
Q -d postgres -c "REVOKE CONNECT ON DATABASE unilib_control FROM PUBLIC"
Q -d unilib_control -c "GRANT CONNECT ON DATABASE unilib_control TO app_router; GRANT USAGE ON SCHEMA control TO app_router; GRANT SELECT ON control.route TO app_router"
for t in mau1 mau2; do
  Q -d postgres -c "CREATE DATABASE unilib_$t" -c "CREATE ROLE app_$t LOGIN" -c "REVOKE CONNECT ON DATABASE unilib_$t FROM PUBLIC" -c "GRANT CONNECT ON DATABASE unilib_$t TO app_$t"
  id=$(Q -d unilib_control -c "INSERT INTO control.tenant (slug, name, status) VALUES ('$t', 'Trường $t', 'active') RETURNING id")
  Q -d unilib_control -c "INSERT INTO control.tenant_domain VALUES ('lib.$t.example', '$id', 'web', true, now())"
  Q -d unilib_$t -f schema.sql
  Q -d unilib_$t -c "INSERT INTO platform.tenant_identity (tenant_id, slug) VALUES ('$id', '$t')" -c "GRANT USAGE ON SCHEMA platform TO app_$t; GRANT SELECT, INSERT, UPDATE ON platform.brand TO app_$t; GRANT SELECT ON platform.tenant_identity TO app_$t"
done
M1="-U app_mau1 -d unilib_mau1"
new() { echo "INSERT INTO platform.brand (version, school_name, library_name, primary_color, accent_color) VALUES ($1, '{\"vi\":\"Trường\"}', '{\"vi\":\"Thư viện\"}', '$2', '$3')"; }
pub="UPDATE platform.brand SET status = 'archived' WHERE status = 'published'; UPDATE platform.brand SET status = 'published', published_at = now() WHERE version ="

# --- Ranh giới giữa các trường
eq   "Tên miền dẫn đúng CSDL của trường" "$(Q -U app_router -d unilib_control -c "SELECT db_name FROM control.route WHERE domain = 'LIB.mau2.example'")" unilib_mau2
fail "Tài khoản trường 1 không nối được CSDL trường 2" "permission denied for database" -U app_mau1 -d unilib_mau2 -c "SELECT 1"
fail "Tài khoản trường không nối được CSDL điều khiển" "permission denied for database" -U app_mau1 -d unilib_control -c "SELECT 1"
fail "Bộ định tuyến không đọc được bảng gốc" 42501 -U app_router -d unilib_control -c "SELECT * FROM control.tenant_integration"
fail "Thẻ nhận dạng sai trường bị CSDL từ chối" 23514 -d unilib_mau1 -c "UPDATE platform.tenant_identity SET slug = 'mau2'"
fail "Mỗi CSDL chỉ có một thẻ nhận dạng" 23505 -d unilib_mau1 -c "INSERT INTO platform.tenant_identity (tenant_id, slug) VALUES (uuidv7(), 'mau1')"
fail "Một tên miền không thuộc hai trường" 23505 -d unilib_control -c "INSERT INTO control.tenant_domain SELECT 'lib.mau1.example', id, 'web', false, now() FROM control.tenant WHERE slug = 'mau2'"
Q -d unilib_control -c "INSERT INTO control.tenant_domain SELECT 'moi.mau1.example', id, 'web', false, NULL FROM control.tenant WHERE slug = 'mau1'"
eq   "Tên miền chưa xác minh không được phục vụ" "$(Q -d unilib_control -c "SELECT count(*) FROM control.route WHERE domain = 'moi.mau1.example'")" 0
fail "Không đổi được slug" P0001 -d unilib_control -c "UPDATE control.tenant SET slug = 'khac' WHERE slug = 'mau1'"
fail "Không lưu được mật khẩu trong cấu hình" 23514 -d unilib_control -c "INSERT INTO control.tenant_integration SELECT id, 'oidc', '{\"client_secret\":\"x\"}' FROM control.tenant WHERE slug = 'mau1'"
fail "Quyền hỗ trợ không quá 4 giờ" 23514 -d unilib_control -c "INSERT INTO control.support_access (tenant_id, operator, approved_by, reason, expires_at) SELECT id, 'a', 'b', 'xem lỗi đồng bộ', now() + interval '1 day' FROM control.tenant WHERE slug = 'mau1'"

# --- Thương hiệu
eq   "Hàm tương phản: đen trên trắng là 21" "$(Q -d unilib_mau1 -c "SELECT round(platform.contrast('#000000', '#ffffff')::numeric, 2)")" 21.00
eq   "Hàm tương phản: #767676 trên trắng là 4,54" "$(Q -d unilib_mau1 -c "SELECT round(platform.contrast('#767676', '#ffffff')::numeric, 2)")" 4.54
Q $M1 -c "$(new 1 '#6b1426' '#e8c987')" -c "BEGIN; $pub 1; COMMIT"
Q $M1 -c "$(new 2 '#f5d76e' '#e8c987')"
fail "Màu chính quá nhạt không công bố được" brand_readable $M1 -c "BEGIN; $pub 2; COMMIT"
eq   "Công bố hỏng thì bản cũ vẫn chạy" "$(Q $M1 -c "SELECT version FROM platform.brand WHERE status = 'published'")" 1
fail "Không có hai bản nháp" one_draft_brand $M1 -c "$(new 3 '#123a63' '#e8c987')"
Q $M1 -c "UPDATE platform.brand SET primary_color = '#123a63' WHERE version = 2" -c "BEGIN; $pub 2; COMMIT"
fail "Không có hai bản đang dùng" one_published_brand $M1 -c "UPDATE platform.brand SET status = 'published' WHERE version = 1"
fail "Bản đã công bố không sửa được" P0001 $M1 -c "UPDATE platform.brand SET accent_color = '#ffffff' WHERE version = 2"
Q $M1 -c "BEGIN; $pub 1; COMMIT"
eq   "Quay lại được bản cũ" "$(Q $M1 -c "SELECT primary_color FROM platform.brand WHERE status = 'published'")" '#6b1426'
fail "Mã màu lạ bị từ chối (chống chèn CSS)" 23514 $M1 -c "$(new 9 'red;}body{' '#e8c987')"
eq   "Trường 2 không bị ảnh hưởng" "$(Q -U app_mau2 -d unilib_mau2 -c "SELECT count(*) FROM platform.brand")" 0
Q -d unilib_control -c "UPDATE control.tenant SET status = 'suspended' WHERE slug = 'mau1'"
eq   "Tạm dừng trường 1, trường 2 vẫn chạy" "$(Q -U app_router -d unilib_control -c "SELECT string_agg(slug, ',') FROM control.route")" mau2
echo "Đạt $pass kiểm tra."
