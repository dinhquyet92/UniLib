# Cài đặt UniLib trên một máy ảo

Đặc tả: [`cai-dat-van-hanh.md`](../dac-ta/cai-dat-van-hanh.md). Tài liệu này là phần chạy được của PR 1 (đóng gói và compose). Runbook đầy đủ nằm ở PR sau. Tạo trường bằng lệnh `unilib-admin` (mục 6); [`seed-truong-dau-tien.sql`](../database/seed-truong-dau-tien.sql) vẫn dùng được nhưng không chạy lại được.

Máy mục tiêu: **một máy ảo 2 đến 4 vCPU, 8 GB RAM, ổ HDD**, chạy Docker Compose. PostgreSQL ở **máy khác**. Chưa dùng Kubernetes.

## 1. Mô hình

| Ở đâu | Gì |
|---|---|
| Máy ảo này | caddy, api, worker, web, admin, media-gateway, valkey, clamav, OpenSearch, SeaweedFS (một nút), sip-bridge (khi có thiết bị) |
| Máy PostgreSQL | PostgreSQL 18, kết nối qua mạng nội bộ có TLS |
| Máy dựng ảnh (không phải máy ảo này) | `ops/cai-dat/dung-anh.sh` dựng ảnh rồi đẩy lên kho ảnh hoặc `docker save` chép sang |

Không dựng ảnh trên máy ảo chạy thật: bước dựng cần vài GB RAM và nhiều CPU, làm chậm cả thư viện.

## 2. Yêu cầu máy PostgreSQL

`ops/cai-dat/kiem-postgres.sh` kiểm từng mục dưới đây (chỉ đọc, không ghi). Chạy bằng tài khoản sẽ chạy baseline và migrate.

| Mục | Yêu cầu | Lý do |
|---|---|---|
| Phiên bản | **18 trở lên** | Lược đồ dùng hàm có sẵn `uuidv7()` làm giá trị mặc định khoá chính. Bản 17 trở xuống không cài được |
| Công cụ trên máy chạy lệnh | `psql` và `pg_dump` bản 18 trở lên | `migrate check` và sao lưu. Ảnh `tools` đã có |
| Extension | `unaccent`, `btree_gist` có trong gói contrib | Tìm không dấu khi OpenSearch hỏng; chống trùng lịch phòng. Cả hai là extension tin cậy nên chủ CSDL cài được, không cần superuser. Máy chủ phải đã cài gói contrib |
| Tài khoản cài đặt (baseline, migrate) | superuser, **hoặc** `CREATEROLE` + `BYPASSRLS` + quyền `CREATE` trên CSDL | Baseline tạo ba vai trò `NOLOGIN`; migrate chép dữ liệu qua RLS, thiếu `BYPASSRLS` thì thấy 0 dòng mà không báo lỗi |
| Tài khoản chạy | hai tài khoản `LOGIN` riêng: một thuộc `unilib_app` (API), một thuộc `unilib_worker` (worker, lệnh vận hành). Không superuser, không `BYPASSRLS`, không sở hữu bảng | API từ chối khởi động nếu tài khoản bỏ qua được RLS |
| Mã hoá | UTF8 | |
| TLS | **bắt buộc**, `sslmode=verify-full` kèm `sslrootcert` | Mật khẩu và dữ liệu đi qua mạng. `verify-full` chống giả mạo máy chủ |
| Kết nối | `max_connections` còn chừa ít nhất 40 (API 10 + worker 5, nhân đôi khi nâng cấp cuốn chiếu, cộng công cụ) | Giảm `API_POOL_MAX`, `WORKER_POOL_MAX` hoặc dùng [PgBouncer](../../ops/pgbouncer/README.md) khi không đủ |
| Mạng | độ trễ khứ hồi dưới 5 ms (cùng mạng LAN) | API đặt `statement_timeout` 10 giây và mỗi yêu cầu có thể cần nhiều lệnh |
| Chỉ chạy migrate | nối **thẳng** PostgreSQL, không qua PgBouncer | Khoá advisory theo phiên |

Việc nhờ quản trị máy PostgreSQL: tạo CSDL `unilib` (chủ là tài khoản cài đặt), cho phép địa chỉ máy ảo trong `pg_hba.conf` bằng `hostssl`, đưa tệp CA cho UniLib, mở cổng 5432 từ máy ảo.

