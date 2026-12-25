# Sao lưu và khôi phục

Mục tiêu RPO, RTO: [mục 6.3](../../docs/06-van-hanh-lo-trinh.md#63-sao-lưu-và-khôi-phục). Vì sao phải lấy lại riêng một trường: [mục 9.6](../../docs/09-nhieu-truong.md#96-thêm-khôi-phục-và-gỡ-một-trường).

| Tệp | Là gì |
|---|---|
| `lay-lai-truong.mjs` | Lấy lại một trường từ bản khôi phục về CSDL đang chạy |
| `dien-tap.mjs` | Diễn tập một lệnh: sao lưu, sự cố, khôi phục, đối chiếu, đo thời gian |
| `lay-lai-truong.test.mjs`, `du-lieu-thu.mjs` | Bài thử và dữ liệu thử |
| `pgbackrest.mau.conf` | Cấu hình mẫu cho cụm thật, **chưa thử** |

Cần Node 22, `psql`; diễn tập cần thêm Docker.

```bash
node ops/backup/dien-tap.mjs                      # thêm --so-dong 200000 để thử khối lượng lớn hơn
node --test ops/backup/lay-lai-truong.test.mjs    # trên CSDL tạm unilib_bk_*, đổi máy chủ bằng TEST_ADMIN_URL
```

`pnpm test` và CI hiện **không** chạy bài thử này.

## Lấy lại một trường

```bash
node ops/backup/lay-lai-truong.mjs --nguon <bản khôi phục> --dich <đang chạy> --truong <mã>                 # xem trước
node ops/backup/lay-lai-truong.mjs --nguon ... --dich ... --truong <mã> --xac-nhan <mã>                     # ghi
```

`--nguon`, `--dich` là URL hay conninfo của `psql` (hoặc biến `UNILIB_BK_NGUON`, `UNILIB_BK_DICH`). Để mật khẩu trong `~/.pgpass`, đừng gõ trên dòng lệnh. Nối thẳng PostgreSQL, **không qua PgBouncer**, bằng superuser.

Công cụ làm gì:

- Tự tìm mọi bảng có `tenant_id` (kể cả bảng thêm về sau, bảng phân vùng đi qua bảng cha), cộng dòng `tenancy.tenant`. Cột generated được tính lại, số identity giữ nguyên.
- Ở đích, **một giao dịch**: khoá dòng trường, xoá dòng của trường, nạp lại, đối chiếu số dòng và checksum từng bảng, kiểm lại khoá ngoại (vì `session_replication_role = replica` tắt trigger và khoá ngoại). Lệch hay lỗi thì không có gì thay đổi.
- Chỉ chạm dòng của đúng trường đó.
- Tạo phân vùng `audit_log` nếu đích thiếu. Bộ đếm handle không bao giờ lùi.
- Xong thì trường vẫn `suspended`.

Nó từ chối khi:

- trường ở đích không `suspended` (trường đã mất cả dòng `tenancy.tenant` thì được);
- lược đồ hai bên lệch cột hoặc lệch bảng có dữ liệu;
- **sổ chỉ-thêm** (`circulation.ledger`, `platform.audit_log`, `repository.submission_event`, nhận ra qua trigger `platform.reject_change`) có dòng ghi sau thời điểm sao lưu. Các dòng này sẽ mất khỏi CSDL. Thêm `--xuat-dong-so <thư mục mới>` để xuất ra JSONL rồi mới bỏ. Công cụ **không** tự nạp lại chúng: người làm nghiệp vụ đối chiếu và ghi bù (khoản đã thu, phí đã miễn).

Đọc bảng xem trước: cột **sẽ bỏ** là dòng đang có mà bản khôi phục không có; cột **sẽ đưa về** là dòng lấy lại. Cột **nguồn** bằng 0 hay quá ít nghĩa là đã chọn thời điểm khôi phục sau sự cố.

## Quy trình khi sự cố

1. Xác định trường bị hại và thời điểm **ngay trước** sự cố (giờ có múi giờ), dựa vào `platform.audit_log` và log.
2. Tạm dừng trường: `UPDATE tenancy.tenant SET status = 'suspended' WHERE slug = '<mã>';`. Chờ ít nhất 5 phút cho API quên tên miền và giao dịch dở chạy xong. Trường khác vẫn làm việc.
3. `SELECT pg_switch_wal();` trên cụm đang chạy để WAL mới nhất được lưu.
4. Khôi phục tới thời điểm ở bước 1 ra **cụm tạm**, máy riêng. Cụm này chứa dữ liệu của mọi trường: chỉ người vận hành vào được, không trỏ API hay worker vào, và không cho nó ghi WAL vào kho sao lưu chung.
5. Nếu lược đồ đang chạy mới hơn bản sao lưu, chạy migration còn thiếu lên cụm tạm ([`ops/migrate`](../../docs/database/migrations/README.md)).
6. Chạy xem trước, đọc kỹ; rồi chạy với `--xac-nhan` (thêm `--xuat-dong-so` nếu được báo).
7. Kiểm tra và làm các việc công cụ không làm:
   - Quyền đã thu hồi, tên miền, cấu hình đăng nhập quay về bản cũ: rà lại.
   - Hồ sơ đã xoá dữ liệu cá nhân (`erased`) sau thời điểm sao lưu sống lại: **xoá lại**.
   - Handle cấp sau thời điểm sao lưu đã mất khỏi biểu ghi: rà, gắn lại.
   - Đối chiếu tệp số (dưới đây).
   - **Trước khi mở lại**, xử lý thứ đang chờ gửi trong bản sao lưu (sự kiện, webhook, thư): có cái đã gửi rồi sau thời điểm sao lưu, mở trường là gửi lần nữa. Muốn bỏ thì chạy bằng superuser (thay `<mã>`):

     ```sql
     BEGIN;
     SELECT set_config('app.tenant_id', id::text, true) FROM tenancy.tenant WHERE slug = '<mã>';
     UPDATE platform.webhook_delivery SET status = 'failed', finished_at = now(), last_error = 'bỏ sau khôi phục'
      WHERE tenant_id = tenancy.current_tenant() AND status = 'queued';
     UPDATE platform.outbox SET published_at = now()
      WHERE tenant_id = tenancy.current_tenant() AND published_at IS NULL AND failed_at IS NULL;
     UPDATE notification.message SET status = 'skipped', finished_at = now()
      WHERE tenant_id = tenancy.current_tenant() AND status IN ('queued', 'sending');
     COMMIT;
     ```
8. Mở lại: `status = 'active'`, rồi dựng lại chỉ mục ngay: `node apps/api/dist/worker.js --reindex <mã>` (lệnh này chỉ chạy với trường đang hoạt động).
9. Huỷ cụm tạm. Tệp đã xuất có dữ liệu cá nhân: cất theo quy định rồi xoá bản tạm.

Lưu ý:

- Công cụ ghi dữ liệu tạm vào `$TMPDIR` (cỡ bằng dữ liệu của trường) và tự xoá. Nếu tiến trình bị giết ngang, xoá tay `unilib-bk-*`.
- Nạp lỗi giữa chừng thì thư mục `--xuat-dong-so` vẫn còn; xoá đi trước khi chạy lại.
- Trường lớn là một giao dịch dài, cản vacuum trong lúc chạy. Mới đo tới khoảng 1,4 triệu dòng.

## Số đo diễn tập

Ngày 24/12/2026, một máy phát triển, PostgreSQL 18.7 trong Docker, bản sao lưu ngay trên đĩa máy đó. **Chỉ để tham khảo, không phải RTO của cụm thật.**

| | 93 MB, ~141 nghìn dòng mỗi trường | 834 MB, ~1,4 triệu dòng mỗi trường |
|---|---|---|
| Khôi phục theo thời điểm ra cụm tạm | 1,0 giây | 3,2 giây |
| Công cụ xem trước | 2,0 giây | 16 giây |
| Công cụ lấy lại (riêng phần giao dịch ghi) | 4,6 giây (2,6) | 46 giây (30) |
| Cả đoạn từ lúc khôi phục tới lúc đối chiếu xong | 11 giây | 104 giây |

## Tệp số, chỉ mục, bí mật — chưa thử

**SeaweedFS** ([tài liệu 7](../../docs/07-luu-tru-seaweedfs.md)). Khôi phục CSDL không đưa tệp về.

1. Lấy `storage_key` của trường từ `repository.file` sau khi nạp.
2. Khoá còn trong bucket `{mã}-originals`, `{mã}-serving`: không phải làm gì. Bị xoá: bản gốc còn phiên bản cũ nhờ Object Lock 30 ngày; nếu không thì chép từ nơi `weed filer.backup` ghi sang.
3. Đối chiếu `byte_size`, `sha256`.
4. Tệp tải lên sau thời điểm sao lưu thành tệp mồ côi: liệt kê, đừng xoá vội.
5. Siêu dữ liệu filer nằm ở CSDL `seaweedfs` riêng: **đừng** lùi nó cùng CSDL UniLib.

**OpenSearch.** Chỉ mục dựng lại được từ PostgreSQL (bước 8), nên không cần lấy từ snapshot khi chỉ khôi phục một trường. Trigger bị tắt lúc nạp, nên bỏ bước này thì tìm kiếm lệch dữ liệu.

**Vault.** Bí mật của trường theo đường dẫn ghi ở `tenancy.integration.secret_ref`. Đường dẫn quay về bản cũ; kiểm nó còn tồn tại. Mất Vault thì khôi phục từ snapshot Vault (`vault operator raft snapshot restore`), việc này áp cho mọi trường.

## Cụm thật: pgBackRest — chưa thử

Diễn tập dùng `pg_basebackup` và `cp` để tự chứa. Cụm thật dùng pgBackRest, mẫu ở [`pgbackrest.mau.conf`](pgbackrest.mau.conf), bản có hỗ trợ PostgreSQL 18.

```ini
# postgresql.conf
wal_level = replica
archive_mode = on
archive_command = 'pgbackrest --stanza=unilib archive-push %p'
archive_timeout = 300   # RPO 5 phút kể cả lúc ít ghi
```

```bash
pgbackrest --stanza=unilib stanza-create
pgbackrest --stanza=unilib check
pgbackrest --stanza=unilib --type=full backup        # hằng tuần; --type=diff hằng ngày
# Trên máy khôi phục tạm:
pgbackrest --stanza=unilib --pg1-path=<thư mục trống> --type=time --target='2026-01-01 09:59:00+07' \
  --target-action=promote --archive-mode=off restore
```

Còn phải làm khi có cụm thật: kho sao lưu ở địa điểm khác và một bản không sửa xoá được (quy tắc 3-2-1), mã hoá kho, cảnh báo khi WAL không lưu được, bản dự phòng nóng, và diễn tập tự động hằng tháng trên bản sao lưu thật.
