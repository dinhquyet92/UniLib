# UniLib

Hệ thống thư viện số cho các trường đại học, một bản cài phục vụ nhiều trường với nhận diện và dữ liệu riêng: tìm kiếm hợp nhất, kho tài liệu nội sinh, mượn trả, học liệu theo học phần, tích hợp sẵn với LMS và quản lý đào tạo.

**Trạng thái:** đang thiết kế. Mã hiện có gồm khung API và khung cổng web, đã có đăng nhập riêng cho từng trường qua OpenID Connect (thử với WSO2 7.1), tìm kiếm, trang tài liệu và bài thử ranh giới giữa các trường. Chưa có biên mục, mượn trả, trình đọc và ứng dụng quản trị, chưa dùng thật được. Xây mới hoàn toàn, không thay thế phần mềm thư viện nào.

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
| [11. Rà soát lược đồ](docs/11-ra-soat-schema.md) | Kết quả rà schema.sql, đề xuất chỉnh | Backend |

Lược đồ CSDL: [`docs/database/schema.sql`](docs/database/schema.sql), kiểm tra bằng [`verify.sql`](docs/database/verify.sql).

## Chạy thử

Cần Node.js 22 trở lên, pnpm, Docker và `psql`.

```bash
pnpm install
```

```bash
docker compose up -d --wait
```

```bash
pnpm test
```

Bài thử tự tạo CSDL riêng từ `docs/database/schema.sql` rồi xoá. Để chạy cả bản build thật của API và cổng web, đăng nhập và tìm tài liệu ở hai trường với máy chủ định danh giả:

```bash
pnpm build && PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=postgres scripts/thu-chay.sh
```

| Nơi | Nội dung |
|---|---|
| `apps/api/src/database/` | Cửa duy nhất tới CSDL: giao dịch gắn trường, SQL có tham số |
| `apps/api/src/tenancy/` | Suy ra trường từ tên miền, ngữ cảnh trường, tác vụ nền |
| `apps/api/src/auth/` | Kiểm token, nối tài khoản với hồ sơ, chặn mặc định mọi endpoint chưa khai báo quyền |
| `apps/api/src/modules/` | Nhận diện, danh mục, tìm kiếm; quyền đọc và mượn trả mới có phần đọc |
| `apps/api/src/worker.ts` | Việc nền: cập nhật và dựng lại chỉ mục tìm kiếm. Cần `OPENSEARCH_URL` |
| `apps/api/test/` | Bài thử gọi chéo trường, đăng nhập, tìm kiếm |
| `apps/web/` | Cổng bạn đọc (Next.js): trang chủ, tìm kiếm, trang tài liệu, tài khoản, đăng nhập |
| `packages/auth/` | Phiên đăng nhập dùng chung cho cổng bạn đọc và ứng dụng quản trị sau này |
| `packages/test-idp/` | Máy chủ định danh giả, chỉ cho bài thử |
| `scripts/wso2-dev.mjs` | Cấu hình một WSO2 trống trên máy phát triển |
| `docs/database/seed-truong-dau-tien.sql` | Tạo trường đầu tiên với phong cách A |

## CI

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) chạy mỗi lần đẩy lên và mỗi pull request: bài thử API và cổng web, nạp `schema.sql` rồi chạy `verify.sql` trên PostgreSQL 18, và kiểm tra liên kết tương đối trong tài liệu Markdown. GitHub Actions có thể bị ngưng khi hết hạn mức; khi đó chạy lại các lệnh trong mục "Chạy thử" ở máy trước khi mở PR.