Chuỗi kết nối nằm ở hai tệp trong `SECRETS_DIR`: `db-app-url` (tài khoản thuộc `unilib_app`) và `db-worker-url` (thuộc `unilib_worker`); ứng dụng đọc qua `DATABASE_URL_FILE`, nên mật khẩu không nằm trong `bien.env` hay `docker inspect`. TLS đặt bằng `DATABASE_TLS=verify` (mặc định của compose; tham số `sslmode` trong chuỗi bị bỏ qua) và tệp CA `pg-ca.pem` ở cùng thư mục (`DATABASE_CA_FILE`); `off` chỉ để thử. `PLATFORM_DATABASE_URL` của `unilib-admin` thì dùng `?sslmode=verify-full&sslrootcert=<tệp>` trong chuỗi.

Sao lưu và migrate qua mạng: chạy ảnh `tools` trên máy ảo, đặt `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGSSLMODE`, `PGSSLROOTCERT`; xem [`ops/backup`](../../ops/backup/README.md) và [migration](../database/migrations/README.md). Bản sao lưu chạy ở máy PostgreSQL (pgBackRest hoặc tương đương) là việc của nơi quản trị máy đó; ngoài ra phải sao lưu `SECRETS_DIR` và `DATA_DIR` của máy ảo (không có khoá bọc thì ảnh trang đã mã hoá không đọc lại được).

## 3. Cấp phát tài nguyên

Số đo ngày 28/12/2026 trên máy thử 4 vCPU, ổ SSD, bằng `docker stats`, dùng đúng ảnh và giới hạn trong [`compose.prod.yaml`](../../ops/cai-dat/compose.prod.yaml). **Chưa có tải thật** (chưa có trường, chưa có bạn đọc): tải chỉ là thử tổng hợp (16 yêu cầu đồng thời vào web, API, gateway trong 20 giây, nạp 30.000 tài liệu vào OpenSearch, quét một tệp ngẫu nhiên 150 MB bằng ClamAV).

| Dịch vụ | Rảnh | Cao nhất khi thử | Giới hạn đặt |
|---|---|---|---|
| ClamAV | 950 MB | 1,07 GB (CPU 100% một nhân, 150 MB trong 7,6 giây) | 2 GB (tạm gấp đôi khi nạp lại chữ ký, ước lượng) |
| OpenSearch (heap 512 MB) | 1,0 GB | khoảng 1,0 GB | 1,5 GB |
| worker | 100 MB | 103 MB | 512 MB |
| api | 68 MB | 85 MB | 512 MB |
| web | 51 MB | 93 MB (CPU 100% một nhân) | 384 MB |
| admin | 54 MB | 54 MB | 256 MB |
| media-gateway | 44 MB | 44 MB | 320 MB |
| SeaweedFS | 78 MB | 78 MB | 512 MB |
| valkey | 13 MB | 13 MB | 96 MB |
| caddy | chưa đo | chưa đo | 96 MB |
| **Cộng** | **khoảng 2,4 GB** | **khoảng 2,6 GB** | **6,3 GB** |

**Kết luận:** 8 GB đủ khi PostgreSQL ở máy khác. Giới hạn cứng cộng lại 6,3 GB, còn khoảng 1,7 GB cho nhân hệ điều hành và bộ nhớ đệm tệp (quan trọng với HDD). Hai phần nặng nhất đúng là ClamAV và OpenSearch, chiếm khoảng 2 GB lúc rảnh. Dịch vụ Node mỗi cái dưới 100 MB lúc rảnh.

**vCPU: khuyến nghị 4.** Chưa đo tải thật nên đây là suy luận từ số đo: một nhân bị ClamAV chiếm 100% khi quét tệp lớn, một nhân bị web chiếm 100% khi 16 người cùng xem, OpenSearch nạp chỉ mục và OCR (mặc định 2 CPU, tắt trong bản này) cạnh tranh nhau. Với 2 vCPU, mỗi lần nạp tệp lớn làm chậm cả cổng bạn đọc. Nếu bắt đầu với 2 vCPU, nâng lên 4 khi `load average` trên 2 kéo dài.

**Nếu cần cắt giảm** (đổi lấy gì):

| Cắt | Tiết kiệm | Đánh đổi |
|---|---|---|
| OpenSearch heap 512 → 384 MB, giới hạn 1,5 GB → 1 GB | 0,5 GB | Chỉ mục lớn chậm hơn; có thể bị OOM khi nạp hàng loạt (đã thấy 1,0 GB lúc rảnh với heap 384 MB) |
| Bỏ OpenSearch (API vẫn chạy bằng PostgreSQL) | 1,5 GB | **Không được**: worker từ chối khởi động khi thiếu `OPENSEARCH_URL`; tìm kiếm chỉ còn chế độ đơn giản |
| ClamAV chạy ở máy khác | 2 GB | Thêm một máy phải bảo trì; nạp tệp phụ thuộc mạng |

