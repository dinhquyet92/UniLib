# Hướng dẫn cho AI làm tiếp UniLib

UniLib là hệ thống thư viện số cho nhiều trường đại học, xây mới hoàn toàn.

**Đọc trước khi làm:** [quy trình làm song song](docs/quy-trinh-song-song.md), [tiến độ và việc tiếp theo](docs/12-tien-do.md), [kiến trúc](docs/01-kien-truc.md), rồi tài liệu của phần định sửa (bảng trong [README](README.md)).

**Nhiều nhánh chạy cùng lúc.** Thêm tính năng là thêm tệp mới, không sửa danh sách chung. Tài liệu tính năng mới ở `docs/dac-ta/<tên>.md`, không đánh số, cuối tệp ghi "Đã làm" và "Chưa làm". `README.md` và `docs/12-tien-do.md` do người điều phối cập nhật khi gộp `develop` vào `main`; nhánh tính năng không sửa.

## Người dùng đã chốt, đừng tự đổi

- Trả lời người dùng bằng tiếng Việt, ngắn, dễ hiểu. Tài liệu, chú thích và thông điệp commit cũng bằng tiếng Việt.
- API NestJS, CSDL PostgreSQL, **toàn bộ** giao diện Next.js, tệp lưu ở SeaweedFS.
- Nhiều trường **dùng chung một CSDL**. Nhận diện của từng trường là dữ liệu trong CSDL, không viết cứng trong mã.
- Giao diện theo phong cách A "học thuật, trang trọng" ([mục 9.4](docs/09-nhieu-truong.md)).
- Đăng nhập chung bằng WSO2. LMS nối qua giao diện tương thích DSpace ([tài liệu 8](docs/08-tuong-thich-dspace.md)).
- Vai trò quản trị không kèm quyền xem dữ liệu nghiệp vụ; chỉ người được trường cấp đúng vai trò mới xem được, kể cả khi hỗ trợ kỹ thuật ([mục 9.5](docs/09-nhieu-truong.md#95-ai-quản-lý)).
- "Hệ sinh thái có sẵn" là phần mềm Quản lý đào tạo. Trường không có phần mềm thư viện cũ, nên không có việc chuyển dữ liệu từ đó.

## Quy tắc mã

- Mọi bảng nghiệp vụ có `tenant_id` và RLS. `pnpm db:verify` sẽ báo nếu thiếu; bảng, ràng buộc mới thì thêm kiểm tra vào `docs/database/verify/` ở tệp cùng số.
- Chỉ chạm CSDL qua `Database.transaction()` và `` sql`...` ``. Trường suy ra từ tên miền, không nhận từ tham số.
- Module gọi nhau qua `public.ts` hoặc `public/<chủ đề>.ts`. Module, vai trò, việc nền, menu tự đăng ký ([cách làm](docs/quy-trinh-song-song.md#2-thêm-một-phần-thì-đặt-tệp-ở-đâu)). Mọi endpoint phải khai `@Access`, thiếu là bị chặn.
- API dùng tài khoản thuộc `unilib_app`; worker và lệnh vận hành dùng `unilib_worker`. Đừng cấp quyền đi qua mọi trường cho API.
- Chỉ mục OpenSearch chỉ trả về mã; dữ liệu và quyền luôn đọc lại từ PostgreSQL.
- Quyền đọc tài liệu số chỉ quyết ở `apps/api/src/modules/access/decide.ts`. Trình duyệt không bao giờ nhận địa chỉ hay khoá SeaweedFS.
- Lược đồ ở `docs/database/schema/`, mỗi module một tệp, số đầu tên là tầng: chỉ tham chiếu bảng ở số nhỏ hơn. Lược đồ đã đóng băng (2026-12-25): đổi `schema/` phải kèm tệp migration ở `docs/database/migrations/` ([cách làm](docs/database/migrations/README.md)); không sửa `baseline.sql`.
- Sửa `packages/` hay mã giao diện thì phải build lại trước khi chạy thử.

## Kiểm tra trước khi đẩy

CI trên GitHub có thể không khởi động được vì hết hạn mức, nên chạy trên máy. Một lệnh chạy đủ, bắt buộc đạt trước khi mở pull request:

```bash
pnpm kiem-tra
```

Trong lúc làm thì dùng `pnpm kiem-tra --nhanh`. Lệnh đủ gồm các bước dưới đây, thêm kiểm liên kết trong tài liệu và nhắc tệp dùng chung; chạy tay từng bước khi cần:

```bash
docker compose up -d --wait
```

```bash
docker build -t unilib/file-processor:dev apps/file-processor
```

```bash
pnpm install --frozen-lockfile && pnpm typecheck && pnpm build
```

```bash
pnpm db:verify
```

```bash
TEST_ADMIN_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres pnpm test
```

```bash
PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=postgres scripts/thu-chay.sh
```

Ảnh `unilib/file-processor:dev` (OCR, làm sạch PDF, [tài liệu 16](docs/16-ocr-toan-van.md)) cần cho bài thử và lệnh cuối; dựng lại khi sửa `apps/file-processor`. Máy sau proxy có chứng chỉ riêng: thêm `--network host --build-arg HTTPS_PROXY=... --secret id=ca,src=<tệp chứng chỉ>`.
Lệnh cuối chạy cả `pnpm db:verify` và trọn luồng bằng trình duyệt thật; đặt `CHROMIUM_PATH` nếu máy không có Chrome. Nó cần các cổng 3995 đến 3999 còn trống. Bài thử lúc đạt lúc hỏng thì tìm nguyên nhân thật: đã có lần đó là lỗi của trình đọc, không phải của bài thử.

## Git

- **Mọi thay đổi vào `develop` trước, không bao giờ thẳng vào `main`.** `develop` là nơi hợp nhất và kiểm tra; `main` là bản để triển khai.
  1. Tách nhánh việc từ `develop` mới nhất.
  2. Mở pull request vào `develop`. GitHub chọn sẵn `main` làm nhánh đích, nên phải tự đổi.
  3. Gộp xong thì chạy lại mọi kiểm tra ở trên với `develop`. Đạt hết mới mở pull request từ `develop` vào `main`.
  4. Xoá nhánh việc đã gộp. Không xoá `develop` và `main`.
- Hỏi người dùng trước khi mở hay merge pull request. Merge bằng **Create a merge commit**.
- Không ghi vào kho mã: bí mật, IP máy chủ LMS, tên trường có thật, thông tin cá nhân của người dùng.
