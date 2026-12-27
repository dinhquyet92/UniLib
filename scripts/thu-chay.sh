#!/usr/bin/env bash
# Dựng một CSDL trống từ docs/database/schema, chạy docs/database/verify, tạo trường đầu tiên, rồi chạy
# bản build của API, worker và cổng web rồi gọi thử: đăng nhập với máy chủ định danh giả, tìm tài liệu, đọc online bằng trình duyệt thật.
# Cần: psql, curl, Valkey (VALKEY_URL, mặc định 127.0.0.1:6379), OpenSearch (OPENSEARCH_URL,
# mặc định http://127.0.0.1:9200), SeaweedFS và ClamAV của compose.yaml, Chrome (hoặc CHROMIUM_PATH), và đã chạy `pnpm build`.
# Tạo rồi xoá chỉ mục của bốn trường có mã thu<số>a tới thu<số>d; không đụng chỉ mục khác.
# Kết nối quản trị lấy từ PGHOST, PGPORT, PGUSER, PGPASSWORD như psql.
# OCR (docs/16) cần ảnh bộ xử lý tệp: FILE_PROCESSOR_IMAGE, mặc định unilib/file-processor:dev, dựng bằng
#   docker build -t unilib/file-processor:dev apps/file-processor
set -euo pipefail
cd "$(dirname "$0")/../docs/database"
db=unilib_thu_$$
q() { psql -Xq -v ON_ERROR_STOP=1 "$@"; }
export OPENSEARCH_URL="${OPENSEARCH_URL:-http://127.0.0.1:9200}"
ma1=thu$$a ma2=thu$$b ma3=thu$$c ma4=thu$$d
api= worker=
export SECRETS_DIR=$(mktemp -d)
# Khoá bọc ảnh trang (docs/dac-ta/bao-ve-noi-dung.md, mục 4.1): worker dựng trang và cổng phát tệp cần.
head -c 32 /dev/urandom > "$SECRETS_DIR/content-kek-1.key"
head -c 32 /dev/urandom > "$SECRETS_DIR/content-cache-1.key"
cleanup() {
  for pid in $worker $api; do kill "$pid" 2>/dev/null && wait "$pid" 2>/dev/null || true; done
  for ma in $ma1 $ma2 $ma3 $ma4; do curl -s -o /dev/null -X DELETE "$OPENSEARCH_URL/$ma-instance-v1,$ma-pages-v1?ignore_unavailable=true" || true; done
  rm -rf "$SECRETS_DIR"
  q -d postgres -c "DROP DATABASE IF EXISTS $db WITH (FORCE)" -c "DROP ROLE IF EXISTS $db, ${db}_w"
}
trap cleanup EXIT
export FILE_PROCESSOR_IMAGE="${FILE_PROCESSOR_IMAGE:-unilib/file-processor:dev}"
"${FILE_PROCESSOR_RUNTIME:-docker}" image inspect "$FILE_PROCESSOR_IMAGE" >/dev/null \
  || { echo "Thiếu ảnh $FILE_PROCESSOR_IMAGE: docker build -t $FILE_PROCESSOR_IMAGE apps/file-processor"; exit 1; }

q -d postgres -c "CREATE DATABASE $db"
node ../../scripts/db.mjs apply "$db"
node ../../scripts/db.mjs verify --db "$db"
q -d "$db" -v ma=$ma1 -v ten='Trường Đại học [TÊN TRƯỜNG]' -v ten_mien=lib.truong1.example -v tien_to=20.500.99999 \
  -f seed-truong-dau-tien.sql

pw=$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
q -d "$db" -c "CREATE ROLE $db LOGIN PASSWORD '$pw' IN ROLE unilib_app" -c "CREATE ROLE ${db}_w LOGIN PASSWORD '$pw' IN ROLE unilib_worker"
export DATABASE_URL="postgres://$db:$pw@${PGHOST:-127.0.0.1}:${PGPORT:-5432}/$db"
# Worker và lệnh nạp tệp đi qua mọi trường nên dùng tài khoản riêng; API không có quyền đó.
export WORKER_DATABASE_URL="${DATABASE_URL/$db:/${db}_w:}"
export WEB_PORT=3998 MEDIA_PORT=3997 REPO_PORT=3995 MEDIA_GATEWAY_KEY=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
PORT=3999 ALLOW_HTTP=1 TRUSTED_PROXIES=127.0.0.1 node ../../apps/api/dist/main.js &
api=$!
# Giả làm hệ thống đã chạy tới tháng cuối cùng còn phân vùng nhật ký: worker phải tự tạo lại.
q -d "$db" -Atc "SELECT format('DROP TABLE %s;', inhrelid::regclass) FROM pg_inherits WHERE inhparent = 'platform.audit_log'::regclass
  AND inhrelid::regclass::text > 'platform.audit_log_' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMM')" | q -d "$db"
[ "$(q -d "$db" -Atc 'SELECT platform.audit_months_ahead()')" = 0 ]
DATABASE_URL="$WORKER_DATABASE_URL" node ../../apps/api/dist/worker.js &
worker=$!
curl -sf --retry 30 --retry-delay 1 --retry-connrefused http://127.0.0.1:3999/healthz >/dev/null
for _ in $(seq 60); do
  thang=$(q -d "$db" -Atc 'SELECT platform.audit_months_ahead()'); [ "$thang" = 3 ] && break; sleep 0.5
done
[ "$thang" = 3 ]
echo "Worker đã tạo phân vùng nhật ký cho $thang tháng tới"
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

# Một trường rời đi: xuất sổ phí phạt và nhật ký thì mới xoá được.
xuat=$(mktemp -d)
q -d "$db" -c "UPDATE tenancy.tenant SET status = 'closing', closing_at = now() - interval '31 days' WHERE slug = '$ma3'"
if q -d "$db" -c "SELECT tenancy.purge_tenant('$ma3')" 2>/dev/null; then echo 'Xoá được trường khi chưa xuất dữ liệu'; exit 1; fi
DATABASE_URL="$WORKER_DATABASE_URL" node ../../apps/api/dist/export.js --truong $ma3 --thu-muc "$xuat/$ma3"
[ "$(wc -l <"$xuat/$ma3/nhat-ky.jsonl")" -gt 0 ]
q -d "$db" -c "SELECT tenancy.purge_tenant('$ma3')" >/dev/null
[ "$(q -d "$db" -Atc "SELECT count(*) FROM tenancy.tenant WHERE slug = '$ma3'")" = 0 ]
rm -rf "$xuat"
echo "Xuất dữ liệu rồi xoá trường $ma3: đạt"
