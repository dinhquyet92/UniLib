#!/usr/bin/env bash
# Dựng ảnh Ở NƠI KHÁC (máy dựng hay CI), không dựng trên máy ảo chạy thật (tốn RAM, CPU, ổ đĩa).
#   ops/cai-dat/dung-anh.sh <tiền-tố> <nhãn> [--day]     ví dụ: ghcr.io/truong/unilib v1 --day
# Không có kho ảnh: để nguyên (không --day) rồi chép sang máy chạy:
#   docker save $(docker images 'tiền-tố/*:nhãn' -q) | gzip | ssh may-chay 'gunzip | docker load'
# Máy sau proxy có chứng chỉ riêng: đặt CA_FILE và HTTPS_PROXY (xem thu-dung.sh).
set -euo pipefail
cd "$(dirname "$0")/../.."
prefix=${1:?tiền tố ảnh, ví dụ ghcr.io/truong/unilib}; tag=${2:?nhãn, ví dụ v1}
args=()
[ -n "${HTTPS_PROXY:-}" ] && args+=(--network host --build-arg "HTTPS_PROXY=$HTTPS_PROXY")
[ -n "${CA_FILE:-}" ] && args+=(--secret "id=ca,src=$CA_FILE")
for t in api web admin media-gateway sip-bridge tools; do
  docker build "${args[@]}" --target "$t" -t "$prefix/$t:$tag" .
  [ "${3:-}" = "--day" ] && docker push "$prefix/$t:$tag"
done
echo "Xong. Trên máy chạy đặt UNILIB_IMAGE_PREFIX=$prefix và UNILIB_TAG=$tag trong bien.env."
