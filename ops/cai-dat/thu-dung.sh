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

mkdir -p "$tmp/bi-mat"; chmod 700 "$tmp/bi-mat"
for f in content-kek-1.key content-cache-1.key; do head -c 32 /dev/urandom > "$tmp/bi-mat/$f"; done
pgpw=$(rand 12); apw=$(rand 12); wpw=$(rand 12)
cat > "$tmp/bien.env" <<ENV
UNILIB_TAG=dev
DATA_DIR=$tmp/du-lieu
SECRETS_DIR=$tmp/bi-mat
APP_DATABASE_URL=postgres://thu_app:$apw@postgres:5432/unilib
WORKER_DATABASE_URL=postgres://thu_worker:$wpw@postgres:5432/unilib
MEDIA_GATEWAY_KEY=$(rand 24)
POSTGRES_PASSWORD=$pgpw
S3_ADMIN_KEY=$(rand 8)
S3_ADMIN_SECRET=$(rand 16)
ENV
chmod 600 "$tmp/bien.env"
dc() { docker compose -p $p --env-file "$tmp/bien.env" -f $dir/compose.prod.yaml -f $dir/compose.thu.yaml "$@"; }
trap '[ -n "${GIU:-}" ] && { echo "GIU=1: giữ lại, thư mục $tmp, dọn bằng: docker compose -p $p down -v"; exit; }; dc down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
chmod 755 "$tmp" "$tmp/bi-mat"; chmod 644 "$tmp"/bi-mat/*   # ảnh chạy UID 10001 phải đọc được (thử, không phải khuyến nghị)

echo "== kho dữ liệu"
mkdir -p "$tmp/du-lieu"/{opensearch,seaweedfs}; chmod -R 777 "$tmp/du-lieu"   # thử: UID trong ảnh khác nhau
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
