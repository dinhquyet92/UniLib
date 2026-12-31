# UniLib

Hệ thống thư viện số cho các trường đại học, một bản cài phục vụ nhiều trường với nhận diện và dữ liệu riêng: tìm kiếm hợp nhất, kho tài liệu nội sinh, mượn trả, học liệu theo học phần, tích hợp sẵn với LMS và quản lý đào tạo.

**Trạng thái:** phần mềm của giai đoạn 1 đến 3 đã viết xong, chạy được trên máy phát triển và đã kiểm bằng dữ liệu giả; chưa cài ở trường nào ([tiến độ](docs/12-tien-do.md)). Gồm đăng nhập riêng từng trường qua OpenID Connect (thử với WSO2 7.1), tìm kiếm, kho số và [trình đọc PDF online](#đọc-online), OCR toàn văn, biên mục, [giao diện tương thích DSpace và OAI-PMH cho LMS](docs/08-tuong-thich-dspace.md), nộp luận văn, học liệu theo học phần, mượn trả bản in (liên cơ sở, trạm tự mượn qua SIP2, kiểm kê, quầy khi mất mạng), thông báo và webhook, không nợ cho phần mềm đào tạo, thu phí bằng VietQR, đặt phòng, mua bổ sung, thống kê kiểm định và trợ lý AI. Từ 27/12/2026 có thêm: phát ảnh trang mã hoá cho tài liệu được bảo vệ, đọc offline có đệm mã hoá, kho tài liệu chuẩn (duyệt kho, giấy phép, `oai_openaire`, SEO, yêu cầu bản sao), bảo quản tệp và thống kê lượt dùng COUNTER kèm SUSHI, API công khai (OpenAPI, giới hạn tốc độ, token máy, nhật ký thao tác), các yêu cầu pháp lý Việt Nam (Dữ liệu của tôi, xoá và ẩn danh, hạn chế công bố luận văn, báo cáo theo thông tư), tạp chí định kỳ và hoá đơn, liên thư viện, authority, giao diện dùng chung và tiếng Anh cho cổng bạn đọc, cùng bộ [cài đặt](docs/van-hanh/cai-dat.md) cho máy ảo. Lược đồ CSDL đã đóng băng: đổi lược đồ phải kèm migration. Chưa thử với hệ thống thật của trường (WSO2, phần mềm đào tạo, ngân hàng, thiết bị SIP2/RFID, mail server, mô hình AI) nên chưa dùng thật được; liên trường và ứng dụng di động (giai đoạn 4) chưa làm. Xây mới hoàn toàn, không thay thế phần mềm thư viện nào.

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
| [11. Rà soát lược đồ](docs/11-ra-soat-schema.md) | Kết quả rà lược đồ CSDL, đề xuất chỉnh | Backend |
| [12. Tiến độ](docs/12-tien-do.md) | Đã làm, chưa làm, việc tiếp theo, đang chờ ai | Mọi người, và AI làm tiếp ([quy tắc](AGENTS.md)) |
| [13. Nộp và duyệt luận văn](docs/13-nop-duyet-luan-van.md) | Quy trình, quyền, API, màn hình, tiêu chí nghiệm thu | Thư viện, backend |
| [14. Mượn trả bản in](docs/14-muon-tra.md) | Luật mượn, mượn, trả, gia hạn, đặt trước, phí, xác nhận không nợ: quy trình, quyền, API, màn hình | Thư viện, backend |
| [15. Học liệu theo học phần](docs/15-hoc-lieu-hoc-phan.md) | Nhập CSV từ Quản lý đào tạo, đối chiếu với kho, cảnh báo thiếu bản | Thư viện, backend |
| [16. OCR và tìm trong toàn văn](docs/16-ocr-toan-van.md) | Bộ xử lý tệp cách ly, OCR tiếng Việt, làm sạch PDF, chỉ mục trang | Backend, DevOps, thư viện |
| [17. Tìm kiếm và nhập liệu](docs/17-tim-kiem-nhap-lieu.md) | Gợi ý khi gõ, lọc theo khoa, trích dẫn, nhập bảng tính kèm ZIP, nhận diện, bộ sưu tập | Backend, frontend, thủ thư |
| [18. Các việc nhỏ còn nợ](docs/18-viec-nho-con-no.md) | Gỡ nhật ký cũ, hạn mức dung lượng, tài khoản chưa khớp, phân quyền và đăng nhập cho quản trị trường | Backend, frontend, quản trị trường |
| [Cài đặt](docs/van-hanh/cai-dat.md), [runbook](docs/van-hanh/runbook.md), [biến môi trường](docs/van-hanh/bien-moi-truong.md) | Cài trên máy ảo, tạo trường bằng `unilib-admin`, xử lý sự cố, mọi biến môi trường | DevOps |
| [Plan hoàn thiện](docs/ke-hoach/hoan-thien.md) | Các đợt A đến F và giao diện G0 đến G2, thứ tự, điểm dễ conflict | Mọi người viết mã |
| [Quy trình làm song song](docs/quy-trinh-song-song.md) | Thêm tính năng ở đâu để không conflict, các bước tới lúc gộp | Mọi người viết mã |
| [Kế hoạch giai đoạn 2 đến 4](docs/ke-hoach/giai-doan-2-4.md) | Thứ tự việc, chia thread, hợp đồng giữa các phần | Mọi người |

Tài liệu từng tính năng của giai đoạn 2 đến 4 nằm ở [`docs/dac-ta/`](docs/dac-ta), không đánh số; mỗi tệp có mục "Đã làm" và "Chưa làm". Kế hoạch cũ ở [`docs/ke-hoach/`](docs/ke-hoach).

Lược đồ CSDL: [`docs/database/schema/`](docs/database/schema), mỗi module một tệp (đã đóng băng, đổi thì thêm [migration](docs/database/migrations/README.md)); kiểm tra ở [`docs/database/verify/`](docs/database/verify), chạy bằng `pnpm db:verify`.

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

Bài thử tự tạo CSDL riêng từ `docs/database/schema/` rồi xoá. Để chạy cả bản build thật của API, cổng web, ứng dụng thủ thư và nơi phát tệp, từ lúc thủ thư nhập sách tới lúc bạn đọc tìm thấy và đọc online bằng trình duyệt thật (cần Chrome, hoặc đặt `CHROMIUM_PATH`):

```bash
pnpm build && PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=postgres scripts/thu-chay.sh
```

## Cài đặt

Cài trên máy ảo bằng Docker Compose, PostgreSQL ở máy riêng: làm theo [hướng dẫn cài đặt](docs/van-hanh/cai-dat.md). Tạo trường bằng lệnh `unilib-admin tenant create` (mục 6 của hướng dẫn); `docs/database/seed-truong-dau-tien.sql` vẫn dùng được trên máy phát triển nhưng không chạy lại được. Khoá bọc ảnh trang `content-kek-<v>.key` và khoá đệm đọc offline `content-cache-<v>.key` nằm trong thư mục bí mật của media-gateway; đổi khoá theo [runbook](docs/van-hanh/runbook.md), giữ tệp cũ. Danh sách đủ biến môi trường ở [bảng biến môi trường](docs/van-hanh/bien-moi-truong.md); bảng dưới đây chỉ là các biến của phần đọc online.

## Đọc online

Ngoài API và cổng web, phần đọc online cần kho tệp SeaweedFS, máy quét ClamAV (đều có trong `compose.yaml`) và `apps/media-gateway`. Với mỗi trường:

1. Thêm tên miền phát tệp vào `tenancy.domain` với `app = 'media'`. Tên này phải cùng tên miền gốc với cổng web (`lib.truong.edu.vn` và `media.lib.truong.edu.vn`), nếu không trình duyệt sẽ chặn cookie.
2. Tạo bucket và khoá riêng của trường: `node scripts/tao-kho-tep.mjs <mã trường>`.
3. Chạy API và `apps/api/dist/worker.js` với `S3_ENDPOINT`, `SECRETS_DIR`; worker cần thêm địa chỉ ClamAV. Thiếu worker thì tệp tải lên nằm chờ quét mãi.
4. Thủ thư tải tệp ở mục “Bản đọc online” của trang sửa biểu ghi. Kỹ thuật viên có thể nạp bằng lệnh, đi cùng một đường xử lý; chạy không tham số để xem hướng dẫn:

```bash
node apps/api/dist/ingest.js --truong <mã trường> --bieu-ghi <mã biểu ghi> --tep sach.pdf --muc read_online --can-cu publisher_contract --giay-phep "Hợp đồng 12/2026"
```

| Biến môi trường | Dùng ở | Ý nghĩa |
|---|---|---|
| `DATABASE_URL` | API, worker, các lệnh | API dùng tài khoản thuộc `unilib_app`. Worker, lệnh nạp tệp và lệnh xuất dữ liệu dùng tài khoản thuộc `unilib_worker` |
| `MEDIA_GATEWAY_KEY` | API, media-gateway | Khoá chung, ít nhất 32 ký tự |
| `S3_ENDPOINT`, `SECRETS_DIR` | API, worker, media-gateway, lệnh nạp tệp | Kho tệp và thư mục khoá `<mã trường>/s3-*`. API chỉ cần `s3-upload`, worker chỉ cần `s3-worker`, media-gateway chỉ cần `s3-media`; lệnh nạp tệp cần hai khoá đầu |
| `API_URL` | media-gateway, cổng web | Địa chỉ API trong mạng nội bộ |
| `CLAMD_HOST`, `CLAMD_PORT` | worker, lệnh nạp tệp | Máy quét virus |
| `TRUSTED_PROXIES` | API | Địa chỉ proxy và cổng web. Thiếu thì tài liệu "chỉ đọc tại thư viện" không nhận ra mạng thư viện |
| `READ_PAGES_PER_HOUR` | API | Nhịp đọc, mặc định 1000 trang mỗi giờ |
| `WEB_PORT`, `MEDIA_PORT`, `REPO_PORT`, `ALLOW_HTTP=1` | API; `ALLOW_HTTP` thêm ở media-gateway, cổng web | Chỉ cho máy phát triển |

## Kết nối LMS

1. Thêm tên miền kho vào `tenancy.domain` với `app = 'repo'` (`unilib-admin tenant create` và bản seed trường đầu tiên đều đã thêm `kho.<tên miền>`), và cho proxy chia đường theo [mục 8.2](docs/08-tuong-thich-dspace.md#82-địa-chỉ-và-cấu-hình).
2. Khi có tiền tố handle đã đăng ký thì đặt `tenancy.tenant.handle_prefix`; worker tự cấp handle cho tài liệu đã công bố. Chưa có tiền tố thì LMS vẫn dùng được, chỉ OAI-PMH là trống. Đừng tự nghĩ ra tiền tố, vì handle đã phát đi thì không đổi được.
3. Phía LMS đặt ba địa chỉ ở cùng mục 8.2.


| Nơi | Nội dung |
|---|---|
| `apps/api/src/database/` | Cửa duy nhất tới CSDL: giao dịch gắn trường, SQL có tham số |
| `apps/api/src/tenancy/` | Suy ra trường từ tên miền, ngữ cảnh trường, tác vụ nền |
| `apps/api/src/auth/` | Kiểm token, nối tài khoản với hồ sơ, chặn mặc định mọi endpoint chưa khai báo quyền |
| `apps/api/src/modules/` | Nhận diện, danh mục, tìm kiếm, quyền đọc và phiên đọc, nạp tệp, trang đang đọc; học liệu, mượn trả, sự kiện và thông báo, đào tạo, thanh toán, đặt phòng, mua bổ sung, kiểm kê, tự mượn, thống kê, trợ lý AI. Mỗi module tự đăng ký ở `manifest.ts` |
| `apps/api/src/worker.ts` | Chạy mọi việc nền mà các module khai bằng `@BackgroundJob`: cập nhật và dựng lại chỉ mục tìm kiếm, đóng lượt mượn số quá hạn, quét và cất tệp tải lên, tạo trước phân vùng nhật ký. Phải luôn có một worker chạy. Cần `OPENSEARCH_URL` |
| `apps/api/src/ingest.ts` | Lệnh nạp PDF cho kỹ thuật viên, dùng chung đường xử lý với màn hình tải tệp |
| `apps/api/src/export.ts` | Lệnh xuất sổ phí phạt và nhật ký của một trường đang rời đi ([quy trình](docs/09-nhieu-truong.md#96-thêm-khôi-phục-và-gỡ-một-trường)) |
| `apps/api/src/modules/repository/` | Nhận tệp từng phần, quét virus, kiểm PDF, băm, cất vào kho; màn hình bản đọc online |
| `apps/api/src/modules/integration/` | Cho hệ thống khác: REST kiểu DSpace, OAI-PMH, `/.well-known/unilib` |
| `apps/api/test/` | Bài thử gọi chéo trường, đăng nhập, tìm kiếm, hợp đồng với LMS |
| `apps/api/src/modules/catalog/` | Biên mục: biểu ghi, bản in, cảnh báo trùng, nhật ký, MARC 21, lấy biểu ghi qua SRU |
| `apps/admin/` | Ứng dụng thủ thư (Next.js): biểu ghi, bản in, bản đọc online, nhập và xuất MARC. Tên miền riêng, bắt buộc xác thực hai bước |
| `apps/web/` | Cổng bạn đọc (Next.js): trang chủ, tìm kiếm, trang tài liệu, trình đọc PDF, tài khoản, đăng nhập |
| `apps/media-gateway/` | Phát tệp theo dải từ tên miền riêng, hỏi quyền API trước mỗi dải; phát tệp mở ở tên miền kho |
| `apps/sip-bridge/`, `apps/file-processor/` | Cầu nối SIP2 cho trạm tự mượn; bộ xử lý tệp cách ly (OCR, làm sạch PDF) |
| `ops/`, `tests/` | Đo đạc, sao lưu, migration, PgBouncer, bài thử tải và trợ năng |
| `packages/storage/` | Cửa duy nhất tới SeaweedFS, tạo bucket và khoá cho từng trường |
| `packages/auth/` | Phiên đăng nhập dùng chung cho cổng bạn đọc và ứng dụng thủ thư |
| `packages/test-idp/` | Máy chủ định danh giả, chỉ cho bài thử |
| `scripts/wso2-dev.mjs` | Cấu hình một WSO2 trống trên máy phát triển |
| `docs/database/seed-truong-dau-tien.sql` | Tạo trường đầu tiên với phong cách A trên máy phát triển (không chạy lại được; cài thật dùng `unilib-admin`) |

## CI

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) chạy mỗi lần đẩy lên và mỗi pull request: bài thử API và cổng web, nạp lược đồ rồi chạy `pnpm db:verify` trên PostgreSQL 18, và kiểm tra liên kết tương đối trong tài liệu Markdown. GitHub Actions có thể bị ngưng khi hết hạn mức, nên luôn chạy `pnpm kiem-tra` ở máy trước khi mở PR.
