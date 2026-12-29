# Bảo quản tài liệu số: kiểm toàn vẹn và khôi phục tệp

Đặc tả: [bao-quan-thong-ke.md](../../docs/dac-ta/bao-quan-thong-ke.md), mục 3.1 (kiểm) và 3.2 (khôi phục). Kho tệp và bản sao lưu: [docs/07](../../docs/07-luu-tru-seaweedfs.md#75-sao-lưu).

| Tệp | Là gì |
|---|---|
| `khoi-phuc-tep.mjs` | Khôi phục **một** tệp bị báo hỏng hay mất từ một bản ứng viên có SHA-256 đúng |
| `khoi-phuc-tep.test.mjs` | Bài thử, chạy trên CSDL tạm và kho tệp giả |

Cần Node 22, `psql`, và gói kho tệp đã build (`pnpm packages`). Chạy bằng tài khoản CSDL thuộc `unilib_worker` (nối thẳng PostgreSQL, mật khẩu trong `~/.pgpass`) và khoá S3 `worker` ở `SECRETS_DIR`.

```bash
node --test ops/bao-quan/khoi-phuc-tep.test.mjs   # cần PostgreSQL; đổi máy chủ bằng TEST_ADMIN_URL
```

`pnpm kiem-tra` hiện **không** chạy bài thử này: chạy tay và ghi vào pull request.

## Việc kiểm làm gì

Việc nền `Kiểm toàn vẹn tệp` (chỉ worker chạy, và chỉ khi trường bật cờ **Bảo quản tài liệu số**) đọc luồng từng tệp `original` (bucket `originals`) và `reading` (bucket `serving`), băm SHA-256 rồi so với `repository.file`. **Chỉ phát hiện, không tự sửa.**

- Ban đêm, trong cửa sổ giờ (mặc định 22:00 đến 05:00 giờ Việt Nam), tối đa 8 MB/giây mỗi worker, mỗi tệp kiểm lại sau 90 ngày. Chỉnh ở màn hình **Báo cáo toàn vẹn tệp**. Hai giờ bằng nhau là kiểm cả ngày. Giá trị mặc định là giả định, **chưa đo trên cụm thật**.
- Thấy lệch hay mất lần đầu thì **chờ 1 giờ rồi kiểm lại** (loại lỗi đọc tạm). Vẫn hỏng thì mới đổi trạng thái sang `mismatch` (băm khác) hoặc `missing` (không còn tệp), báo người giữ vai trò `preservation`.
- Lỗi mạng, hết giờ, `AccessDenied` là `error`, **không** tính là hỏng. Năm lần liền thì báo "kho không đọc được" (kho hay mạng có sự cố, không phải tệp hỏng) và nghỉ 15 phút.
- Hỏng không tự chặn đọc. Thủ thư quyết ở màn hình.

## Quy trình khi có tệp hỏng

1. Thủ thư mở **Báo cáo toàn vẹn tệp**, xem tệp `mismatch` hay `missing`, bấm **Kiểm lại** để loại lỗi tạm. Việc kiểm lại do worker làm trong vòng một phút, không chờ cửa sổ giờ.
2. **Bản đọc** (`reading`) hỏng, khi bản gốc còn nguyên: có thể dựng lại từ `original`, nhưng **chưa có lệnh riêng**. `apps/api/dist/reprocess.js` chỉ xếp hàng tài liệu chưa từng xử lý (`processing IS NULL`), không nhặt bản đọc đã xử lý mà bị hỏng. Hiện có hai cách: (a) lấy phiên bản S3 cũ của đúng khoá bản đọc làm ứng viên rồi chạy bước 4 và 5 (bản dựng không giống từng byte, nên chỉ ứng viên **chính là bản cũ** mới khớp SHA-256); (b) gửi lại bản gốc thành phiên bản mới qua màn hình biên mục, rồi ghi cách xử lý "Đã dựng lại" cho tệp cũ. Ảnh trang (`page_images`) không nằm trong việc kiểm này.
3. **Bản gốc** (`original`): tìm bản ứng viên, rồi cho công cụ kiểm tra và ghi:
   - **(a) Phiên bản S3 cũ của đúng khoá.** Bucket có phiên bản hoá. Liệt kê và tải về bằng tài khoản quản trị kho:

     ```bash
     aws --endpoint-url "$S3_ENDPOINT" s3api list-object-versions --bucket <mã trường>-originals --prefix <khoá của tệp>
     aws --endpoint-url "$S3_ENDPOINT" s3api get-object --bucket <mã trường>-originals --key <khoá> --version-id <phiên bản> ung-vien.pdf
     ```

     Khoá của tệp: `SELECT storage_key FROM repository.file WHERE id = '<mã tệp>';`.
   - **(b) Địa điểm `filer.backup`** ([docs/07, mục 7.5](../../docs/07-luu-tru-seaweedfs.md#75-sao-lưu)): lấy tệp cùng đường dẫn từ bản sao.
4. Xem trước (mặc định, không ghi gì):

   ```bash
   export UNILIB_DB='postgres://...'   # tài khoản thuộc unilib_worker
   node ops/bao-quan/khoi-phuc-tep.mjs --truong <mã trường> --tep <mã tệp> --ung-vien ung-vien.pdf
   ```

   Công cụ tính SHA-256 của ứng viên và **chỉ nhận khi bằng đúng `file.sha256` (và đúng cỡ)**. Không bằng thì từ chối, kể cả khi đã xác nhận.
5. Ghi:

   ```bash
   node ops/bao-quan/khoi-phuc-tep.mjs --truong <mã trường> --tep <mã tệp> --ung-vien ung-vien.pdf --xac-nhan <mã tệp>
   ```

   Công cụ ghi ứng viên vào **cùng khoá** bằng `ObjectStorage.put` (thêm phiên bản mới; bản hỏng vẫn nằm trong Object Lock đến hết hạn), **đọc lại và băm lại ngay**, rồi mới ghi sự kiện bảo quản `restore`, audit, dòng kiểm `ok` và đặt tệp về `ok`. Đọc lại không khớp thì tệp vẫn báo hỏng và có sự kiện thất bại.
6. **Không còn ứng viên nào đúng SHA-256**: đánh dấu mất và xin lại bản từ tác giả hay nơi nộp.

   ```bash
   node ops/bao-quan/khoi-phuc-tep.mjs --truong <mã trường> --tep <mã tệp> --danh-dau-mat --ly-do "Tác giả không còn bản" --xac-nhan <mã tệp>
   ```

   Tệp `lost` không bị kiểm nữa; khi tìm lại được bản đúng thì vẫn chạy bước 4 và 5.

**Không bao giờ sửa `sha256` trong CSDL để "khớp" tệp hỏng.** Bản ghi tệp bất biến; mã hash trong CSDL là chuẩn để đối chiếu.

## Chưa thử

- Ngân sách I/O trên cụm 4 máy thật ([docs/07, mục 7.7](../../docs/07-luu-tru-seaweedfs.md)).
- `filer.backup` thật và việc lấy tệp ứng viên từ đó.
- Công cụ với kho SeaweedFS thật qua dòng lệnh (bài thử dùng kho giả; việc kiểm bằng kho thật nằm ở `apps/api/test/fixity.test.ts`).