## 4. Chuẩn bị máy ảo

- Docker Engine và Compose plugin. Không cần Node, pnpm.
- `sysctl -w vm.max_map_count=262144` và ghi vào `/etc/sysctl.d/`: OpenSearch không khởi động nếu thiếu.
- Với HDD: đặt `DATA_DIR` trên phân vùng riêng, gắn `noatime`; `vm.swappiness=1`. Chưa đo hiệu năng ổ đĩa; OpenSearch và SeaweedFS ghi ngẫu nhiên, nếu `iowait` cao thì đây là chỗ đầu tiên cần xem. Khi có thể, chuyển riêng `DATA_DIR/opensearch` sang SSD.
- Mở cổng 80, 443 (và 6001 chỉ từ thiết bị SIP2 nếu dùng).
- DNS: bốn tên miền của trường (`web`, `admin.`, `media.`, `kho.`) trỏ về máy ảo.

## 5. Cài từng bước

```bash
# 1. Trên máy dựng ảnh
ops/cai-dat/dung-anh.sh ghcr.io/truong/unilib v1 --day     # hoặc docker save, xem đầu tệp

# 2. Trên máy ảo
cp ops/cai-dat/bien.mau bien.env && chmod 600 bien.env     # rồi sửa
install -d -o 10001 -g 10001 -m 700 /srv/unilib/xuat       # BULK_DIR: gói xuất hàng loạt, chủ là UID của worker, quyền đúng 0700
mkdir -m 700 bi-mat                                        # khoá bọc nội dung, khoá S3, OIDC, chuỗi kết nối, CA của PostgreSQL
for f in content-kek-1.key content-cache-1.key; do head -c 32 /dev/urandom > bi-mat/$f; done
head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > bi-mat/media-gateway-key
head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > bi-mat/auth-failure-key    # web và admin báo đăng nhập hỏng cho API
head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > bi-mat/privacy-key         # nhận ra người đã yêu cầu xoá; KHÔNG xoay, phải sao lưu (runbook mục 4)
# rồi tạo bi-mat/db-app-url, db-worker-url, pg-ca.pem (xem bien.mau); chmod 600
cp ops/cai-dat/Caddyfile.mau Caddyfile                     # sửa tên miền

# 3. Kiểm PostgreSQL ngoài
PGHOST=... PGUSER=... PGPASSWORD=... PGDATABASE=unilib PGSSLMODE=verify-full PGSSLROOTCERT=... ops/cai-dat/kiem-postgres.sh

# 4. Lược đồ (nối thẳng PostgreSQL, bằng tài khoản cài đặt)
docker run --rm --env-file pg.env unilib/tools:dev sh -c '
  psql -X -v ON_ERROR_STOP=1 -f docs/database/migrations/baseline.sql &&
  node ops/migrate/migrate.mjs baseline --db unilib &&
  node ops/migrate/migrate.mjs run --db unilib && node ops/migrate/migrate.mjs run --db unilib --phase contract'

# 5. Khởi động
docker compose --env-file bien.env -f ops/cai-dat/compose.prod.yaml up -d

# 6. Tạo trường đầu tiên (mục 6)
```

Thử toàn bộ quy trình trên một máy, có PostgreSQL cục bộ: `ops/cai-dat/thu-dung.sh` (dựng ảnh, cài CSDL, kiểm sức khoẻ, in RAM). Bản đã chạy được trên máy phát triển; **chưa thử** TLS thật của caddy, đăng nhập, tìm kiếm, bộ xử lý tệp (OCR).

