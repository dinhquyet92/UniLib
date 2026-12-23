# UniLib

Hệ thống thư viện số cho các trường đại học, một bản cài phục vụ nhiều trường với nhận diện và dữ liệu riêng: tìm kiếm hợp nhất, kho tài liệu nội sinh, mượn trả, học liệu theo học phần, tích hợp sẵn với LMS và quản lý đào tạo.

**Trạng thái:** đang thiết kế, chưa có mã ứng dụng. Xây mới hoàn toàn, không thay thế phần mềm thư viện nào.

**Kiến trúc trong một câu:** modular monolith NestJS trên PostgreSQL, tệp lưu ở SeaweedFS, toàn bộ giao diện bằng Next.js, chỉ tách riêng phần xử lý tệp, phát nội dung số và cầu nối thiết bị.

## Tài liệu thiết kế

| | Nội dung | Dành cho |
|---|---|---|
| [1. Kiến trúc](docs/01-kien-truc.md) | Các quyết định lớn, công nghệ, SEO, tìm kiếm, phạm vi | Mọi người, đọc trước |
| [2. Chức năng](docs/02-chuc-nang.md) | Tính năng theo vai trò và giai đoạn | Thư viện, nghiệp vụ |
| [3. Dữ liệu](docs/03-du-lieu.md) | Mô hình, ràng buộc, vòng đời dữ liệu cá nhân, tạo dữ liệu ban đầu | Backend |
| [4. Tích hợp](docs/04-tich-hop.md) | SSO, LMS, đào tạo, API, webhook | Backend, đội LMS/đào tạo |
| [5. Bảo mật](docs/05-bao-mat.md) | Mối đe doạ, phân quyền, bảo vệ nội dung, pháp lý | Bảo mật, pháp chế |
| [6. Vận hành và lộ trình](docs/06-van-hanh-lo-trinh.md) | Hạ tầng, SLO, sao lưu, giai đoạn, rủi ro, câu hỏi mở | Lãnh đạo, DevOps |
| [7. Lưu trữ SeaweedFS](docs/07-luu-tru-seaweedfs.md) | Bucket, dung lượng, bảo mật, sao lưu tệp | DevOps, backend |
| [8. Tương thích DSpace](docs/08-tuong-thich-dspace.md) | Hợp đồng kết nối với LMS, quyền đọc, kết quả xác nhận | Đội LMS, backend |
| [9. Nhiều trường](docs/09-nhieu-truong.md) | Tách dữ liệu theo trường, nhận diện thương hiệu, thêm và gỡ một trường | Lãnh đạo, backend, DevOps |
| [10. Liên thông hệ sinh thái](docs/10-lien-thong-he-sinh-thai.md) | SSO, đồng bộ người dùng, tra cứu chéo, LTI, OAI-PMH, SCORM với LMS | Backend, đội LMS |

Lược đồ CSDL: [`docs/database/schema.sql`](docs/database/schema.sql), kiểm tra bằng [`verify.sql`](docs/database/verify.sql).

## Chạy thử lược đồ CSDL

Repo chưa có mã ứng dụng, phần chạy được duy nhất là lược đồ PostgreSQL. Cần PostgreSQL 18 (dùng `uuidv7()`) và quyền superuser trên một CSDL trống:

```bash
docker run -d --name unilib-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:18
export PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=postgres
psql -v ON_ERROR_STOP=1 -f docs/database/schema.sql
psql -v ON_ERROR_STOP=1 -f docs/database/verify.sql   # in "OK ..." cho từng bất biến, dữ liệu thử được rollback
```

`verify.sql` chạy trên CSDL vừa nạp, muốn chạy lại thì dựng CSDL trống mới.

## CI

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) chạy mỗi lần đẩy lên và mỗi pull request: nạp `schema.sql` rồi chạy `verify.sql` trên PostgreSQL 18, và kiểm tra các liên kết tương đối trong tài liệu Markdown.

