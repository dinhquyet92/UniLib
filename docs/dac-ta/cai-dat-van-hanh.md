# Cài đặt và vận hành: đóng gói, lệnh `unilib-admin`, kiểm sức khoẻ, runbook (đợt C)

Đặc tả cho phần "nền cài đặt" mà [rà soát 28/12/2026](../12-tien-do.md) còn thiếu: chưa có Dockerfile cho API, worker, web, admin, media-gateway, sip-bridge; compose chỉ để dev ([`compose.yaml:1`](../../compose.yaml)); chưa có lệnh tạo trường hay `tenant_admin` đầu tiên; `/healthz` chỉ trả `ok` ([`app.ts:15-22`](../../apps/api/src/app.ts), [`app.ts:85`](../../apps/media-gateway/src/app.ts)). Viết ngày 28/12/2026; **chưa có mã**. Chỗ ghi **Giả định** đổi được mà không sửa thiết kế. Nối tiếp [`van-hanh.md`](van-hanh.md) (đo đạc, sao lưu, migration, PgBouncer).

## 1. Phạm vi và điều không hứa

Làm: (1) `Dockerfile` một tệp nhiều đích, compose mẫu cho máy ảo, Caddy + TLS, quản lý secret; (2) `unilib-admin` tạo, tạm dừng, tiếp tục, xoá trường, tạo `tenant_admin` đầu tiên; (3) `/healthz`, `/readyz`, `/metrics`, log JSON, heartbeat worker, mẫu alert và dashboard; (4) bảng biến môi trường sinh từ code; (5) runbook; (6) đưa bài `ops/` vào `kiem-tra`; (7) đề xuất mục Cài đặt cho README; (8) quét phụ thuộc và bí mật ở máy.