**Hai việc đi kèm khi mở cho bên ngoài:**
- **SUSHI** (bên thu thập COUNTER lấy báo cáo hằng tháng): Caddy chuyển `/v1/sushi/r51` và `/v1/sushi/r51/*` của tên miền kho thẳng tới API (mẫu `Caddyfile.mau` và `unilib-admin proxy-config` đều có). Chỉ đường này của API ra Internet; xác thực bằng khoá riêng cấp ở màn hình Cấu hình SUSHI của trường, và tính năng `sushi` phải bật.
- **`TRUSTED_PROXIES`**: mặc định `172.30.0.0/24` là mạng nội bộ compose nơi Caddy đứng, nên API lấy IP người gọi từ `X-Forwarded-For` của Caddy. Đổi mạng compose thì phải đổi theo. Trống thì mọi lượt gọi mang IP của Caddy, bị gộp thành một người (giới hạn tốc độ và lượt dùng SUSHI hỏng); đặt rộng như `0.0.0.0/0` thì ai cũng giả được IP. Kiểm sau khi cài: gọi từ ngoài rồi xem IP trong nhật ký thao tác `GET /v1/audit` phải là IP của bạn, không phải `172.30.0.x`.
- **`BULK_DIR`** (xuất hàng loạt): thư mục gói xuất, tạo trước với đúng quyền như ở bước 2; worker từ chối xuất nếu quyền khác 0700. Trong chế độ OCR (mục 8) worker chạy ngoài container nên `BULK_DIR` là thư mục của tài khoản `unilib-ocr` (`/var/lib/unilib-ocr/xuat`), do `bat-ocr.sh cai` tạo.

## 6. Tạo và quản lý trường: `unilib-admin`

Chạy trong ảnh `api` (`docker compose run --rm --no-deps api node dist/unilib-admin.js ...`, thêm `--entrypoint` nếu cần), cần hai tài khoản PostgreSQL và khoá quản trị kho tệp:

| Biến | Là gì |
|---|---|
| `PLATFORM_DATABASE_URL` | tài khoản `LOGIN` thuộc `unilib_platform`: chỉ đọc, ghi danh bạ trường và tên miền, **không** đọc được dữ liệu nghiệp vụ |
| `DATABASE_URL` | tài khoản thuộc `unilib_worker` (ghi nhận diện, quản trị trường, nhật ký) |
| `S3_ENDPOINT`, `S3_ADMIN_KEY`, `S3_ADMIN_SECRET` | chỉ cho `tenant create` (tạo bucket và khoá S3); mỗi biến đọc được từ tệp qua `<TÊN>_FILE` |

```bash
unilib-admin init-secrets                    # khoá chủ, KHÔNG ghi đè tệp đã có
unilib-admin tenant create --truong hust --ten "Đại học ..." --ten-mien lib.hust.edu.vn \
  --oidc-issuer https://idp... --oidc-web-client web --oidc-code-claim ma_sv --tep-oidc-web /tmp/secret-web \
  --admin-ma QT01 --admin-ten "Họ tên"      # --thu chỉ in việc sẽ làm
unilib-admin proxy-config > Caddyfile        # rồi reload caddy
```

`tenant create` chạy lại được (mỗi bước kiểm "đã có"). Trường ở `provisioning` tới bước cuối nên hỏng giữa chừng không lộ ra Internet. **Chỉ tự kích hoạt khi đã có cấu hình đăng nhập và một `tenant_admin`**: kích hoạt xong thì không đặt cấu hình đăng nhập lần đầu bằng lệnh được nữa (quản trị trường tự sửa trên màn hình), nên thiếu thì lệnh dừng ở `provisioning` và in cách bổ sung (`tenant login-init`, `tenant admin-add`, rồi `tenant activate`). Các lệnh khác: `tenant list`, `tenant check`, `tenant suspend|resume` (hiệu lực sau tối đa một phút), `tenant close` (sang `closing`; xuất dữ liệu bằng `dist/export.js`). Hàm `tenancy.seed_login_config` (migration `0009`) là lối hẹp duy nhất cho `unilib_worker` ghi cấu hình đăng nhập lần đầu.

## 7. Sức khoẻ, đo và log

Mỗi dịch vụ (api, worker, web, admin, media-gateway) mở một **cổng ops** `OPS_PORT` (mặc định 9100), chỉ trong mạng nội bộ, không xác thực, không publish ra ngoài:

| Đường | Ý nghĩa |
|---|---|
| `/healthz` | Còn sống (luôn 200). Không kiểm phụ thuộc |
| `/readyz` | 200 hoặc 503 kèm trạng thái từng thành phần. api: PostgreSQL, S3, OpenSearch (chỉ cảnh báo, vì API tìm được bằng PostgreSQL); worker: PostgreSQL, S3, OpenSearch, ClamAV và việc nền (quá 3 chu kỳ chưa thành công thì 503); web, admin: API, Valkey; media-gateway: API, S3. Lưu 5 giây |
| `/metrics` | Prometheus: `unilib_http_requests_total`, `unilib_http_request_duration_seconds` (nhãn là mẫu đường dẫn, không có người dùng hay chuỗi tìm kiếm), `unilib_job_runs_total`, `unilib_job_last_success_timestamp_seconds`, `unilib_dependency_up` |

