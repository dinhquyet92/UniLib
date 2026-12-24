# Migration

Công cụ: [`ops/migrate/migrate.mjs`](../../../ops/migrate/migrate.mjs). Cần Node, `psql`, và `pg_dump` cùng bản chính với PostgreSQL trở lên (cho lệnh `check`; máy chỉ có bản cũ thì đặt `PG_DUMP="docker compose exec -T postgres pg_dump -U postgres"`).

## Đóng băng

Cho tới lần cài đầu, chỉ sửa [`../schema/`](../schema), thư mục này chưa có tệp SQL nào. Ngay trước lần cài đầu, khi các nhánh đã gộp, người điều phối quyết thời điểm và chạy:

```bash
node ops/migrate/migrate.mjs freeze
```

Lệnh ghi `baseline.sql` (bản chụp `../schema/`, từ đó không sửa). Cài một CSDL mới, luôn từ `baseline.sql` rồi chạy migration:

```bash
psql -X -v ON_ERROR_STOP=1 -d <CSDL> -f docs/database/migrations/baseline.sql
node ops/migrate/migrate.mjs baseline --db <CSDL>
node ops/migrate/migrate.mjs run --db <CSDL>
node ops/migrate/migrate.mjs run --db <CSDL> --phase contract
```

## Sau đóng băng: mỗi thay đổi có hai phần

1. Sửa `../schema/` (và `../verify/`) như cũ: đây là lược đồ **muốn có**.
2. Thêm tệp `NNNN-<tên>.sql` ở đây: đây là **đường đi** từ CSDL đang chạy tới đó.
3. Chạy `node ops/migrate/migrate.mjs check`: `baseline.sql` cộng mọi migration phải ra đúng `../schema/`. Thứ tự cột được bỏ qua; tên ràng buộc, chỉ mục, quyền thì không.

Tệp đã chạy thì không sửa (công cụ so checksum): muốn đổi, thêm tệp mới. Hai nhánh cùng lấy một số thì công cụ báo trùng; nhánh gộp sau đổi sang số lớn nhất.

## Lệnh

| Lệnh | Việc |
|---|---|
| `status --db X` | Tệp đã chạy, đang chờ, bị sửa |
| `run --db X` | Chạy các tệp mở rộng đang chờ |
| `run --db X --phase contract [--to 0007]` | Chạy các tệp thu gọn (tới số đã cho) |
| `check` | So lược đồ trên CSDL tạm |

Chạy bằng **đúng tài khoản đã cài CSDL** (superuser hoặc có `BYPASSRLS`; nếu không, lệnh chép dữ liệu bị RLS lọc còn 0 dòng), **nối thẳng PostgreSQL**, không qua PgBouncer.

Mỗi tệp chạy trong một giao dịch có `lock_timeout` 5 giây (đổi bằng `--lock-timeout`). Cuối giao dịch công cụ tự gọi `tenancy.protect_all()`, từ chối nếu còn bảng chưa bảo vệ hay view thiếu `security_invoker`, và cấp quyền cho schema mới như [`99-bao-ve.sql`](../schema/99-bao-ve.sql). Trong tệp không viết `BEGIN`, `COMMIT`, `tenancy.protect`, `GRANT` cho bảng thường. Hỏng thì cả tệp được hoàn tác; các tệp trước đó ở lại. Gặp `lock timeout` thì chạy lại lúc ít việc.

## Mở rộng rồi thu gọn

Trong lúc triển khai, bản cũ và bản mới chạy cùng lúc. Vì vậy:

- **Mở rộng** (mặc định): chỉ thêm. Chạy trước khi đưa bản mới lên. Bản cũ phải chạy được như không có gì xảy ra.
- **Thu gọn** (dòng đầu tệp là `-- phase: contract`): xoá, đổi tên, siết ràng buộc. Chạy sau khi mọi máy đã lên bản mới và không cần lui lại. Tệp mở rộng không được dựa vào tệp thu gọn chưa chạy.

Công cụ soát **thô** tệp mở rộng: từ chối `DROP` (trừ `DROP NOT NULL`), `RENAME`, `SET SCHEMA`, đổi kiểu cột, `SET NOT NULL`, thêm cột `NOT NULL` không có `DEFAULT`, `TRUNCATE`, `DELETE FROM`. Nó không hiểu SQL: không thấy lệnh trong `EXECUTE` hay trong hàm, cũng không biết `CHECK`, `UNIQUE` mới có làm bản cũ ghi hỏng không. Người duyệt vẫn phải đọc.

Câu đã cân nhắc là an toàn thì đặt một dòng `-- an-toan: <lý do>` ngay trước; dòng đó chỉ miễn cho đúng một câu.

### Ví dụ 1: đổi tên cột `iam.person.full_name` thành `display_name`

Không `RENAME`: bản cũ sẽ hỏng ngay. Tại mỗi lúc, bản đang chạy và bản kế tiếp phải cùng đọc được dữ liệu của nhau, nên cần ba bản phát hành.

`0001-them-display-name.sql`, chạy trước **bản 1**. Bản 1 ghi cả hai cột, vẫn đọc `full_name`:

```sql
ALTER TABLE iam.person ADD COLUMN display_name text;
```

`0002-chep-display-name.sql`, chạy khi mọi máy đã ở bản 1 (chép sớm hơn thì máy cũ vẫn sửa `full_name` mà không sửa cột mới). Sau đó đưa **bản 2** lên: đọc `display_name`, vẫn ghi cả hai:

```sql
-- phase: contract
UPDATE iam.person SET display_name = full_name WHERE display_name IS DISTINCT FROM full_name;
ALTER TABLE iam.person ALTER COLUMN display_name SET NOT NULL;
```

`0003-full-name-duoc-trong.sql`, chạy trước **bản 3** (chỉ ghi `display_name`):

```sql
ALTER TABLE iam.person ALTER COLUMN full_name DROP NOT NULL;
```

`0004-xoa-full-name.sql`, chạy khi mọi máy đã ở bản 3:

```sql
-- phase: contract
ALTER TABLE iam.person DROP COLUMN full_name;
```

Bảng lớn thì chép dữ liệu thành nhiều đợt bằng việc nền, không `UPDATE` cả bảng trong migration.

### Ví dụ 2: thêm một trạng thái vào `CHECK`

Nới ràng buộc phải xoá rồi tạo lại, nhưng bản cũ vẫn ghi được, nên là mở rộng:

```sql
-- an-toan: chỉ nới danh sách trạng thái, giá trị cũ vẫn hợp lệ
ALTER TABLE circulation.hold DROP CONSTRAINT hold_state_check;
ALTER TABLE circulation.hold ADD CONSTRAINT hold_state_check
  CHECK (state IN ('waiting','ready','in_transit','fulfilled','expired','cancelled')) NOT VALID;
ALTER TABLE circulation.hold VALIDATE CONSTRAINT hold_state_check;
```

Mã chỉ được ghi trạng thái mới sau khi mọi máy đã hiểu nó. `check` so cả tên ràng buộc: đặt đúng tên PostgreSQL tự sinh cho tệp lược đồ (`<bảng>_<cột>_check`).

## Chưa làm

- `CREATE INDEX CONCURRENTLY` không chạy được vì mỗi tệp là một giao dịch; chỉ mục trên bảng lớn sẽ chặn ghi trong lúc tạo.
- `check` chỉ so lược đồ, không kiểm lệnh chép dữ liệu. Thử trên bản sao dữ liệu thật trước khi phát hành ([mục 9.6](../../09-nhieu-truong.md#96-thêm-khôi-phục-và-gỡ-một-trường)).
