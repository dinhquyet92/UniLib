#!/usr/bin/env bash
# Dựng một CSDL trống từ schema.sql, chạy verify.sql, tạo trường đầu tiên, rồi chạy
# bản build của API, worker và cổng web rồi gọi thử: đăng nhập với máy chủ định danh giả, tìm tài liệu, đọc online bằng trình duyệt thật.
# Cần: psql, curl, Valkey (VALKEY_URL, mặc định 127.0.0.1:6379), OpenSearch (OPENSEARCH_URL,
# mặc định http://127.0.0.1:9200), SeaweedFS và ClamAV của compose.yaml, Chrome (hoặc CHROMIUM_PATH), và đã chạy `pnpm build`.
# Tạo rồi xoá chỉ mục của bốn trường có mã thu<số>a tới thu<số>d; không đụng chỉ mục khác.
# Kết nối quản trị lấy từ PGHOST, PGPORT, PGUSER, PGPASSWORD như psql.
set -euo pipefail
cd "$(dirname "$0")/../docs/database"
db=unilib_thu_$$
q() { psql -Xq -v ON_ERROR_STOP=1 "$@"; }
export OPENSEARCH_URL="${OPENSEARCH_URL:-http://127.0.0.1:9200}"
ma1=thu$$a ma2=thu$$b ma3=thu$$c ma4=thu$$d
api= worker=
export SECRETS_DIR=$(mktemp -d)
cleanup() {
  for pid in $worker $api; do kill "$pid" 2>/dev/null && wait "$pid" 2>/dev/null || true; done
  for ma in $ma1 $ma2 $ma3 $ma4; do curl -s -o /dev/null -X DELETE "$OPENSEARCH_URL/$ma-instance-v1" || true; done
  rm -rf "$SECRETS_DIR"
  q -d postgres -c "DROP DATABASE IF EXISTS $db WITH (FORCE)" -c "DROP ROLE IF EXISTS $db"
}
trap cleanup EXIT

q -d postgres -c "CREATE DATABASE $db"
q -d "$db" -f schema.sql
q -d "$db" -f verify.sql 2>&1 | tee /tmp/$db.log | grep -E 'SAI|ERROR' && exit 1
echo "verify.sql: $(grep -c 'OK  ' /tmp/$db.log) kiểm tra đạt"; rm -f /tmp/$db.log
q -d "$db" -v ma=$ma1 -v ten='Trường Đại học [TÊN TRƯỜNG]' -v ten_mien=lib.truong1.example \
  -f seed-truong-dau-tien.sql

pw=$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
q -d "$db" -c "CREATE ROLE $db LOGIN PASSWORD '$pw' IN ROLE unilib_app"
export DATABASE_URL="postgres://$db:$pw@${PGHOST:-127.0.0.1}:${PGPORT:-5432}/$db"
export MEDIA_PORT=3997 MEDIA_GATEWAY_KEY=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
PORT=3999 ALLOW_HTTP=1 TRUSTED_PROXIES=127.0.0.1 node ../../apps/api/dist/main.js &
api=$!
node ../../apps/api/dist/worker.js &
worker=$!
curl -sf --retry 30 --retry-delay 1 --retry-connrefused http://127.0.0.1:3999/healthz >/dev/null
brand=$(curl -sf -H 'Host: lib.truong1.example' http://127.0.0.1:3999/v1/brand)
echo "Nhận diện trường đầu tiên: $brand"
grep -q '"primaryColor":"#6b1426"' <<<"$brand"
grep -q '"accentColor":"#e8c987"' <<<"$brand"
[ "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: la.example' http://127.0.0.1:3999/v1/brand)" = 404 ]
echo "Tên miền lạ: 404"

q -d "$db" -v ma=$ma2 -v ten='Trường thứ hai' -v ten_mien=lib.truong2.example -f seed-truong-dau-tien.sql
TEST_DB=$db MA_1=$ma1 MA_2=$ma2 API_URL=http://127.0.0.1:3999 node ../../apps/web/test/thu-cong-web.mjs

# Ứng dụng thủ thư, ở hai trường khác
q -d "$db" -v ma=$ma3 -v ten='Trường thứ ba' -v ten_mien=lib.truong3.example -f seed-truong-dau-tien.sql
q -d "$db" -v ma=$ma4 -v ten='Trường thứ tư' -v ten_mien=lib.truong4.example -f seed-truong-dau-tien.sql
TEST_DB=$db MA_3=$ma3 MA_4=$ma4 API_URL=http://127.0.0.1:3999 node ../../apps/admin/test/thu-cong-quan-tri.mjs