Log ra stdout, mỗi dòng một JSON (`ts`, `level`, `service`, `msg`; dòng chữ thường được gói lại), cắt 2 KB và che email, token, mật khẩu trong chuỗi kết nối. Ảnh còn **từ chối khởi động** khi `S3_ENDPOINT`, `CLAMD_HOST`, `API_URL`, `VALKEY_URL` thiếu hoặc trỏ về máy này (trừ `ALLOW_HTTP=1`, hoặc `OPS_ALLOW_LOOPBACK=<tên biến,...>`), liệt kê hết biến sai một lượt. Lệnh vận hành chạy bằng `node dist/<lệnh>.js` không nạp phần này.

## 8. Bộ xử lý tệp (OCR, làm sạch PDF)

Worker chạy mỗi tệp trong một container dùng một lần (`podman run` hoặc `docker run`, không mạng, hệ tệp chỉ đọc, trần RAM và CPU; xem [docs/16](../16-ocr-toan-van.md)). Gắn `docker.sock` vào container worker là cấp quyền root trên máy, nên trong compose worker **không** làm việc này và OCR **mặc định tắt**: tệp có mã chạy bị từ chối, tệp quét không có lớp chữ.

**Bật OCR** = chạy worker thẳng trên máy ảo bằng systemd, với Podman không root (container OCR có thoát ra cũng chỉ là một tài khoản thường):

```bash
# Trên máy dựng ảnh: dựng ảnh xử lý tệp rồi mang sang máy ảo
docker build -t unilib/file-processor:1 apps/file-processor && docker save unilib/file-processor:1 -o file-processor.tar

# Trên máy ảo (cần Podman 4+, systemd cgroup v2, gói acl): xem trước rồi cài
sudo ops/cai-dat/ocr/bat-ocr.sh cai --thu --bien-env bien.env --anh-tar file-processor.tar --anh-xu-ly unilib/file-processor:1
sudo ops/cai-dat/ocr/bat-ocr.sh cai      --bien-env bien.env --anh-tar file-processor.tar --anh-xu-ly unilib/file-processor:1   # --cpu 1 là mặc định
sudo ops/cai-dat/ocr/bat-ocr.sh trang-thai
sudo ops/cai-dat/ocr/bat-ocr.sh tat      --bien-env bien.env      # quay lại: worker về container, OCR tắt
```

`cai` làm tám việc, chạy lại được: tạo tài khoản `unilib-ocr` (linger, uỷ quyền cgroup `cpu memory pids` cho Podman không root); lấy mã worker và Node **từ chính ảnh `api`** (cùng bản với API, máy không cần cài Node); nạp ảnh xử lý tệp vào kho Podman của tài khoản đó; cho tài khoản đọc `SECRETS_DIR` bằng ACL; ghi `/etc/unilib/worker.env` (mẫu `ops/cai-dat/ocr/worker.env.mau`); thử `podman run` có `--memory` và `--cpus`; cài và bật dịch vụ `unilib-worker` (`ops/cai-dat/ocr/unilib-worker.service`); rồi chồng `compose.ocr.yaml` (mở cổng seaweedfs, clamav, valkey, opensearch **chỉ trên 127.0.0.1**, tắt worker trong container). Worker mới chạy trước rồi mới tắt worker cũ, hai worker chạy cùng lúc được nên không có khoảng hở.

Nâng cấp: đổi `UNILIB_TAG`, chạy lại `cai` (lấy lại mã worker từ ảnh mới). Log: `runuser -u unilib-ocr -- env XDG_RUNTIME_DIR=/run/user/$(id -u unilib-ocr) journalctl --user -u unilib-worker`. Cổng ops của worker ngoài container: `127.0.0.1:9101` (`/readyz`, `/metrics`).

