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
mkdir -m 700 bi-mat                                        # khoá bọc nội dung, khoá S3, OIDC, chuỗi kết nối, CA của PostgreSQL
for f in content-kek-1.key content-cache-1.key; do head -c 32 /dev/urandom > bi-mat/$f; done
head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > bi-mat/media-gateway-key
head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > bi-mat/auth-failure-key    # web và admin báo đăng nhập hỏng cho API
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

Worker chạy mỗi tệp trong một container dùng một lần bằng `docker run`. Gắn `docker.sock` vào container worker tương đương cấp quyền root trên máy, nên **mặc định tắt** (`FILE_PROCESSOR_IMAGE` trống): tệp có mã chạy bị từ chối, tệp quét không có lớp chữ. Muốn bật: chạy worker ngoài container trên máy ảo (Node 22 và `pnpm deploy`), hoặc tách một máy xử lý riêng. Quyết định này cần anh Quyết chốt trước khi bật.

## Đã làm và chưa làm

**Đã làm:** [bảng biến môi trường](bien-moi-truong.md) tự sinh và kiểm trong `pnpm kiem-tra`, `pnpm kiem-tra --day-du` (bài thử migration, lấy lại một trường, quét `pnpm audit` và gitleaks), [runbook](runbook.md) (chưa diễn tập trên máy thật), `unilib-admin` (init-secrets, tenant create/list/check/suspend/resume/close/activate/login-init/admin-add, proxy-config; 11 bài thử, thử với SeaweedFS thật và qua `thu-dung.sh`), migration `0009-seed-login-config`; `Dockerfile` (api, web, admin, media-gateway, sip-bridge, tools), `.dockerignore`, `compose.prod.yaml`, `compose.thu.yaml`, `Caddyfile.mau`, `bien.mau`, `thu-dung.sh`, `dung-anh.sh`, `kiem-postgres.sh` (thử với PostgreSQL 17 và 18, tài khoản đủ và thiếu quyền), `packages/ops` (cổng ops, log JSON, `*_FILE`, chặn cấu hình localhost; 14 bài thử; ngắt Valkey, OpenSearch, ClamAV trong compose cho `/readyz` đúng).

**Chưa làm:** mẫu alert và dashboard Grafana, `trace_id` trong log, nhãn `tenant` của việc nền; `tenant delete` đủ các bước (xuất, `purge_tenant` hai người, dọn ngoài CSDL: hiện chỉ `tenant close`), `tenant rotate-s3`, dựng chỉ mục trống lúc tạo trường (chạy `node dist/worker.js --reindex <mã>`); TLS theo yêu cầu; đo trên tải thật; hiệu năng HDD; bộ xử lý tệp trong compose.
