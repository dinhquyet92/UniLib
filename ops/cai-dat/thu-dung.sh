#!/usr/bin/env bash
# Dựng thử bản cài trên một máy bằng compose.thu.yaml rồi kiểm: ảnh chạy không root, hệ tệp chỉ đọc,
# CSDL cài từ baseline + migration, các dịch vụ lên và trả /healthz. Dọn sạch khi xong.
#   ops/cai-dat/thu-dung.sh [--bo-qua-dung]    --bo-qua-dung: dùng ảnh unilib/*:dev đã có
# Máy sau proxy có chứng chỉ riêng: đặt CA_FILE=<tệp chứng chỉ> (và HTTPS_PROXY nếu cần).
# CHƯA kiểm (cần tên miền thật): TLS của caddy (chỉ `caddy validate`), đăng nhập, tìm kiếm, OAI.
set -euo pipefail
cd "$(dirname "$0")/../.."
dir=ops/cai-dat
p=unilib-thu
tmp=$(mktemp -d)
rand() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
fail=0
ok() { echo "  đạt: $*"; }
bad() { echo "  HỎNG: $*"; fail=1; }

if [ "${1:-}" != "--bo-qua-dung" ]; then
  args=()
  [ -n "${HTTPS_PROXY:-}" ] && args+=(--network host --build-arg "HTTPS_PROXY=$HTTPS_PROXY")
  [ -n "${CA_FILE:-}" ] && args+=(--secret "id=ca,src=$CA_FILE")
  for t in api web admin media-gateway sip-bridge tools; do
    echo "== dựng $t"
    docker build "${args[@]}" --target "$t" -t "unilib/$t:dev" .
  done
fi

