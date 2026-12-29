# Runbook vận hành UniLib (máy ảo, PostgreSQL ở máy khác)

Đọc [cài đặt](cai-dat.md) trước. Mọi lệnh `docker compose` dưới đây thêm `--env-file bien.env -f ops/cai-dat/compose.prod.yaml`. Mục nào **chưa diễn tập trên máy thật** thì ghi rõ; đừng coi là đã kiểm chứng.

## 1. Cài từ đầu

1. Máy ảo: Docker, ổ `/var/lib/docker` đủ chỗ cho ClamAV và OpenSearch, đồng hồ đồng bộ (NTP). Mở cổng 80 và 443, đóng mọi cổng khác (cổng ops 9100 chỉ trong mạng compose).
2. PostgreSQL: chạy `ops/cai-dat/kiem-postgres.sh` (bản 18, tài khoản đủ quyền, TLS). Hỏng mục nào thì sửa mục đó trước.
3. Lược đồ và khoá: làm đúng [mục 5 của cài đặt](cai-dat.md#5-cài-từng-bước): `unilib-admin init-secrets`, `db-app-url`, `db-worker-url`, `pg-ca.pem`, migration `run` rồi `run --phase contract`.
4. `docker compose up -d`, chờ các dịch vụ `healthy`; `docker compose ps`.
5. Tạo trường đầu tiên bằng `unilib-admin tenant create` rồi `unilib-admin proxy-config > Caddyfile`, reload Caddy.
6. Đo thử: `curl -fsS http://<dịch vụ>:9100/readyz` trong mạng compose (`docker compose exec api node -e "fetch('http://127.0.0.1:9100/readyz').then(r=>r.text()).then(console.log)"`); mở trang tìm kiếm của trường; đăng nhập quản trị trường.
7. Lập lịch sao lưu (mục 4) **trước khi** cho người dùng thật vào.

## 2. Nâng cấp cuốn chiếu (không dừng dịch vụ)

Thứ tự bắt buộc, vì bản cũ và bản mới chạy chung một CSDL trong lúc nâng:

1. Đọc ghi chú phát hành; tải ảnh mới (`UNILIB_TAG=<bản mới>`), chưa khởi động.
2. Sao lưu CSDL (mục 4) và ghi lại bản đang chạy: `docker compose images`.
3. Migration pha **expand** (chỉ thêm, tương thích bản cũ): `node ops/migrate/migrate.mjs run --db unilib --phase expand` (qua ảnh `tools`, nối thẳng PostgreSQL, không qua PgBouncer).
4. Đổi `UNILIB_TAG`, rồi lần lượt: `docker compose up -d --no-deps worker`, `api`, `web`, `admin`, `media-gateway`. Sau mỗi dịch vụ chờ `healthy`. Worker chịu được hai bản chạy cùng lúc.
5. Kiểm `/readyz` mọi dịch vụ và một lượt tìm kiếm, đọc một tài liệu.
6. Khi **mọi** bản cũ đã tắt: pha **contract** (`--phase contract`). Đừng chạy sớm hơn, vì nó xoá cái bản cũ còn cần.
7. Hỏng ở bước 4 hoặc 5: trả `UNILIB_TAG` về bản cũ và `up -d` lại. Không quay ngược pha expand (nó tương thích bản cũ). Đã chạy contract rồi thì phải khôi phục từ bản sao lưu (mục 4).

Chưa diễn tập trên máy thật: chỉ một nút nên "cuốn chiếu" thực chất là khởi động lại từng dịch vụ, có vài giây gián đoạn cho dịch vụ đó.

## 3. Xoay bí mật

Tệp bí mật nằm ở `SECRETS_DIR` (mode 0600). Dịch vụ đọc lúc khởi động, nên xoay xong phải khởi động lại dịch vụ dùng nó.

| Bí mật | Cách xoay | Lưu ý |
|---|---|---|
| Mật khẩu `unilib_app`, `unilib_worker` | `ALTER ROLE ... PASSWORD` ở PostgreSQL, ghi chuỗi mới vào `db-app-url`, `db-worker-url`, khởi động lại `api`, `worker` | Làm lần lượt từng tài khoản; có khoảng vài giây kết nối lỗi |
| `privacy-key` | **Không xoay.** Đổi hay mất khoá thì hệ thống không còn nhận ra người đã yêu cầu xoá, nên người đó có thể bị coi như chưa từng xoá | Chỉ thay khi có lệnh của người phụ trách dữ liệu cá nhân; xem mục 4 |
| `media-gateway-key`, `auth-failure-key` | Tạo giá trị mới (24 byte hex) vào đúng tệp, khởi động lại **cả hai phía** cùng lúc (api với media-gateway; api với web và admin) | Vé phát tệp đang mở bị mất, người đọc phải mở lại |
| Khoá bọc nội dung `content-kek-<v>.key` | Thêm tệp **phiên bản mới** (`content-kek-2.key`, 32 byte ngẫu nhiên), **giữ tệp cũ** để đọc dữ liệu cũ | Xoá khoá cũ là mất ảnh trang đã bọc bằng nó. Chưa có lệnh bọc lại dữ liệu cũ |
| `content-cache-<v>.key` | Như trên | Cache mất thì sinh lại được |
| Khoá S3 của từng trường | **Chưa có lệnh** (`tenant rotate-s3` chưa làm); hiện phải đổi tay ở SeaweedFS và ở bảng cấu hình trường | Ghi vào việc cần làm trước khi có trường thật |
| Bí mật OIDC của trường | Quản trị trường đổi trên màn hình, hoặc `unilib-admin tenant login-init` khi trường còn `provisioning` | Đổi cả ở WSO2 |
| Chứng chỉ CA của PostgreSQL (`pg-ca.pem`) | Thay tệp, khởi động lại `api`, `worker` | Giữ chứng chỉ cũ trong cùng tệp (gộp) trong lúc máy chủ PostgreSQL đổi chứng chỉ |

Sau mỗi lần xoay: `/readyz` đạt, và xoá bản cũ khỏi chỗ ghi chú, lịch sử shell, bản sao lưu cấu hình.

## 4. Sao lưu và khôi phục

Công cụ: [ops/backup](../../ops/backup/README.md). Mục tiêu RPO, RTO: [docs/06 mục 6.3](../06-van-hanh-lo-trinh.md#63-sao-lưu-và-khôi-phục).

Sao lưu gồm **bốn** thứ, thiếu một là không khôi phục đủ:

1. CSDL PostgreSQL (máy khác): `pg_dump` hoặc pgBackRest ở phía máy PostgreSQL (mẫu `ops/backup/pgbackrest.mau.conf`, **chưa thử**).
2. SeaweedFS (tệp tài liệu): thư mục dữ liệu của dịch vụ `seaweedfs`; sao chép khi dừng ghi, hoặc dùng bản sao của lớp lưu trữ.
3. `SECRETS_DIR` (khoá bọc nội dung, chuỗi kết nối, `privacy-key`): **mất khoá bọc là mất nội dung; mất `privacy-key` là không còn nhận ra hồ sơ đã xoá** (dữ liệu đã xoá không lấy lại được, nhưng người đó có thể bị xử lý như người mới). Lưu ở nơi khác máy ảo, có mã hoá.
4. `bien.env` và `Caddyfile`.

Khôi phục một trường (xoá nhầm, sai dữ liệu) mà không đụng trường khác:

```bash
node ops/backup/lay-lai-truong.mjs --nguon <bản khôi phục> --dich <đang chạy> --truong <mã>                 # xem trước
node ops/backup/lay-lai-truong.mjs --nguon ... --dich ... --truong <mã> --xac-nhan <mã>                     # ghi
```

Diễn tập mỗi quý: `node ops/backup/dien-tap.mjs` (đã chạy ở CSDL tạm; đo thời gian ra con số RTO cho dữ liệu của mình). Bản sao lưu chưa từng khôi phục thử thì coi như chưa có.

## 5. Thảm hoạ

| Tình huống | Làm gì |
|---|---|
| Một dịch vụ chết | `docker compose ps`, `docker compose logs --tail 200 <dịch vụ>`; `up -d <dịch vụ>`. Log là JSON một dòng; lọc `level` và `msg` |
| `/readyz` 503 | Thân trả JSON từng thành phần: sửa thành phần được nêu (PostgreSQL, S3, Valkey, ClamAV). OpenSearch chết thì api vẫn phục vụ, tìm kiếm chạy chế độ đơn giản trên PostgreSQL |
| Hết ổ đĩa | `docker system df`; dọn ảnh cũ (`docker image prune`), không xoá volume. Kiểm `clamav-db`, dữ liệu OpenSearch và thư mục gói xuất `BULK_DIR` (`/srv/unilib/xuat`; xoá gói đã giao, worker từ chối xuất khi không đủ chỗ) |
| Máy ảo mất | Dựng máy mới theo mục 1 với **cùng `SECRETS_DIR`** và `bien.env`; CSDL ở máy khác còn nguyên; khôi phục SeaweedFS từ bản sao lưu. Sau đó `tenant check` từng trường rồi dựng lại chỉ mục tìm kiếm: `node dist/worker.js --reindex <mã>` (OpenSearch chỉ là chỉ mục, dữ liệu gốc ở PostgreSQL) |
| Máy PostgreSQL mất | Khôi phục theo công cụ sao lưu của máy đó, rồi kiểm `kiem-postgres.sh`; api và worker tự nối lại khi máy chủ lên |
| Lộ bí mật | Xoay ngay theo mục 3; nghi lộ khoá bọc nội dung thì báo người phụ trách dữ liệu, vì không bọc lại được tự động |
| Một trường cần dừng khẩn | `unilib-admin tenant suspend --truong <mã>` (hiệu lực sau tối đa một phút); `tenant resume` để mở lại |

Chưa diễn tập: mất cả máy ảo và dựng lại từ bản sao lưu trên máy thật. Làm một lần trước khi vào sản xuất và ghi lại thời gian.