Không hứa: HA cho PostgreSQL, OpenSearch, SeaweedFS (đó là việc hạ tầng, [mục 6.1](../06-van-hanh-lo-trinh.md#61-triển-khai)); Terraform/Ansible; chạy thật trên hạ tầng của trường; kết luận SLO; chart Helm đầy đủ (chỉ bản tối thiểu, và chỉ khi chọn K8s, mục 10); tự động xoá DNS, Vault, bản sao lưu của trường rời đi; giao diện của hai màn hình quản trị (thread thiết kế làm, mục 4); sửa nghiệp vụ module nào.

## 2. Nguồn tham khảo

| Nguồn | Lấy gì |
|---|---|
| [12-factor, III Config](https://12factor.net/config) | "Lưu cấu hình trong biến môi trường": cơ sở cho bảng biến sinh từ code và cấm mặc định localhost |
| [Kubernetes: probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/) | Liveness, readiness, startup là ba loại riêng. Trang tải về bị cắt, **chưa xác minh** câu "liveness không kiểm phụ thuộc": đó là hiểu biết chung, giữ làm quy tắc thiết kế |
| [Prometheus: đặt tên](https://prometheus.io/docs/practices/naming/) | Hậu tố đơn vị số nhiều (`_seconds`, `_bytes`), bộ đếm có `_total`, tránh nhãn có lực lượng lớn (ID người dùng, email) |
| [OpenTelemetry: Logs Data Model](https://opentelemetry.io/docs/specs/otel/logs/data-model/) | Log mang `TraceId`, `SpanId` (W3C): dùng làm tên trường `trace_id`, `span_id` |
| [pnpm deploy](https://pnpm.io/cli/deploy) | `--prod`, `--legacy`. Trang là bản pnpm 12, repo ghim pnpm 10.28 ([`package.json:18`](../../package.json)); **chưa xác minh** hành vi mặc định của pnpm 10, thử ở PR1 |
| [Docker build best practices](https://docs.docker.com/build/building/best-practices/) | Multi-stage, ghim ảnh nền bằng digest, `USER` có UID cố định, `.dockerignore`. Trang không nói sâu về build tái lập, **chưa xác minh** phần đó |
| [`docs/dac-ta/van-hanh.md`](van-hanh.md), [06](../06-van-hanh-lo-trinh.md), [09 mục 9.5-9.6](../09-nhieu-truong.md#95-ai-quản-lý), [migration](../database/migrations/README.md) | Ràng buộc đã chốt |

## 3. Thiết kế

### 3.1. Đóng gói

Một `Dockerfile` mới ở gốc kho (tệp mới, không đụng tệp nào), nhiều đích:

```mermaid
flowchart LR
  base[node:22 slim @digest] --> deps[pnpm fetch + install --frozen-lockfile]
  deps --> build[pnpm packages && pnpm build]
  build --> api[api: dist + pnpm deploy --prod]
  api -. cùng ảnh, lệnh khác .-> worker
  api -. cùng ảnh .-> cli[unilib-admin, ingest, export, rewrap-keys]
  build --> web & admin & gw[media-gateway] & sip[sip-bridge]
  build --> tools[tools: psql 18 + ops/ + docs/database]
```

- Worker, `unilib-admin`, `ingest`, `export` dùng chung ảnh `api` (chỉ khác lệnh: `node dist/worker.js` ở [`worker.ts`](../../apps/api/src/worker.ts)), nên không có Dockerfile riêng cho worker. `tools` cho `migrate.mjs` (cần `psql`, `pg_dump`, [README migration](../database/migrations/README.md)).
- Tái lập: ảnh nền ghim digest; `pnpm install --frozen-lockfile`; `minimumReleaseAge` đã có ở [`pnpm-workspace.yaml:3`](../../pnpm-workspace.yaml); không `COPY .git`. Bài thử: dựng hai lần, so danh sách tệp và SHA-256 của `dist/` (không hứa ảnh trùng từng byte).
- Không root: `USER 10001:10001`, hệ tệp gốc chỉ đọc (compose `read_only: true`, `tmpfs: /tmp`), `cap_drop: [ALL]`. Mẫu có sẵn: [`apps/file-processor/Dockerfile`](../../apps/file-processor/Dockerfile) (USER 65534).
- `pnpm deploy --prod` cho api, media-gateway, sip-bridge. Web và admin dùng `next start` trên cây `deploy` (không đổi `next.config.ts`, [`apps/web/next.config.ts`](../../apps/web/next.config.ts) thuộc vùng nhóm khác). `output: 'standalone'` làm nhỏ ảnh hơn nhưng phải sửa hai `next.config.ts`: để sau, báo người điều phối.
- Web phải chạy `chep-pdfjs.mjs` lúc build ([`apps/web/package.json`](../../apps/web/package.json)), `apps/web/public/pdfjs/` không vào git (`.gitignore`).
- Mỗi đích có `HEALTHCHECK` gọi cổng ops (3.3), cổng này **không** publish ra ngoài.
- Khởi động qua tệp nạp trước, cùng kiểu [`@unilib/telemetry/register`](van-hanh.md): `node --import @unilib/ops/register --import @unilib/telemetry/register dist/main.js`. Nhờ vậy log JSON, ops server, kiểm biến môi trường không sửa `main.ts`, `worker.ts`.

### 3.2. Triển khai mẫu

- **Máy ảo (đề xuất)**: `ops/cai-dat/compose.prod.yaml` (đặt trong `ops/` để không sửa [`compose.yaml`](../../compose.yaml), tệp CORE): caddy, api, worker, web, admin, media-gateway, sip-bridge (profile `sip`), clamav, valkey; PostgreSQL, OpenSearch, SeaweedFS do hạ tầng cấp (địa chỉ qua biến). Kèm `compose.thu.yaml` gồm cả kho dữ liệu một nút cho thử nghiệm, **không HA, không dùng thật**. Mạng nội bộ riêng, chỉ caddy publish 80/443. Bí mật dùng `secrets:` mount `/run/secrets/unilib` (đúng mặc định [`config.ts:10`](../../apps/api/src/config.ts)).
- **Caddy**: `Caddyfile` sinh bởi `unilib-admin proxy-config` từ `tenancy.domain` (unilib_platform đọc được, [`99-bao-ve.sql:81`](../database/schema/99-bao-ve.sql)); mỗi tên miền `web|admin|media|repo` chia đường theo [mục 8.2](../08-tuong-thich-dspace.md#82-địa-chỉ-và-cấu-hình), TLS tự cấp, HSTS, bỏ `X-Forwarded-*` từ ngoài, đặt `Host` đúng (API suy trường từ `Host`, [`tenant-hooks.ts:7-9`](../../apps/api/src/tenancy/tenant-hooks.ts)); `TRUSTED_PROXIES` = địa chỉ caddy. TLS theo yêu cầu (`on_demand_tls` + `ask`) để sau: cần endpoint tra tên miền ở cổng ops.
- **K8s (tối thiểu, nếu chọn)**: `ops/cai-dat/helm/unilib/`: Deployment cho từng đích, probe trỏ cổng ops, Job `migrate`, Secret mount cùng đường dẫn. Không Ingress riêng: dùng Ingress của trường.
- **Secret**: một thư mục `SECRETS_DIR` ([README gốc](../../README.md)): `content-kek-<v>.key`, `content-cache-<v>.key` (README chưa ghi, [`doc-offline.md`](doc-offline.md) mục 10), `<trường>/s3-{upload,worker,media}`, `oidc-web`, `oidc-admin`, `smtp-password`, `webhook-key` (đọc ở [`webhook-keys.ts:20`](../../apps/api/src/modules/events/webhook-keys.ts), [`mail-server.ts:50`](../../apps/api/src/modules/notification/mail-server.ts), [`auth.ts:30`](../../apps/web/src/lib/auth.ts)). `unilib-admin init-secrets` tạo khoá chủ bằng `/dev/urandom` 32 byte, mode 0600, **không ghi đè**. Mật khẩu DB và `MEDIA_GATEWAY_KEY` (≥32 ký tự, [`config.ts:63-66`](../../apps/api/src/config.ts)) nằm cùng thư mục dạng tệp; tệp `*_FILE` đọc vào biến lúc nạp (`DATABASE_URL_FILE`...), nhờ vậy không có bí mật trong `docker inspect`. Không có `.env` trong git.

### 3.3. Sức khoẻ, đo, log

Mỗi tiến trình mở **cổng ops riêng** (`OPS_PORT`, mặc định 9100, chỉ mạng nội bộ) từ gói mới `packages/ops` (`@unilib/ops`). Lý do không dùng route của API: hook tenant chỉ miễn đúng `/healthz` ([`tenant-hooks.ts:5,20`](../../apps/api/src/tenancy/tenant-hooks.ts), CORE) và `/metrics` không được lộ ra Internet; worker không có HTTP.

| Đường | Ý nghĩa | Kiểm |
|---|---|---|
| `/healthz` | Liveness: vòng lặp sự kiện còn chạy. **Không** kiểm phụ thuộc (kẻo DB chập chờn làm khởi động lại cả đàn) | Luôn 200 |
| `/readyz` | Sẵn sàng nhận việc, 503 + JSON từng thành phần. Cache 5 giây | PostgreSQL `SELECT 1` bằng chính tài khoản của tiến trình, Valkey `PING` (web, admin, api), OpenSearch `/_cluster/health` (api, worker; API vẫn chạy chế độ PostgreSQL khi thiếu, nên chỉ **cảnh báo**, không 503), SeaweedFS `:8333/healthz` (như [`compose.yaml:50`](../../compose.yaml)), clamd `PING` (worker), API qua `API_URL` (web, admin, gateway) |
| `/metrics` | Prometheus text | Xem dưới |

`/healthz` công khai hiện có ở cổng chính giữ nguyên cho bộ cân bằng tải.

**Metric** (tên theo Prometheus): `unilib_http_requests_total{service,method,route,status_class}`, `unilib_http_request_duration_seconds` (histogram, `route` là mẫu đường dẫn, không URL thật), `unilib_job_runs_total{job,result}`, `unilib_job_last_success_timestamp_seconds{job}`, `unilib_dependency_up{dep}`, `unilib_pg_pool_waiting`, cộng chuẩn tiến trình Node. **Không** nhãn người dùng, mã sinh viên, truy vấn tìm kiếm ([06 mục 6.2](../06-van-hanh-lo-trinh.md#62-mục-tiêu-dịch-vụ)). Nhãn `tenant` (mã trường) chỉ gắn vào `unilib_job_*`, vì số trường ít và cần biết trường nào kẹt; **Giả định** chấp nhận được tới vài chục trường.
Thu thời gian yêu cầu bằng `diagnostics_channel` của Fastify như [`start.ts`](../../packages/telemetry/src/start.ts) đã làm cho mẫu đường dẫn; phần đo *kết thúc* yêu cầu chưa thử, kiểm ở PR2. Thư viện đếm: `prom-client` (chưa xác minh phiên bản, qua `minimumReleaseAge`).

**Heartbeat worker.** `JobRunner` ([`job-runner.ts:41-52`](../../apps/api/src/jobs/job-runner.ts), CORE) gọi `globalThis[Symbol.for('unilib.ops')]?.jobDone(name, ok)` sau mỗi lượt; khoảng 10 dòng, **cần báo người điều phối**. Worker `/readyz` 503 khi một việc quá `3 × everyMs` chưa thành công (việc `global` và `tenant` tính riêng). Không thêm bảng.

**Log JSON.** Nạp trước bọc `process.stdout/stderr.write` (Nest [`ConsoleLogger`](../../apps/api/src/app.ts) và `console.*` đều đi qua đây): dòng không phải JSON được gói thành `{"ts","level","service","msg"}`; dòng đã là JSON giữ nguyên. Có `trace_id`, `span_id` khi có span OTel; không bật OTel thì `trace_id` lấy từ header `traceparent` hoặc sinh mới ở hook `onRequest` của API (đăng ký trong `modules/ops/`, **chưa thử** thứ tự với Fastify `ready`, thử ở PR2). Bộ lọc: cắt `msg` quá 2 KB, che chuỗi giống email, token `Bearer`, `postgres://user:pass@`. Không ghi URL kèm chuỗi truy vấn.

**Alert và dashboard** (mẫu, không chạy ở kho): `ops/cai-dat/giam-sat/alerts.yml` (Prometheus rule: `UnilibDown`, `UnilibNotReady` 5 phút, `JobStale`, tỉ lệ 5xx > 2% trong 10 phút, p95 tìm kiếm > 500 ms, Valkey/OpenSearch/ClamAV down, chứng chỉ còn dưới 14 ngày) bám triệu chứng người dùng thấy ([06 mục 6.2](../06-van-hanh-lo-trinh.md#62-mục-tiêu-dịch-vụ)); `grafana-unilib.json` (4 hàng: yêu cầu, tìm kiếm, việc nền, phụ thuộc). Kiểm: `promtool check rules` trong ảnh `prom/prometheus` ghim digest.

### 3.4. Biến môi trường

- Script `scripts/sinh-bien-moi-truong.mjs` quét `process.env.X`, `env.X`, `need('X')` trong `apps/*/src`, `packages/*/src`, lấy chú thích `/** */` đứng ngay trên (như [`config.ts:6-23`](../../apps/api/src/config.ts)) và sinh `docs/van-hanh/bien-moi-truong.md`: tên, nơi dùng, bắt buộc hay không, mặc định, ý nghĩa. Biến chưa có chú thích thì ghi "chưa mô tả" và **bước kiểm lệch** (`node scripts/sinh-bien-moi-truong.mjs --kiem`, thêm vào `kiem-tra`) hỏng khi tệp sinh khác tệp trong git, hoặc khi biến mới thiếu mô tả. Hiện thiếu trong README: `OFFLINE_*`, `READ_BURST_PAGES`, `RENDER_MAX_PAGES`, `FILE_PROCESSOR_*`, `OCR_*`, `VALKEY_URL` ([`auth.ts:52`](../../apps/admin/src/lib/auth.ts)), `SIS_DROP_DIR`, `ASSISTANT_PROVIDER`, `OTEL_*`, `S3_ADMIN_KEY/SECRET` ([`tao-kho-tep.mjs`](../../scripts/tao-kho-tep.mjs)). `OPENSEARCH_URL` tuỳ chọn ở API ([`config.ts:7`](../../apps/api/src/config.ts)) nhưng bắt buộc ở worker ([`worker.ts:22`](../../apps/api/src/worker.ts)): bảng ghi theo từng tiến trình.
- **Chặn mặc định localhost.** Mặc định `127.0.0.1` nằm ở `S3_ENDPOINT`, `CLAMD_HOST` ([`config.ts:9,13`](../../apps/api/src/config.ts)), `API_URL` ([`web/lib/api.ts:14`](../../apps/web/src/lib/api.ts) và ba nơi nữa), `VALKEY_URL`. Tệp nạp trước kiểm: khi `ALLOW_HTTP` khác `1`, tiến trình từ chối khởi động nếu biến thiếu hoặc trỏ `127.0.0.0/8`, `::1`, `localhost` (liệt kê *tất cả* biến sai một lượt), trừ các đích khai trong `OPS_ALLOW_LOOPBACK` (cho tiến trình cùng pod). Bài thử đang chạy `loadConfig()` với mặc định nên kiểm này **không** đặt trong `loadConfig`, tránh sửa [`config.ts`](../../apps/api/src/config.ts) và bài thử.

### 3.5. Lệnh `unilib-admin`

Đặt trong `apps/api/src/van-hanh/` (mã mới, chạm CSDL qua `Database.transaction()` và `` sql`` ``, đúng [AGENTS.md](../../AGENTS.md); không dùng `pg` trực tiếp), lối vào `apps/api/src/unilib-admin.ts`, ảnh có lệnh `unilib-admin`. Cờ tiếng Việt như [`export.ts`](../../apps/api/src/export.ts) (`--truong`); tên lệnh theo yêu cầu tiếng Anh. Lệnh nào cũng có `--thu` (in việc sẽ làm, không ghi) và in từng bước đã xong.

Hai tài khoản, không thêm quyền: `PLATFORM_DATABASE_URL` (thuộc `unilib_platform`: chỉ `tenancy.tenant`, `tenancy.domain`, [`99-bao-ve.sql:78-82`](../database/schema/99-bao-ve.sql)) và `DATABASE_URL` (thuộc `unilib_worker`, như `export`). Tài khoản siêu quyền chỉ cho `tenant delete` bước xoá hẳn, qua `ADMIN_DATABASE_URL`, đòi xác nhận hai người (mục 7).

| Lệnh | Việc |
|---|---|
| `tenant create --truong <mã> --ten <tên> --ten-mien <miền> [--tien-to-handle]` + `--oidc-*`, `--admin-ma`, `--admin-ten` | Mục dưới |
| `tenant suspend\|resume --truong` | `UPDATE tenancy.tenant SET status` bằng platform. `suspend` in "chờ ≥5 phút" (API nhớ tên miền 60 giây, [`tenant-directory.ts`](../../apps/api/src/tenancy/tenant-directory.ts)); từ chối trên trường `provisioning` hay `closing` |
| `tenant login-init`, `tenant admin-add --truong --ma --ten` | Cấu hình đăng nhập lần đầu; thêm `tenant_admin` (cứu hộ khi mất hết quản trị) |
| `tenant delete --truong` | Chạy lần lượt các bước đã đủ điều kiện; xem dưới |
| `tenant list`, `tenant check --truong` | Trạng thái, tên miền, khoá và bucket có đủ không, chỉ mục có không |
| `init-secrets`, `proxy-config`, `doctor` | Mục 3.2; `doctor` chạy kiểm biến và `readyz` của mọi dịch vụ |

**`tenant create`, chạy lại được** (mỗi bước kiểm "đã có" rồi bỏ qua; trường ở `provisioning` cho tới bước cuối, nên hỏng giữa chừng không lộ ra Internet vì `tenancy.resolve` chỉ trả trường `active`, [`00-tenancy.sql:76-81`](../database/schema/00-tenancy.sql)):

1. platform: `INSERT tenancy.tenant (… 'provisioning') ON CONFLICT (slug) DO NOTHING`; từ chối nếu trường đã có mà tên khác tên đã đưa.
2. platform: bốn tên miền `web`, `admin.`, `media.`, `kho.` như [seed](../database/seed-truong-dau-tien.sql) (`ON CONFLICT DO NOTHING`); `verified_at = now()` mặc định (người chạy quản lý máy chủ, như seed), `--chua-xac-minh` để để trống.
3. worker, trong ngữ cảnh trường: `platform.brand` phong cách A nếu chưa có bản nào (cùng giá trị seed).
4. Kho tệp: `provisionTenant(slug)` của [`packages/storage`](../../packages/storage/src/provision.ts) (đã chạy lại được; không cấp thêm khoá khi tệp đã có, `provision.ts:75`), cần `S3_ADMIN_KEY/SECRET`.
5. Chỉ mục: dựng chỉ mục trống bằng `Indexer.rebuild()` như [`worker.ts:32`](../../apps/api/src/worker.ts).
6. Bí mật của trường: `webhook-key` sinh nếu thiếu; `oidc-web`, `oidc-admin` ghi từ `--tep-oidc-web|admin` hoặc stdin (không nhận qua dòng lệnh), 0600, **không ghi đè** trừ `--thay-bi-mat`.
7. **Vòng chờ OIDC.** Quản trị trường chỉ đăng nhập được khi dòng `oidc` đã có, nhưng mọi tài khoản không siêu quyền đều **không ghi được** `tenancy.integration` ([`99-bao-ve.sql:79-81`](../database/schema/99-bao-ve.sql)) và `tenancy.set_login_config` chỉ sửa dòng *đã có* ([`00-tenancy.sql:120`](../database/schema/00-tenancy.sql)). Đề xuất thêm hàm hẹp `tenancy.seed_login_config(p_config jsonb)` (SECURITY DEFINER, `search_path=''`): chỉ khi trường đang đặt ở `provisioning` và chưa có dòng `oidc`, cùng danh sách khoá và luật "phải có bước hai" như `set_login_config`; `EXECUTE` chỉ cho `unilib_worker`. Mục 5.
8. worker: `iam.person` (`source='local'`, `external_id` = mã trong claim `code_claim`) và `iam.role_grant` `tenant_admin`, `library_id` NULL, `granted_by` NULL; ghi `platform.audit_log` `tenancy.tenant.created`. Lần đăng nhập đầu tự nối `idp_subject` qua `external_id` ([`accounts.ts:53-54`](../../apps/api/src/auth/accounts.ts)). Chưa có thông tin IdP thì bước 7 bỏ qua, lệnh `login-init` làm sau; từ đó quản trị trường tự sửa trên màn hình ([18.4](../18-viec-nho-con-no.md#184-phân-quyền-và-cấu-hình-đăng-nhập-cho-quản-trị-trường)). Hàm này **không** cấp quyền nghiệp vụ nào ngoài `tenant_admin`, đúng [9.5](../09-nhieu-truong.md#95-ai-quản-lý).
9. platform: `status = 'active'` chỉ khi bước 1-8 đều xong và `--kich-hoat` (mặc định có); in bảng tên miền cần trỏ DNS và đoạn Caddy.

**`tenant delete`** theo đúng [9.6 "Rời đi"](../09-nhieu-truong.md#96-thêm-khôi-phục-và-gỡ-một-trường), mỗi lần chạy làm bước kế tiếp *đã đủ điều kiện* rồi dừng: (a) platform đặt `closing`; (b) sau 5 phút, gọi hàm xuất của `export.ts` (thư mục mới, in SHA-256); (c) sau 30 ngày kể từ (a): `SELECT tenancy.purge_tenant(...)` bằng `ADMIN_DATABASE_URL`, hàm tự từ chối khi chưa xuất hay dòng mới hơn bản xuất ([`99-bao-ve.sql:93-118`](../database/schema/99-bao-ve.sql)); (d) dọn ngoài CSDL: chỉ mục OpenSearch, người dùng và khoá S3, thư mục bí mật; **bucket thì chỉ khi có `--xoa-kho-tep`** (bucket `originals` khoá COMPLIANCE 30 ngày, `provision.ts`, xoá sớm sẽ lỗi). DNS, Vault, bản sao lưu: in danh sách để làm tay. Lệnh **không** xuất MARC, tệp gốc, bạn đọc (đúng giới hạn đã nêu ở 9.6).

## 4. Màn hình (chỉ nội dung và hành vi; hình thức do thread thiết kế)

**Nơi chạy: quyết định cần xác nhận.** API dùng `unilib_app` và *cố ý* không liệt kê được các trường ([`99-bao-ve.sql:85`](../database/schema/99-bao-ve.sql)); màn hình nền tảng phải dùng `unilib_platform` ([9.5](../09-nhieu-truong.md#95-ai-quản-lý)). Đề xuất: ứng dụng Next.js riêng `apps/platform`, chỉ mạng quản trị/VPN, đăng nhập bằng OIDC của đơn vị vận hành (biến `PLATFORM_OIDC_*`), pool `unilib_platform`. Chưa chọn xong thì dừng ở CLI; màn hình sang PR5.

**Quản trị hệ thống** (`/truong`):
- Danh sách: mã, tên, trạng thái (`provisioning|active|suspended|closing`), tên miền và đã xác minh chưa, `created_at`, hạn mức (`storage_bytes`, `requests_per_s`, `worker_slots`). Lọc theo trạng thái, tìm theo mã. **Không** số bạn đọc, lượt mượn, dung lượng đã dùng (platform không đọc được; hiện "không có quyền xem" thay vì để trống).
- Tạo trường: biểu mẫu mã (`^[a-z][a-z0-9]{1,20}$`, không đổi được sau này, [`00-tenancy.sql:23`](../database/schema/00-tenancy.sql)), tên, tên miền, tiền tố handle (nhắc "không tự nghĩ ra"). Chạy cùng mã với `tenant create` ở nền, hiện từng bước đã xong, bước lỗi có nút "chạy lại". Bước cần bí mật OIDC không nhập trên màn hình: hiện lệnh CLI.
- Tạm dừng/tiếp tục: hộp xác nhận gõ lại mã, nói rõ "cổng, quầy và việc nền dừng trong khoảng một phút"; ghi nhật ký người bấm. Đóng/xoá chỉ hiện trạng thái và lệnh CLI, không có nút.
- Rỗng: "Chưa có trường nào" + nút tạo. Lỗi: kết nối CSDL hỏng, không đủ quyền, trùng mã/tên miền (chỉ rõ trường đang giữ tên miền: được phép, đây là danh bạ).

**Trạng thái hệ thống** (`/trang-thai`, cho vai trò vận hành; tenant_admin không thấy): bảng dịch vụ (api, worker, web, admin, media-gateway, sip-bridge) từ `/readyz` mỗi cổng ops (`OPS_TARGETS`), từng phụ thuộc lên/xuống, tuổi lần chạy thành công của mỗi việc nền, phiên bản ảnh, số trường theo trạng thái. Tự làm mới 15 giây; dịch vụ không trả lời = "không liên lạc được" (khác "hỏng"). Rỗng: chưa khai `OPS_TARGETS`, hướng dẫn. Không hiện tên người dùng, truy vấn, log.

## 5. Schema và migration

Gần như không đổi. Chỉ **một** thay đổi, theo [migration](../database/migrations/README.md): hàm `tenancy.seed_login_config` (mục 3.5 bước 7), kèm `0003-seed-login-config.sql` (mở rộng, chỉ thêm hàm; số lấy số lớn nhất lúc gộp, đợt A, B, D, E có thể cũng thêm migration), sửa `schema/00-tenancy.sql` và `99-bao-ve.sql` (cả hai **CORE**: báo người điều phối), thêm hàm vào danh sách SECURITY DEFINER ở `verify/99-ranh-gioi.sql` (cần người duyệt hàm), kiểm ở `verify/00-nen.sql`: `unilib_app`, `unilib_platform` không gọi được; `unilib_worker` chỉ gọi được khi trường `provisioning` và chưa có dòng `oidc`; gọi lần hai báo lỗi. **Phương án thay**: không thêm hàm, bước 7 chạy bằng `ADMIN_DATABASE_URL` (superuser) một lần; đổi lại, `tenant create` cần mật khẩu superuser, trái tinh thần [9.5](../09-nhieu-truong.md#95-ai-quản-lý). Đề xuất dùng hàm.

## 6. Tác động tới LMS và DSpace

Không đổi: không đụng `modules/integration`, OAI-PMH, `/.well-known/unilib`. Caddy mẫu phải giữ đúng chia đường theo [8.2](../08-tuong-thich-dspace.md#82-địa-chỉ-và-cấu-hình), và **không** đặt rate limit ở proxy cho IP LMS (IP LMS chưa có, rà soát nêu rủi ro `canDownload` mỗi bitstream). Bài smoke có bước gọi `/server/api` và OAI `Identify` qua proxy.

## 7. Bảo mật và quyền

- Giữ nguyên ranh giới: `unilib_platform` chỉ `tenancy.tenant`/`domain`; không đường nào đọc dữ liệu nghiệp vụ của trường cho quản trị nền tảng. CLI ghi đúng một người trong `iam.role_grant`: `tenant_admin`.
- `tenant delete` bước purge: `ADMIN_DATABASE_URL` không để trong compose; lệnh đòi `--xac-nhan <mã>` và tệp xác nhận thứ hai (hai người, như [9.5](../09-nhieu-truong.md#95-ai-quản-lý)); in ai chạy. **Giả định**: hai người = hai tệp token do hai người đặt, chưa phải kiểm soát kỹ thuật chặt.
- Cổng ops không xác thực, nên chỉ nghe mạng nội bộ; `/metrics`, `/readyz` không lộ chi tiết lỗi (không chuỗi kết nối). Ảnh không chứa bí mật, `docker history` sạch (bài thử grep).
- Secret: tệp 0600, không vào log, không vào `docker inspect`. Quét ở máy: `pnpm audit --prod`, `osv-scanner` trên `pnpm-lock.yaml`, `gitleaks` (ảnh ghim digest) cho cây làm việc và lịch sử nhánh; bước thiếu công cụ thì in **"BỎ QUA"**, không im lặng; `--day-du` thì hỏng. **Chưa xác minh** cờ lệnh từng công cụ, thử ở PR4.
- Mẫu CSP/HSTS và `audit_log.ip` thuộc đợt D, không làm ở đây.

## 8. Kiểm thử tự kiểm

| Kiểm | Cách | Đạt khi |
|---|---|---|
| Dựng ảnh | `docker build --target <đích>` cho 6 đích + `tools`; dựng hai lần | Ảnh dựng được; `docker run --user` ≠ 0; `dist/` cùng SHA-256 |
| Dựng thật | `ops/cai-dat/thu-dung.sh`: `compose.thu.yaml` lên, `migrate` (baseline → run → contract), `init-secrets`, `tenant create` (cổng 3995-3999 như [`thu-chay.sh`](../../scripts/thu-chay.sh)), caddy với chứng chỉ nội bộ | Mọi `/readyz` 200; đăng nhập bằng `packages/test-idp`; tìm, mở trang tài liệu, `Identify` OAI qua proxy |
| Chạy lại | `tenant create` hai lần; ngắt giữa bước 4 rồi chạy lại | Không lỗi, không khoá S3 thứ hai, một dòng `tenancy.tenant` |
| Gãy phụ thuộc | Dừng Valkey, OpenSearch, clamav lần lượt | `readyz` đúng (OpenSearch chỉ cảnh báo); `healthz` vẫn 200; ảnh không tự khởi động lại |
| Quyền | Chạy `tenant create` bằng tài khoản `unilib_app` | Bị từ chối từng bước; `unilib_platform` không đọc được `iam.person` |
| Biến | Bỏ `S3_ENDPOINT` khi không `ALLOW_HTTP` | Từ chối khởi động, liệt kê đủ biến |
| Log | Bắt stdout, parse từng dòng | Mọi dòng là JSON; có `trace_id` khi gọi qua web → API |
| Alert | `promtool check rules` | Hợp lệ |
| Nâng cấp | Cài từ `baseline.sql`, nạp dữ liệu thử, `migrate run`, `--phase contract`, `db:verify` | Dữ liệu còn nguyên, lược đồ khớp `schema/` |

**`pnpm kiem-tra --day-du`** (mới; mặc định giữ nguyên để không làm chậm mọi PR): thêm `node --test ops/migrate/migrate.test.mjs` (16 bài), `ops/backup/lay-lai-truong.test.mjs` (12 bài), `ops/pgbouncer/kiem.mjs` (cần docker), thử nâng cấp baseline → migration, quét phụ thuộc và bí mật, `docker build` 6 đích, `thu-dung.sh`. **Thời gian thêm chưa đo** (chưa chạy trong phiên viết đặc tả); PR4 đo và ghi vào mô tả PR. Quy tắc đề xuất: `--day-du` bắt buộc trước PR từ `develop` vào `main`, không bắt buộc ở PR vào `develop`; đổi [AGENTS.md](../../AGENTS.md) do người điều phối.

## 9. Kế hoạch PR

Mỗi PR dưới ~800 dòng không tính test. Nhánh từ `develop` mới nhất, PR vào `develop`.

| PR | Nội dung | Vùng tệp (mới) | Đụng tệp dùng chung |
|---|---|---|---|
| 1 | Dockerfile, `.dockerignore`, `ops/cai-dat/` (compose thử/prod, Caddyfile, mẫu biến), `thu-dung.sh`; chưa có cổng ops nên `HEALTHCHECK` tạm theo `/healthz` | `Dockerfile`, `.dockerignore`, `ops/cai-dat/` | Không |
| 2 | `packages/ops` (log, metrics, ops server, kiểm biến), `modules/ops/manifest.ts`, mẫu alert/dashboard | `packages/ops/`, `apps/api/src/modules/ops/`, `ops/cai-dat/giam-sat/` | `apps/api/src/jobs/job-runner.ts` (CORE, ~10 dòng); `pnpm-lock.yaml`; `Dockerfile` thêm `--import` |
| 3 | `unilib-admin` (create, suspend, resume, list, check, init-secrets, proxy-config, delete) + migration 0003 | `apps/api/src/van-hanh/`, `apps/api/src/unilib-admin.ts`, `docs/database/migrations/0003-*.sql` | `docs/database/schema/00-`, `99-` (CORE); `verify/99-ranh-gioi.sql` (cần người duyệt); `apps/api/package.json` (một dòng `bin`) |
| 4 | Script sinh biến môi trường + kiểm lệch, `--day-du`, quét phụ thuộc/bí mật, runbook, **đề xuất** README | `scripts/sinh-bien-moi-truong.mjs`, `scripts/quet-*.mjs`, `docs/van-hanh/` | `scripts/kiem-tra.mjs` (CORE), `package.json` (script), `AGENTS.md` (người điều phối sửa) |
| 5 | Màn hình nền tảng và Trạng thái (theo thiết kế của thread giao diện), chart Helm nếu chọn K8s | `apps/platform/`, `ops/cai-dat/helm/` | `pnpm-workspace.yaml` không đổi (đã `apps/*`); `pnpm-lock.yaml` |

Mọi tệp mới trong `scripts/` và `package.json` đều bị [`kiem-tep-dung-chung.mjs`](../../scripts/kiem-tep-dung-chung.mjs) báo (`^(package\.json|compose\.yaml|scripts\/|\.github\/)`): ghi vào mục "Tệp dùng chung đã sửa" của PR. Không đụng `compose.yaml` (dùng `ops/cai-dat/`). Tránh conflict: đợt A, B, D, E làm trong `apps/api/src/modules/*` và `apps/web`; đợt này không sửa module nào. Điểm giao nhau: **migration 0003** (đánh số lại khi gộp), **`pnpm-lock.yaml`** (lấy bản `develop` rồi `pnpm install`), `job-runner.ts` và `kiem-tra.mjs` (nếu đợt D sửa, gộp tuần tự). Đợt D thêm header bảo mật và rate limit vào API/Caddy: phối hợp ở `Caddyfile`. PR1 và PR4 độc lập, làm trước được.

**Đề xuất nội dung README (không sửa trong nhánh này; người điều phối dán khi gộp vào `main`)**: mục "Cài đặt" gồm 5 dòng: dựng ảnh, `compose.thu.yaml`, `init-secrets`, `migrate`, `tenant create`; liên kết `docs/van-hanh/` và `bien-moi-truong.md`; thêm `unilib-admin` và `packages/ops` vào bảng "Nơi nào làm gì"; sửa dòng `README` "lệnh tạo trường đầu tiên đã thêm `kho.`" cho đúng (thực tế đó là seed SQL, không phải lệnh).

### Runbook (viết ở `docs/van-hanh/`, PR4)

1. **Cài từ đầu**: chuẩn bị DNS, PostgreSQL 18 và tài khoản (`CREATE ROLE … LOGIN IN ROLE unilib_app|unilib_worker|unilib_platform`, vai trò gốc là `NOLOGIN`, [`99-bao-ve.sql:63`](../database/schema/99-bao-ve.sql)), `timeouts.sql` nếu qua PgBouncer → `baseline.sql` → `migrate baseline|run|--phase contract` (nối thẳng PostgreSQL, bằng superuser) → `init-secrets` → `tenant create` → trỏ DNS → kiểm `doctor`.
2. **Nâng cấp cuốn chiếu**: sao lưu → `migrate status` → `migrate run` (mở rộng) → đưa ảnh mới lên từng bản (chờ `readyz`, rồi tắt bản cũ; worker cuối, chịu được hai worker chạy cùng lúc, [quy trình](../quy-trinh-song-song.md)) → quan sát → chỉ khi mọi máy đã ở bản mới và không lui nữa mới `--phase contract`. Lui: trả ảnh cũ, **không** chạy ngược migration. Không phát hành hai tuần đầu học kỳ, mùa thi ([06](../06-van-hanh-lo-trinh.md#61-triển-khai)).
3. **Xoay secret**: KEK có sẵn `rewrap-keys` (giữ bản cũ, chạy lệnh, rồi mới xoá, [`rewrap-keys.ts`](../../apps/api/src/rewrap-keys.ts)); khoá đệm offline: thêm `content-cache-<v+1>.key`, đệm cũ mất và tải lại ([`doc-offline.md`](doc-offline.md)); khoá S3: máy khách nhớ khoá một khoảng ngắn ([`object-storage.ts:84-87`](../../packages/storage/src/object-storage.ts)) và `provisionTenant` không cấp khoá mới khi tệp còn, nên cần lệnh `tenant rotate-s3` (**chưa có**, PR3 hoặc sau); `oidc-web|admin`: ghi tệp, hiệu lực trong ~60 giây ([`auth.ts:39`](../../apps/web/src/lib/auth.ts)); `webhook-key` từng nơi nhận đã có xoay hai chữ ký ([`webhook-keys.ts:30`](../../apps/api/src/modules/events/webhook-keys.ts)), khoá gốc chưa; `smtp-password`: ghi tệp; `MEDIA_GATEWAY_KEY`: **chưa hỗ trợ hai khoá cùng lúc**, khởi động lại API và gateway gần nhau, có khoảng lỗi ngắn; mật khẩu DB: `ALTER ROLE`, đổi tệp, khởi động lại, tạo lại `userlist.txt` của PgBouncer.
4. **Sao lưu và khôi phục**: dùng [`ops/backup`](../../ops/backup/README.md) (RPO/RTO [6.3](../06-van-hanh-lo-trinh.md#63-sao-lưu-và-khôi-phục)); thêm vào runbook sao lưu `SECRETS_DIR` (không có khoá bọc thì ảnh trang đã mã hoá không đọc lại được) và bản đồ bucket/chỉ mục theo trường. Khôi phục một trường: `suspend`, chờ 5 phút, `lay-lai-truong`. SeaweedFS, OpenSearch, Vault: chỉ ghi bước, **chưa thử**.
5. **Thảm hoạ**: mất cả cụm: dựng lại hạ tầng → khôi phục PostgreSQL (pgBackRest, **chưa thử**) và `SECRETS_DIR` → `tenant check` từng trường → dựng lại chỉ mục (`worker --reindex`) → mở dần từng trường. Diễn tập mỗi học kỳ, ghi RTO.

## 10. Giả định chờ xác nhận

1. **Nền chạy production**: VM + compose hay K8s ([06 mục 6.7 câu 6](../06-van-hanh-lo-trinh.md#67-cần-nhà-trường-trả-lời) chưa trả lời). Đề xuất **VM + compose trước** (đúng [6.1](../06-van-hanh-lo-trinh.md#61-triển-khai): K8s chỉ khi trường đã có đội vận hành); chart Helm tối thiểu chỉ làm khi có câu trả lời "có K8s". Hai bên dùng chung ảnh và cổng ops nên chuyển sau không phải sửa mã.
2. Màn hình nền tảng là ứng dụng riêng `apps/platform` (mục 4) và hàm `seed_login_config` (mục 5).
3. `--day-du` tách khỏi `pnpm kiem-tra` mặc định; ai quyết định có bắt buộc trước PR vào `main`.
4. Tên lệnh `unilib-admin tenant …` (tiếng Anh) với cờ tiếng Việt.
5. Nhãn `tenant` trong metric việc nền; cổng ops 9100.
6. Ảnh nền Node 22 slim (khớp [`.nvmrc`](../../.nvmrc), `engines >=22`); `sharp` (media-gateway) cần bản prebuilt cho glibc; chưa thử trên musl.

## 11. Rủi ro

| Rủi ro | Cách giảm |
|---|---|
| `pnpm deploy` pnpm 10 đòi `inject-workspace-packages`, hoặc `next start` thiếu tệp trong cây deploy | Thử ở PR1 trước mọi thứ; phương án thay: ảnh chép nguyên workspace đã build, nặng hơn |
| Hook `onRequest` thêm sau khi Fastify `ready` | Thử ở PR2; phương án thay: plugin qua `FastifyAdapter` trong `modules/ops` |
| Sửa `job-runner.ts`, `schema/00-`, `99-` trúng thread khác | Báo người điều phối trước, PR nhỏ gộp sớm |
| Caddy sinh theo tên miền tĩnh: trường mới phải chạy `proxy-config` + reload | Ghi trong runbook; TLS theo yêu cầu để sau |
| Hai quy định "ảnh không root, hệ tệp chỉ đọc" làm Next.js lỗi (cache `.next`) | `tmpfs` cho `.next/cache`, thử ở PR1 |
| Bước `docker build` 6 đích làm `--day-du` rất lâu | Dùng cache lớp; đo ở PR4 |
| `tenant delete` xoá nhầm | Mặc định chỉ in kế hoạch, cần `--xac-nhan`, từ chối khi trạng thái chưa `closing` đủ hạn |

## 12. Đã làm / Chưa làm

**Đã làm** (chi tiết và cách chạy: [docs/van-hanh/cai-dat.md](../van-hanh/cai-dat.md), [runbook](../van-hanh/runbook.md)): Dockerfile (6 đích) và compose, Caddyfile mẫu, `packages/ops` (cổng ops, log JSON, `*_FILE`), `unilib-admin` và migration `seed_login_config` (số 0009 vì 0003 đến 0008 đã dùng), bảng biến môi trường tự sinh và kiểm lệch, `pnpm kiem-tra --day-du` (bài thử migration, lấy lại một trường, quét phụ thuộc và bí mật), runbook.

**Chưa làm:** alert và dashboard, màn hình `apps/platform` (hoãn theo ý người dùng). Ngoài phạm vi, vẫn còn: lệnh `tenant rotate-s3`, `tenant delete` đủ bước, TLS theo yêu cầu, `output: 'standalone'`, khoá `MEDIA_GATEWAY_KEY` kép, thử pgBackRest/SeaweedFS/OpenSearch/Vault thật, diễn tập thảm hoạ và dựng thử trên hạ tầng của trường, đo trên tải thật và HDD.