s3k=$(rand 8); s3s=$(rand 16)
mkdir -p "$tmp/bi-mat"; chmod 700 "$tmp/bi-mat"
for f in content-kek-1.key content-cache-1.key; do head -c 32 /dev/urandom > "$tmp/bi-mat/$f"; done
pgpw=$(rand 12); apw=$(rand 12); wpw=$(rand 12); ppw=$(rand 12)
printf 'postgres://thu_app:%s@postgres:5432/unilib' "$apw" > "$tmp/bi-mat/db-app-url"
printf 'postgres://thu_worker:%s@postgres:5432/unilib' "$wpw" > "$tmp/bi-mat/db-worker-url"
rand 24 > "$tmp/bi-mat/media-gateway-key"
rand 24 > "$tmp/bi-mat/auth-failure-key"
rand 24 > "$tmp/bi-mat/privacy-key"
cat > "$tmp/bien.env" <<ENV
UNILIB_TAG=dev
DATABASE_TLS=off
DATA_DIR=$tmp/du-lieu
BULK_HOST_DIR=$tmp/du-lieu/xuat
SECRETS_DIR=$tmp/bi-mat
POSTGRES_PASSWORD=$pgpw
S3_ADMIN_KEY=$s3k
S3_ADMIN_SECRET=$s3s
ENV
chmod 600 "$tmp/bien.env"
dc() { docker compose -p $p --env-file "$tmp/bien.env" -f $dir/compose.prod.yaml -f $dir/compose.thu.yaml "$@"; }
trap '[ -n "${GIU:-}" ] && { echo "GIU=1: giữ lại, thư mục $tmp, dọn bằng: docker compose -p $p down -v"; exit; }; dc down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
chmod 755 "$tmp" "$tmp/bi-mat"; chmod 644 "$tmp"/bi-mat/*   # ảnh chạy UID 10001 phải đọc được (thử, không phải khuyến nghị)

echo "== kho dữ liệu"
mkdir -p "$tmp/du-lieu"/{opensearch,seaweedfs}; chmod -R 777 "$tmp/du-lieu"   # thử: UID trong ảnh khác nhau
install -d -o 10001 -g 10001 -m 700 "$tmp/du-lieu/xuat"   # BULK_DIR: chủ là UID của worker, quyền 0700 (gói xuất hàng loạt)
dc up -d --wait postgres opensearch seaweedfs valkey clamav

echo "== CSDL: baseline, migration, tài khoản"
net=${p}_noi-bo
tools() { docker run --rm --network "$net" -e PGHOST=postgres -e PGUSER=postgres -e PGPASSWORD="$pgpw" unilib/tools:dev "$@"; }
tools psql -X -q -c 'CREATE DATABASE unilib'
tools sh -c 'export PGDATABASE=unilib
  psql -X -q -v ON_ERROR_STOP=1 -f docs/database/migrations/baseline.sql >/dev/null
  node ops/migrate/migrate.mjs baseline --db unilib
  node ops/migrate/migrate.mjs run --db unilib
  node ops/migrate/migrate.mjs run --db unilib --phase contract'
tools psql -X -q -d unilib -v ON_ERROR_STOP=1 \
  -c "CREATE ROLE thu_app LOGIN PASSWORD '$apw' IN ROLE unilib_app" \
  -c "CREATE ROLE thu_worker LOGIN PASSWORD '$wpw' IN ROLE unilib_worker"
ok "CSDL cài từ baseline.sql, migrate chạy hết"

echo "== unilib-admin: tạo trường bằng lệnh (kho tệp thật: SeaweedFS của compose.thu)"
tools psql -X -q -d unilib -v ON_ERROR_STOP=1 -c "CREATE ROLE thu_platform LOGIN PASSWORD '$ppw' IN ROLE unilib_platform"
admin_cmd() {
  docker run --rm --network "$net" -v "$tmp/bi-mat:/run/secrets/unilib" -u 0:0 \
    -e PLATFORM_DATABASE_URL="postgres://thu_platform:$ppw@postgres:5432/unilib" \
    -e DATABASE_URL="postgres://thu_worker:$wpw@postgres:5432/unilib" -e S3_ENDPOINT=http://seaweedfs:8333 \
    -e S3_ADMIN_KEY="$s3k" -e S3_ADMIN_SECRET="$s3s" unilib/api:dev node dist/unilib-admin.js "$@"
}
printf 'client-secret-thu' > "$tmp/oidc-web.txt"
cmd=(tenant create --truong thu --ten "Trường thử" --ten-mien lib.thu.example --oidc-issuer https://idp.thu.example --oidc-web-client web --oidc-code-claim ma_sv --admin-ma QT01 --admin-ten "Quản trị")
admin_cmd "${cmd[@]}" >/dev/null && ok "tenant create lần 1" || bad "tenant create lần 1"
admin_cmd "${cmd[@]}" | grep -q "đã hoạt động từ trước" && ok "tenant create chạy lại không đổi gì" || bad "tenant create chạy lại"
admin_cmd tenant check --truong thu | grep -v oidc-web | grep -q THIẾU && bad "tenant check còn thiếu" || ok "tenant check (trừ oidc-web, chưa đưa)"
admin_cmd proxy-config | grep -q "kho.lib.thu.example" && ok "proxy-config có tên miền của trường" || bad "proxy-config"

echo "== dịch vụ"
dc up -d --no-deps api worker web admin media-gateway
for i in $(seq 1 60); do
  s=$(dc ps --format '{{.Service}}={{.Health}}' api media-gateway web admin | tr '\n' ' ')
  case "$s" in *starting*|*unhealthy*) sleep 2;; *) break;; esac
done
echo "  $s"
for sv in api media-gateway web admin; do
  case "$s" in *"$sv=healthy"*) ok "$sv healthy";; *) bad "$sv chưa healthy"; dc logs --tail 20 $sv;; esac
done
sleep 5
if dc logs worker 2>&1 | grep -q "đang chạy"; then ok "worker đang chạy việc nền"; else bad "worker chưa chạy"; dc logs --tail 20 worker; fi
# BULK_DIR: tuyệt đối, ghi được, đúng 0700 (điều kiện của prepareJobDir)
if dc exec -T worker node -e "const f=require('fs');const s=f.statSync(process.env.BULK_DIR);if(!s.isDirectory()||(s.mode&0o077))process.exit(1);f.mkdirSync(process.env.BULK_DIR+'/thu',{mode:0o700});f.rmdirSync(process.env.BULK_DIR+'/thu')"; then ok "BULK_DIR của worker: thư mục 0700, ghi được"; else bad "BULK_DIR của worker sai quyền hoặc không ghi được"; fi

echo "== API nhận ra trường mới qua tên miền"
code=$(docker run --rm --network "$net" curlimages/curl -s -o /dev/null -w '%{http_code}' -H 'Host: kho.lib.thu.example' http://api:3000/.well-known/unilib 2>/dev/null || echo 000)
[ "$code" = 200 ] && ok "GET /.well-known/unilib với Host của trường mới: 200" || bad "API chưa nhận ra trường mới (mã $code)"
code=$(docker run --rm --network "$net" curlimages/curl -s -o /dev/null -w '%{http_code}' -H 'Host: la.example' http://api:3000/.well-known/unilib 2>/dev/null || echo 000)
[ "$code" = 404 ] && ok "tên miền lạ: 404" || bad "tên miền lạ trả $code"

echo "== cổng ops, log, metrics"
for sv in api worker web admin media-gateway; do
  c=$(dc ps -q $sv)
  code=$(docker exec "$c" node -e "fetch('http://127.0.0.1:9100/readyz').then(async r=>{console.log(r.status+' '+await r.text());process.exit(0)})")
  case "$code" in 200*) ok "$sv /readyz 200";; *) bad "$sv /readyz: $code";; esac
  if docker logs "$c" 2>&1 | grep -v '^{' | grep -q .; then bad "$sv còn dòng log không phải JSON"; else ok "$sv log toàn JSON"; fi
done
docker exec "$(dc ps -q api)" node -e "fetch('http://127.0.0.1:9100/metrics').then(r=>r.text()).then(t=>{process.exit(/unilib_dependency_up/.test(t)&&/unilib_process_heap_bytes/.test(t)?0:1)})" \
  && ok "api /metrics có số đo" || bad "api /metrics thiếu số đo"
if docker inspect "$(dc ps -q api)" | grep -q "postgres://"; then bad "docker inspect lộ chuỗi kết nối"; else ok "docker inspect không có chuỗi kết nối"; fi

echo "== bảo đảm ảnh"
for sv in api worker web admin media-gateway; do
  c=$(dc ps -q $sv)
  [ "$(docker exec "$c" id -u)" = 10001 ] && ok "$sv chạy UID 10001" || bad "$sv chạy root"
  [ "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$c")" = true ] && ok "$sv hệ tệp chỉ đọc" || bad "$sv ghi được hệ tệp gốc"
  if docker exec "$c" sh -c 'touch /app/x 2>/dev/null'; then bad "$sv ghi được /app"; fi
done
if docker history --no-trunc unilib/api:dev | grep -Ei 'password|secret|\.key' >/dev/null; then bad "docker history có chữ giống bí mật"; else ok "docker history sạch"; fi
docker run --rm -v "$PWD/$dir/Caddyfile.mau:/etc/caddy/Caddyfile:ro" caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 \
  && ok "Caddyfile.mau hợp lệ" || bad "Caddyfile.mau không hợp lệ"

echo "== RAM thực dùng (MiB)"
docker stats --no-stream --format '  {{.Name}} {{.MemUsage}}' $(dc ps -q)
exit $fail
