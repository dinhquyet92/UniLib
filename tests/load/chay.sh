#!/usr/bin/env bash
# Một lệnh chạy kiểm thử tải (docs/dac-ta/van-hanh.md mục 2). Cách dùng và biến môi trường: README.md cùng thư mục.
#   tests/load/chay.sh [tim-kiem] [muon-tra] [doc-tai-lieu] [tuan-dau]     không ghi gì thì chạy cả bốn
set -euo pipefail
goc="$(cd "$(dirname "$0")/../.." && pwd)"
command -v "${K6:-k6}" >/dev/null || { echo "Thiếu k6, xem mục Cài k6 trong tests/load/README.md"; exit 1; }
for tep in apps/api/dist/main.js apps/api/dist/worker.js apps/media-gateway/dist/main.js packages/test-idp/dist/index.js packages/storage/dist/index.js; do
  [ -f "$goc/$tep" ] || { echo "Thiếu $tep: chạy pnpm build trước"; exit 1; }
done
export PGHOST="${PGHOST:-127.0.0.1}" PGPORT="${PGPORT:-5432}" PGUSER="${PGUSER:-postgres}" PGPASSWORD="${PGPASSWORD:-postgres}"
exec node "$goc/tests/load/chay.mjs" "$@"
