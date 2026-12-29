#!/usr/bin/env bash
# Bật hoặc tắt OCR trên máy ảo: chạy worker THẲNG trên máy (systemd người dùng, Podman không root) thay vì trong container.
# Vì sao: worker gọi `podman run` cho từng tệp; gắn docker.sock vào container worker là cấp quyền root máy, nên không làm vậy.
# Chi tiết, số đo và cách gỡ lỗi: docs/van-hanh/cai-dat.md mục 8.
#
#   sudo ops/cai-dat/ocr/bat-ocr.sh cai   [--thu] [--bien-env bien.env] [--anh-xu-ly unilib/file-processor:1] [--anh-tar tep.tar] [--cpu 1]
#   sudo ops/cai-dat/ocr/bat-ocr.sh tat   [--thu] [--bien-env bien.env]
#        ops/cai-dat/ocr/bat-ocr.sh trang-thai
#
# --thu chỉ in việc sẽ làm, không đổi gì. Chạy lại `cai` nhiều lần được (nâng cấp: đổi UNILIB_TAG ở bien.env rồi chạy lại).
# Cần: root, Podman 4 trở lên, systemd với cgroup v2, setfacl (gói acl). Ảnh bộ xử lý dựng ở máy khác rồi mang sang (--anh-tar hoặc docker load).
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
COMPOSE_DIR=$(cd "$HERE/.." && pwd)
CMD=${1:-}; [ $# -gt 0 ] && shift
THU=0 BIEN_ENV=bien.env ANH=unilib/file-processor:1 TAR= CPU=1
DEST=/opt/unilib-worker USER_OCR=unilib-ocr

while [ $# -gt 0 ]; do
  case $1 in
    --thu) THU=1 ;;
    --bien-env) BIEN_ENV=$2; shift ;;
    --anh-xu-ly) ANH=$2; shift ;;
    --anh-tar) TAR=$2; shift ;;
    --cpu) CPU=$2; shift ;;
    *) echo "Không hiểu tham số $1" >&2; exit 2 ;;
  esac
  shift
done

say() { printf '%s\n' "$*"; }
die() { printf 'LỖI: %s\n' "$*" >&2; exit 1; }
# Điều kiện của máy thật: --thu chỉ cảnh báo để xem được cả kế hoạch, bản chạy thật thì dừng.
need() { if [ "$THU" = 1 ]; then printf 'CẢNH BÁO (sẽ dừng khi chạy thật): %s\n' "$*" >&2; else die "$*"; fi; }
run() { if [ "$THU" = 1 ]; then printf '  [thử] %s\n' "$*"; else "$@"; fi; }
as_user() { run runuser -u "$USER_OCR" -- env "XDG_RUNTIME_DIR=/run/user/$UID_OCR" "$@"; }
compose() { docker compose --env-file "$BIEN_ENV" -f "$COMPOSE_DIR/compose.prod.yaml" "$@"; }

load_env() {
  [ -f "$BIEN_ENV" ] || die "Không thấy $BIEN_ENV (--bien-env)"
  # shellcheck disable=SC1090
  set -a; . "$BIEN_ENV"; set +a
  SECRETS=$(cd "$(dirname "$BIEN_ENV")" && cd "${SECRETS_DIR:-./bi-mat}" && pwd) || die "Không thấy SECRETS_DIR"
  API_IMAGE=${UNILIB_IMAGE_PREFIX:-unilib}/api:${UNILIB_TAG:-dev}
}

status() {
  UID_OCR=$(id -u "$USER_OCR" 2>/dev/null) || { say "Chưa bật (chưa có tài khoản $USER_OCR)."; return; }
  say "Tài khoản $USER_OCR (uid $UID_OCR), thư mục $DEST"
  runuser -u "$USER_OCR" -- env "XDG_RUNTIME_DIR=/run/user/$UID_OCR" systemctl --user is-active unilib-worker 2>&1 | sed 's/^/Dịch vụ unilib-worker: /' || true
  runuser -u "$USER_OCR" -- env "XDG_RUNTIME_DIR=/run/user/$UID_OCR" curl -fsS "http://127.0.0.1:9101/readyz" 2>&1 | head -c 400 || say "(cổng ops 9101 chưa trả lời)"
  echo
}