**Không làm nặng cổng bạn đọc:** OCR chạy từng tệp một (việc xử lý tệp chỉ có một vòng). Việc dựng ảnh trang cho trình đọc là vòng riêng cũng gọi container, nên **tối đa hai container cùng lúc**, mỗi cái bị chặn `--cpus` = `FILE_PROCESSOR_CPUS` (mặc định 1) và RAM = vùng tạm + 1536 MB + 512 MB × số CPU; dịch vụ systemd có `Nice=10`, `CPUWeight=50`, `MemoryMax=640M` cho chính worker. Trường hợp xấu nhất hai container chiếm `2 × --cpu` lõi. Trên máy 2 vCPU để `--cpu 1` và theo dõi độ trễ cổng bạn đọc lúc OCR chạy (`Nice` và `CPUWeight` của dịch vụ chưa chắc áp cho container Podman, chưa đo); máy 4 vCPU có thể `--cpu 2` (OCR nhanh gần gấp đôi).

**Đo** (một tệp quét 8 trang A4 200 dpi, 38 dòng chữ mỗi trang, 5 MB, cùng cờ như worker gọi; môi trường thử có nhiều lõi nên các số chỉ để so sánh):

| `--cpus` | Thời gian cả tệp | Mỗi trang | RAM cao nhất đo được | CPU |
|---|---|---|---|---|
| 1 | 46,6 giây | 5,8 giây | 244 MiB | 100% của một lõi |
| 2 | 24,8 giây | 3,1 giây | 313 MiB | 200% |

RAM thật thấp xa trần cấp (2,5 và 3 GB): trần chừa chỗ cho tệp lớn, vì vùng tạm tính vào trần. Tệp nhiều trang không tăng RAM theo tỉ lệ vì trang xử lý lần lượt; **chưa đo** tệp hàng trăm trang, trang ảnh màu lớn hay tải thật cùng lúc với bạn đọc. Với 8 GB RAM, trần cứng các dịch vụ chính ≈ 6,3 GB cộng một container OCR 2,5 GB là **vượt**: lúc OCR chạy thật dựa vào mức dùng thực (≈ 2,4 GB rảnh) và nhớ rằng OpenSearch với ClamAV là hai khoản lớn nhất. Nên theo dõi RAM tuần đầu và hạ `MEM_OPENSEARCH` hoặc thêm RAM nếu thấy gần đầy.

**Chưa thử:** `bat-ocr.sh` chưa chạy được trên máy có Podman và systemd thật (môi trường dựng ở đây không có); đã thử `--thu` với lệnh giả, lấy mã worker từ ảnh, khởi động worker bằng Node trích ra, và `docker compose config` cho tệp chồng. Cờ của `podman run` giống `docker run`, nhưng việc uỷ quyền cgroup cho tài khoản không root (bước 1 và 6) thường là chỗ vướng: nếu bước 6 báo lỗi thì xem `podman info` và `systemctl status user@<uid>`.

## Đã làm và chưa làm

**Đã làm:** `ops/cai-dat/ocr/` (bật OCR bằng worker ngoài container, Podman không root), [bảng biến môi trường](bien-moi-truong.md) tự sinh và kiểm trong `pnpm kiem-tra`, `pnpm kiem-tra --day-du` (bài thử migration, lấy lại một trường, quét `pnpm audit` và gitleaks), [runbook](runbook.md) (chưa diễn tập trên máy thật), `unilib-admin` (init-secrets, tenant create/list/check/suspend/resume/close/activate/login-init/admin-add, proxy-config; 11 bài thử, thử với SeaweedFS thật và qua `thu-dung.sh`), migration `0009-seed-login-config`; `Dockerfile` (api, web, admin, media-gateway, sip-bridge, tools), `.dockerignore`, `compose.prod.yaml`, `compose.thu.yaml`, `Caddyfile.mau`, `bien.mau`, `thu-dung.sh`, `dung-anh.sh`, `kiem-postgres.sh` (thử với PostgreSQL 17 và 18, tài khoản đủ và thiếu quyền), `packages/ops` (cổng ops, log JSON, `*_FILE`, chặn cấu hình localhost; 14 bài thử; ngắt Valkey, OpenSearch, ClamAV trong compose cho `/readyz` đúng).

**Chưa làm:** thử `bat-ocr.sh` trên máy có Podman và systemd thật; mẫu alert và dashboard Grafana, `trace_id` trong log, nhãn `tenant` của việc nền; `tenant delete` đủ các bước (xuất, `purge_tenant` hai người, dọn ngoài CSDL: hiện chỉ `tenant close`), `tenant rotate-s3`, dựng chỉ mục trống lúc tạo trường (chạy `node dist/worker.js --reindex <mã>`); TLS theo yêu cầu; đo trên tải thật; hiệu năng HDD; bộ xử lý tệp trong compose.
