#!/usr/bin/env bash
# Kiểm PostgreSQL BÊN NGOÀI trước khi cài (docs/van-hanh/cai-dat.md, "Yêu cầu máy PostgreSQL").
# Kết nối lấy từ PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE, PGSSLMODE, PGSSLROOTCERT như psql;
# dùng tài khoản sẽ chạy baseline và migrate. Chỉ ĐỌC, không ghi gì. Thoát khác 0 nếu có mục HỎNG.
#   PGHOST=pg.noi-bo PGUSER=unilib_dba PGPASSWORD=... PGDATABASE=unilib PGSSLMODE=verify-full \
#     PGSSLROOTCERT=/duong/dan/ca.pem ops/cai-dat/kiem-postgres.sh
# Không có psql trên máy: docker run --rm -e PG... -v $PGSSLROOTCERT:$PGSSLROOTCERT:ro --entrypoint bash \
#     unilib/tools:dev ops/cai-dat/kiem-postgres.sh   (ảnh tools không chứa tệp này: gắn thêm -v "$PWD/ops:/app/ops:ro")
set -uo pipefail
fail=0
ok()   { echo "  đạt: $*"; }
warn() { echo "  CẢNH BÁO: $*"; }
bad()  { echo "  HỎNG: $*"; fail=1; }
q() { psql -X -qtAw -v ON_ERROR_STOP=1 -c "$1" 2>&1; }

command -v psql >/dev/null || { echo "Thiếu psql (cần bản 18 trở lên, cùng pg_dump)"; exit 2; }
: "${PGHOST:?đặt PGHOST}"; : "${PGUSER:?đặt PGUSER}"; : "${PGDATABASE:?đặt PGDATABASE (CSDL đã tạo sẵn, có thể rỗng)}"

echo "== Kết nối"
ver=$(q "SHOW server_version_num") || { bad "không kết nối được: $ver"; exit 1; }
ok "kết nối được tới $PGHOST"

echo "== Phiên bản"
# uuidv7() là hàm có sẵn của PostgreSQL 18; lược đồ dùng làm giá trị mặc định cho khoá chính.
if [ "$ver" -ge 180000 ]; then ok "PostgreSQL $(q 'SHOW server_version')"; else bad "cần PostgreSQL 18 trở lên (uuidv7), đang là $(q 'SHOW server_version')"; fi
cl=$(psql --version | grep -oE '[0-9]+' | head -1)
if [ "${cl:-0}" -ge 18 ]; then ok "psql $cl"; else bad "psql bản $cl: cần 18 trở lên (migrate check và sao lưu dùng pg_dump cùng bản)"; fi
command -v pg_dump >/dev/null && ok "có pg_dump" || bad "thiếu pg_dump"
[ "$(q 'SHOW server_encoding')" = UTF8 ] && ok "mã hoá UTF8" || bad "CSDL không phải UTF8"

echo "== Quyền của tài khoản $PGUSER"
read -r su cr bp <<<"$(q "SELECT rolsuper, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname = current_user" | tr '|' ' ')"
if [ "$su" = t ]; then ok "superuser (đủ cho baseline và migrate)"
else
  [ "$cr" = t ] && ok "CREATEROLE (baseline tạo unilib_app, unilib_worker, unilib_platform)" || bad "thiếu CREATEROLE"
  [ "$bp" = t ] && ok "BYPASSRLS (migrate chép dữ liệu qua RLS, nếu không sẽ thấy 0 dòng)" || bad "thiếu BYPASSRLS: migrate sẽ sai lặng lẽ"
fi
[ "$(q "SELECT has_database_privilege(current_user, current_database(), 'CREATE')")" = t ] && ok "tạo được schema trong $PGDATABASE" || bad "không có quyền CREATE trên $PGDATABASE"

echo "== Extension"
for e in unaccent btree_gist; do
  av=$(q "SELECT count(*) FROM pg_available_extensions WHERE name = '$e'")
  if [ "$av" != 1 ]; then bad "máy chủ chưa cài $e (gói postgresql-contrib hoặc tương đương)"
  else
    inst=$(q "SELECT count(*) FROM pg_extension WHERE extname = '$e'")
    trusted=$(q "SELECT trusted FROM pg_available_extension_versions WHERE name = '$e' ORDER BY version DESC LIMIT 1")
    if [ "$inst" = 1 ]; then ok "$e đã cài"
    elif [ "$su" = t ] || [ "$trusted" = t ]; then ok "$e sẵn sàng (cài được bằng tài khoản này)"
    else bad "$e không phải extension tin cậy; nhờ quản trị máy chủ chạy CREATE EXTENSION $e trong $PGDATABASE"; fi
  fi
done

echo "== TLS"
if [ "$(q "SELECT coalesce((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false)")" = t ]; then
  ok "kết nối đang mã hoá ($(q "SELECT version || ' ' || cipher FROM pg_stat_ssl WHERE pid = pg_backend_pid()"))"
  case "${PGSSLMODE:-}" in verify-full|verify-ca) ok "PGSSLMODE=$PGSSLMODE: có xác thực máy chủ";; *) warn "PGSSLMODE=${PGSSLMODE:-chưa đặt}: mã hoá nhưng không xác thực máy chủ; dùng verify-full cùng PGSSLROOTCERT";; esac
else bad "kết nối KHÔNG mã hoá: mật khẩu và dữ liệu đi qua mạng dạng rõ; bật ssl trên máy chủ và đặt PGSSLMODE=verify-full"; fi

echo "== Dung lượng kết nối và độ trễ"
maxc=$(q "SHOW max_connections"); used=$(q "SELECT count(*) FROM pg_stat_activity")
# Mặc định: API 10 + worker 5 + công cụ vận hành; nâng cấp cuốn chiếu chạy hai bản cùng lúc: gấp đôi.
need=40
if [ "$maxc" -ge $((used + need)) ]; then ok "max_connections=$maxc, đang dùng $used (cần chừa ít nhất $need)"; else warn "max_connections=$maxc, đang dùng $used: không đủ chỗ cho $need kết nối của UniLib; giảm API_POOL_MAX, WORKER_POOL_MAX hoặc dùng PgBouncer (ops/pgbouncer)"; fi
t0=$(date +%s%N); for _ in $(seq 20); do echo "SELECT 1;"; done | psql -X -qtAw >/dev/null 2>&1; t1=$(date +%s%N)
# Một phiên psql cho 20 lệnh: đo đúng độ trễ khứ hồi mỗi lệnh, không tính thời gian bắt tay TLS.
ms=$(( (t1 - t0) / 20000000 ))
if [ "$ms" -le 5 ]; then ok "độ trễ khứ hồi xấp xỉ ${ms} ms mỗi lệnh"; else warn "độ trễ khứ hồi xấp xỉ ${ms} ms mỗi lệnh: mỗi yêu cầu API có thể cần nhiều lệnh, kiểm p95; nên đặt máy cùng mạng LAN"; fi
q "SHOW lock_timeout" >/dev/null

echo
[ $fail = 0 ] && echo "ĐẠT: PostgreSQL đủ điều kiện (xem các CẢNH BÁO nếu có)." || echo "CHƯA ĐẠT: sửa các mục HỎNG rồi chạy lại."
exit $fail