cai() {
  [ "$(id -u)" = 0 ] || [ "$THU" = 1 ] || die "Cần chạy bằng root (sudo)"
  load_env
  for tool in podman setfacl runuser loginctl docker; do command -v "$tool" >/dev/null || need "Thiếu lệnh $tool"; done
  [ "$(stat -fc %T /sys/fs/cgroup)" = cgroup2fs ] || need "Cần cgroup v2 (giới hạn RAM, CPU của Podman không root dựa vào nó)"
  case $CPU in ''|*[!0-9]*) die "--cpu phải là số nguyên dương" ;; esac
  [ "$CPU" -ge 1 ] || die "--cpu phải là số nguyên dương"

  say "1. Tài khoản $USER_OCR, ở lại sau khi đăng xuất (linger), uỷ quyền cgroup cho Podman không root"
  id "$USER_OCR" >/dev/null 2>&1 || run useradd --system --create-home --home-dir "/var/lib/$USER_OCR" --shell /usr/sbin/nologin "$USER_OCR"
  grep -q "^$USER_OCR:" /etc/subuid 2>/dev/null || run usermod --add-subuids 200000-265535 --add-subgids 200000-265535 "$USER_OCR"
  run mkdir -p /etc/systemd/system/user@.service.d
  printf '[Service]\nDelegate=cpu cpuset io memory pids\n' | { [ "$THU" = 1 ] && cat >/dev/null || cat >/etc/systemd/system/user@.service.d/unilib-delegate.conf; }
  run systemctl daemon-reload
  run loginctl enable-linger "$USER_OCR"
  UID_OCR=$(id -u "$USER_OCR" 2>/dev/null || echo 0)
  run systemctl start "user@$UID_OCR.service"

  say "2. Lấy mã worker từ ảnh $API_IMAGE (cùng bản với API, không cần Node trên máy)"
  docker image inspect "$API_IMAGE" >/dev/null 2>&1 || need "Chưa có ảnh $API_IMAGE ở Docker (docker load hoặc docker pull trước)"
  run rm -rf "$DEST.moi"; run mkdir -p "$DEST.moi"
  if [ "$THU" = 1 ]; then
    say "  [thử] docker create $API_IMAGE; docker cp /app và /usr/local/bin/node sang $DEST.moi; đổi $DEST.moi thành $DEST"
  else
    cid=$(docker create "$API_IMAGE"); trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
    docker cp "$cid:/app" "$DEST.moi/app"; docker cp "$cid:/usr/local/bin/node" "$DEST.moi/node"
    docker rm -f "$cid" >/dev/null; trap - EXIT
    rm -rf "$DEST.cu"; [ -d "$DEST" ] && mv "$DEST" "$DEST.cu"; mv "$DEST.moi" "$DEST"; rm -rf "$DEST.cu"
    chown -R root:root "$DEST"; chmod -R go-w "$DEST"
  fi

  say "3. Ảnh bộ xử lý tệp $ANH vào kho Podman của $USER_OCR"
  if [ -n "$TAR" ]; then
    as_user podman load -i "$TAR"
  elif docker image inspect "$ANH" >/dev/null 2>&1; then
    if [ "$THU" = 1 ]; then say "  [thử] docker save $ANH | podman load (tài khoản $USER_OCR)"; else docker save "$ANH" | runuser -u "$USER_OCR" -- env "XDG_RUNTIME_DIR=/run/user/$UID_OCR" podman load; fi
  else
    need "Không thấy ảnh $ANH ở Docker; dựng ở máy khác, rồi dùng --anh-tar tep.tar hoặc docker load trước"
  fi

  say "4. Quyền đọc SECRETS_DIR ($SECRETS) cho $USER_OCR (ACL, giữ nguyên chủ và mode của tệp)"
  run setfacl -R -m "u:$USER_OCR:rX" "$SECRETS"
  run setfacl -R -d -m "u:$USER_OCR:rX" "$SECRETS"

  say "5. /etc/unilib/worker.env"
  run install -d -o "$USER_OCR" -g "$USER_OCR" -m 700 "/var/lib/$USER_OCR/xuat"   # BULK_DIR
  run mkdir -p /etc/unilib
  if [ "$THU" = 1 ]; then say "  [thử] ghi /etc/unilib/worker.env từ worker.env.mau"; else
    sed -e "s#@SECRETS_DIR@#$SECRETS#g" -e "s#@DATABASE_TLS@#${DATABASE_TLS:-verify}#" -e "s#@FILE_PROCESSOR_IMAGE@#$ANH#" -e "s#@OCR_CPUS@#$CPU#" \
      "$HERE/worker.env.mau" > /etc/unilib/worker.env
    chown root:"$USER_OCR" /etc/unilib/worker.env; chmod 640 /etc/unilib/worker.env
  fi

  say "6. Kiểm Podman không root chạy được và có giới hạn RAM, CPU"
  as_user podman info --format 'rootless={{.Host.Security.Rootless}} cgroup={{.Host.CgroupsVersion}} cgroupManager={{.Host.CgroupManager}}'
  as_user podman run --rm --network none --memory 64m --cpus 0.5 --pull never "$ANH" --help >/dev/null || die "Podman không chạy được ảnh $ANH với --memory và --cpus (xem mục 8 của tài liệu: uỷ quyền cgroup)"

  say "7. Dịch vụ systemd của $USER_OCR"
  unit="/var/lib/$USER_OCR/.config/systemd/user/unilib-worker.service"
  run runuser -u "$USER_OCR" -- mkdir -p "$(dirname "$unit")"
  if [ "$THU" = 1 ]; then say "  [thử] cài $unit"; else sed "s#@DEST@#$DEST#g" "$HERE/unilib-worker.service" | runuser -u "$USER_OCR" -- tee "$unit" >/dev/null; fi
  as_user systemctl --user daemon-reload
  as_user systemctl --user enable --now unilib-worker

  say "8. Dừng worker trong container (sau khi worker mới đã chạy; hai worker chạy cùng lúc được) và mở cổng nội bộ cho nó"
  run compose -f "$HERE/../compose.ocr.yaml" up -d
  for id in $(docker ps -aq --filter label=com.docker.compose.project=unilib --filter label=com.docker.compose.service=worker); do run docker rm -f "$id"; done
  say "Xong. Kiểm: bat-ocr.sh trang-thai; log: journalctl _UID=$UID_OCR -u 'user@$UID_OCR.service' hoặc runuser -u $USER_OCR -- journalctl --user -u unilib-worker"
}

tat() {
  [ "$(id -u)" = 0 ] || [ "$THU" = 1 ] || die "Cần chạy bằng root (sudo)"
  load_env
  UID_OCR=$(id -u "$USER_OCR" 2>/dev/null || echo 0)
  say "1. Bật lại worker trong container (OCR tắt: FILE_PROCESSOR_IMAGE trống)"
  run compose up -d worker
  say "2. Dừng worker trên máy ảo"
  as_user systemctl --user disable --now unilib-worker || true
  say "Đã tắt OCR. Tệp quét không có lớp chữ, tệp có mã chạy bị từ chối như trước. Còn lại: $DEST, /etc/unilib/worker.env, tài khoản $USER_OCR (xoá tay nếu không dùng nữa)."
}

case $CMD in
  cai) cai ;;
  tat) tat ;;
  trang-thai) status ;;
  *) sed -n 2,12p "$0"; exit 2 ;;
esac
