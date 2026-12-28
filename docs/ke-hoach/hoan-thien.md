# Plan hoàn thiện UniLib thành thư viện số tiêu chuẩn

Viết ngày 28/12/2026 trên `develop` (1f312f6). Gộp kết quả [rà soát chức năng](ra-soat-chuc-nang.md) thành một kế hoạch có thứ tự. Mỗi đợt có đặc tả kỹ thuật riêng; giao diện dùng chung do đặc tả giao diện thống nhất (nhánh khác) quy định. **Chưa có mã tính năng nào**. Ngày 28/12/2026 người dùng đã duyệt plan, thứ tự làn và các lựa chọn mặc định ở mục 8; làn 1 (G0, A, C, D) được mở.

Cách làm kế thừa [quy trình song song](../quy-trinh-song-song.md) và [chia thread](chia-thread.md): thêm tính năng là thêm tệp mới, mỗi nhánh một vùng tệp, PR vào `develop`, hỏi người dùng trước khi mở và gộp, gộp bằng merge commit.

## 1. Các đợt và đặc tả

| Đợt | Nội dung | Đặc tả | PR | Model, effort gợi ý |
|---|---|---|---|---|
| G0 | Nền giao diện: `packages/ui`, token, menu gom nhóm (`feature.ts` thêm `group`), trang lỗi và đang tải chung, chế độ tối, khung đa ngôn ngữ | `giao-dien-thong-nhat.md` (nhánh `claude/project-thread-2zmwlc`) | theo đặc tả đó | Sonnet 5.6, high |
| A | Repository chuẩn: duyệt kho, facets, sitemap, robots, RSS, Highwire, giấy phép, `oai_openaire`, request-a-copy | [repo-chuan](../dac-ta/repo-chuan.md) | 5 | Sonnet 5.6, high (PR 5 đụng `decide.ts`: Opus 5.6, high) |
| B | Bảo quản và thống kê: fixity, lượt dùng COUNTER, TR/IR/DR/PR, SUSHI, sửa metadata hàng loạt, nhập/xuất SAF | [bao-quan-thong-ke](../dac-ta/bao-quan-thong-ke.md) | 5 | Sonnet 5.6, high |
| C | Nền cài đặt: Dockerfile, compose và Caddy mẫu, `unilib-admin`, readiness, metrics, log JSON, bảng biến môi trường, runbook, kiểm tra sâu | [cai-dat-van-hanh](../dac-ta/cai-dat-van-hanh.md) | 5 | Sonnet 5.6, high (PR 3 đụng phân quyền CSDL: Opus 5.6, high) |
| D | API công khai: OpenAPI, problem+json, rate limit, scope máy, SIP2, header bảo mật, audit | [api-cong-khai](../dac-ta/api-cong-khai.md) | 6 | Opus 5.6, high |
| E | Pháp lý Việt Nam: Dữ liệu của tôi, luận văn hạn chế và 30 ngày, báo cáo theo thông tư, gửi Thư viện Quốc gia | [phap-ly-vn](../dac-ta/phap-ly-vn.md) | 5 | Opus 5.6, high |
| F1 | Tạp chí định kỳ, nhà cung cấp, hoá đơn, đề nghị mua của bạn đọc | [serials-bo-sung](../dac-ta/serials-bo-sung.md) | 5 | Sonnet 5.6, high |
| F2 | Liên thư viện, in nhãn và thẻ, authority và gộp, hợp đồng CSDL và EZproxy | [ill-nhan-authority](../dac-ta/ill-nhan-authority.md) | 6 + 1 tuỳ chọn | Sonnet 5.6, high |

Tổng khoảng 37 PR, mỗi PR dưới ~800 dòng mã không tính test. Một nhánh một đợt (`claude/<đợt>-<tên>`), các PR của đợt nối tiếp nhau trên cùng nhánh hoặc nhánh con ngắn, để tránh nhiều nhánh.

## 2. Thứ tự và song song

Giới hạn như trước: tối đa 4 đến 5 thread cùng lúc.

| Làn | Gồm | Điều kiện mở |
|---|---|---|
| Làn 1 (mở ngay, 4 thread) | G0; A; C (PR 1 và 4 trước); D (PR 1 trước) | Người dùng duyệt plan |
| Làn 2 | B; F1; F2; E1 và E5 | Làn 1 đã gộp PR đầu của mình. Phần giao diện của F1, F2, E, B chờ G0 vào `develop`; phần API và lược đồ làm được trước |
| Làn 3 | E2 (sau D); E3 và E4 (sau A); phần còn lại của A, C, D, B | Theo ghi chú phụ thuộc |

Lý do xếp:

- **A và D** chạm bề mặt mà LMS đang đọc (OAI, DSpace); làm sớm để có bài thử hợp đồng bảo vệ các đợt sau.
- **C** hầu như không đụng module nghiệp vụ, chạy song song được với mọi đợt.
- **B** chờ A vì cùng sửa đường đọc tệp (`media-gateway`, `access/read-sessions.ts`) và `catalog.module.ts`. SUSHI dùng rate limit của D.
- **E** nối vào D (định dạng lỗi, hạn mức, xác thực lại) và A (đầu ra OAI cho tài liệu hạn chế).
- **F1 và F2** là module mới nên ít conflict; chỉ F2 PR 3 đụng `catalog` (authority) và `record-editor.tsx`.

Phụ thuộc trong từng đợt: A `1 → (2, 3) → 4 → 5`; B `1; 2 → 3; 4 → 5`; C `1 và 4 độc lập, 2, 3, 5 theo thứ tự`; D `1 → 2 → 4, 1 → 3, 1 → 6, 4 → 5`; E `E1 → E2; E3 → E4; E5 độc lập`; F1 `PR 3 → PR 5`.

## 3. Giữ chỗ tên (bổ sung cho [chia thread, mục 3](chia-thread.md#3-giữ-chỗ-tên-để-không-trùng))

| Đợt | Tệp lược đồ mới (tầng) | Vai trò mới | Cờ mới |
|---|---|---|---|
| A | `21-browse`, `36-repo-chuan` | không (dùng `cataloger`, `repository_manager`) | `request_copy` |
| B | `32-preservation`, `81-analytics-usage` (và thêm 2 cột vào `repository.file` ở `30`) | `preservation` | `preservation`, `sushi` |
| C | không (có migration hàm `tenancy.seed_login_config`) | không | không |
| D | `17-rate-limit`, `41-kiosk` (và sửa `12-machine`, `15-platform`) | `api_admin`, `auditor` | xem đặc tả |
| E | `33-thesis-compliance`, `37-licence-exception`, `90-privacy`, `92-compliance` | `privacy_officer`, `repository_restricted`, `compliance_reporter` | cờ theo trường mặc định tắt |
| F1 | `46-serial`, `49-invoice` (thêm cuối `45-acquisition`) | `serials_clerk` (menu 413 đến 415) | `serials` |
| F2 | `22-authority`, `44-ill`, `51-erm` | `ill_librarian`, `authority_manager` | `ill`, `authority_lookup`, `eresource_proxy` |

Đã kiểm: không hai đợt nào dùng chung số tầng. Số migration (`0003` trở đi) **không giữ trước**: đánh số lúc gộp `develop` vào nhánh lần cuối, nhánh gộp sau lấy số lớn nhất ([migration](../database/migrations/README.md)).

## 4. Điểm dễ conflict và cách xử lý

| Tệp hoặc vùng | Đợt cùng đụng | Cách xử lý |
|---|---|---|
| `apps/media-gateway/src/app.ts` | A (route, header robots), B (đếm lượt tải), D | A gộp trước, B và D thêm một dòng đăng ký ở cuối |
| `modules/catalog/catalog.module.ts` | A, B, F2 | Mỗi đợt một dòng; gộp tuần tự, chạy lại `pnpm kiem-tra` sau mỗi lần |
| `modules/access/decide.ts` | A (thêm `exception`), E (ngoại lệ bản quyền) | Một người duyệt; A làm trước, E dùng lại cùng trường `exception` |
| `modules/integration/oai*.ts`, `dublin-core.ts` | A, D (well-known) | A trước; D chỉ sửa well-known sau |
| `apps/api/src/app.ts`, `auth/`, `jobs/job-runner.ts`, `scripts/kiem-tra.mjs` | C, D | CORE: báo người điều phối; gộp D PR 1 và C PR 2 tuần tự |
| `package.json`, `pnpm-lock.yaml` | B, C, D, F2 | Lấy bản `develop` rồi `pnpm install` khi conflict |
| `docs/database/schema/00-`, `99-`, `verify/99-ranh-gioi.sql` | C (hàm `seed_login_config`) | Cần người duyệt hàm SECURITY DEFINER |
| Menu admin (`feature.ts` có `order`), vai trò trong `manifest.ts` | mọi đợt | Số `order` đã dùng nhiều (400 đến 485), kiểm trùng khi thêm; thêm trường `group` theo G0 |
| Dữ liệu cá nhân mới (`ill.request`, `copy_request`, `person_suggestion`, `card_block`) | A, D, F1, F2 với E | Mỗi đợt phải khai nguồn dữ liệu cho `PersonalDataSource` của E1; thiếu thì bài thử độ phủ hỏng |

## 5. Không làm vỡ LMS

LMS (repo `lms`) đọc: `/server/api` (root), `discover/search/objects`, `core/items/{id}?embed=bundles/bitstreams`, `authz ... canDownload`, OAI `ListRecords` `oai_dc`, `/.well-known/unilib`, webhook CloudEvents ký HMAC, tải bitstream. Quy tắc cho mọi đợt:

1. Không đổi hình dạng JSON hoặc XML của các điểm trên; chỉ thêm. Trong `oai_dc` chỉ thêm `dc:rights` ở cuối; `oai_dc` vẫn đứng đầu `ListMetadataFormats`.
2. Chuỗi `UniLib 1.0` trong root và well-known giữ nguyên, khoá bằng bài thử (đợt D).
3. Bật rate limit ở chế độ chỉ đo (`observe`); chặn `/server/*` chỉ sau khi đã khai dải IP của LMS, vì LMS gọi `canDownload` rồi thử Range mỗi tệp.
4. Gộp tác giả (F2) không đổi `dc.contributor.author`; gộp đề mục có đổi `dc.subject`, nên tăng `updated_at` để OAI thu hoạch lại.
5. Trước khi gộp mỗi PR đụng `integration/`, `catalog` hay `access`, chạy `dspace.test.ts`, `integration.test.ts` và bài LMS giả (`apps/web/test/lms.mjs`). Việc chạy ghép với LMS thật qua HTTPS vẫn chờ môi trường thật.

## 6. Tự kiểm tra (không dựa CI)

- Trong lúc làm: `pnpm kiem-tra --nhanh`; `pnpm db:verify <tầng>` khi đổi lược đồ; `node scripts/kiem-tep-dung-chung.mjs origin/develop` để ghi "Tệp dùng chung đã sửa".
- Trước mỗi PR: gộp `develop` mới một lần, `pnpm kiem-tra` đủ phải đạt, ghi vào mô tả PR phần "Đã chạy" và "Chưa kiểm tra được".
- Sau khi gộp vào `develop`: chạy lại `pnpm kiem-tra` trên `develop`.
- Đợt C đề xuất thêm `pnpm kiem-tra --day-du` (test `ops/`, nâng cấp từ `baseline.sql`, quét phụ thuộc và bí mật), bắt buộc trước PR từ `develop` vào `main`; chờ người dùng chốt.
- Việc không thử được ở máy phát triển ghi rõ trong mỗi PR: thiết bị SIP2 và RFID, WSO2 của trường, ngân hàng, SMTP, Safari, iPhone, mô hình AI.

## 7. Quy ước commit và PR

- Một commit một ý; thông điệp tiếng Việt, theo dạng `<đợt>: <việc>` (ví dụ `repo-chuan: sitemap theo trường`). **Không chữ ký AI** trong commit và mô tả PR.
- Đổi lược đồ: sửa `schema/` và `verify/` cùng một commit với tệp migration kiểu mở rộng; không sửa `baseline.sql`.
- Mỗi PR vào `develop` (đổi đích khỏi `main`), điền mẫu PR; hỏi người dùng trước khi mở và gộp; gộp bằng Create a merge commit; xoá nhánh việc sau khi gộp.
- Cập nhật `docs/12-tien-do.md` và `README.md` do người điều phối làm khi gộp `develop` vào `main`.

## 8. Quyết định đã duyệt

Người dùng đã đồng ý theo khuyến nghị (28/12/2026). Mỗi mục dưới đây là mặc định trong đặc tả.

1. Thứ tự làn như mục 2 (đề xuất). Phạm vi cả 6 đợt đã được người dùng yêu cầu.
2. Nền chạy: máy ảo cộng compose trước (mặc định), Kubernetes khi trường có đội vận hành (C).
3. Màn hình Quản trị hệ thống là ứng dụng riêng `apps/platform` vì API chạy bằng `unilib_app` không liệt kê được trường (C).
4. Giải vòng chờ OIDC bằng hàm hẹp `tenancy.seed_login_config` thay vì chạy bằng superuser một lần (C).
5. `--day-du` bắt buộc trước PR vào `main` (C).
6. Tách `api_admin` và `auditor` khỏi quản trị trường; giữ IP trong audit 24 tháng (cần pháp chế); Valkey hỏng thì cho qua (D).
7. Máy ngoài được đặt trước thay bạn đọc (`holds:write`) trong đợt này hay để sau (D).
8. Gói nhập/xuất là "UniLib SAF" bọc BagIt, không hứa nhập thẳng vào DSpace thật; PDF/A hoãn (B).
9. Bộ đếm công bố 30 ngày mặc định chỉ áp cho luận án tiến sĩ khoá từ 01/01/2027; gói gửi Thư viện Quốc gia chỉ là đề xuất vì chưa có yêu cầu kỹ thuật chính thức (E).
10. Có làm `core/collections` phẳng cho client DSpace khác; không làm `core/communities` (A).
11. Hạn chế ILL: chỉ trong trường và với bên ngoài qua biểu mẫu; ILL liên trường chờ đặc tả `lien-truong.md` (F2).

## 9. Việc cho người điều phối khi gộp

- Ghi mục 3 vào [chia thread, mục 3](chia-thread.md#3-giữ-chỗ-tên-để-không-trùng) khi người dùng duyệt (nhánh tính năng không sửa tệp này).
- `docs/05-bao-mat.md` và `docs/dac-ta/analytics.md` còn dẫn TT 01/2024; theo đặc tả E, văn bản này đã bị TT 83/2026 thay (chưa xác minh toàn văn).
- `docs/03-du-lieu.md` mục 3.4 nói lượt mượn số được ẩn danh nhưng mã chưa làm (`digital_loan.person_id` NOT NULL, chưa có việc nền); `docs/13-nop-duyet-luan-van.md` ghi chú email trạng thái luận văn đã cũ (mã đã nối).
- README: thêm mục Cài đặt, biến môi trường mới, dòng tạo `content-cache-1.key` và KEK; sửa dòng "lệnh tạo trường đầu tiên" (thực tế là seed SQL không chạy lại được).

## 10. Rủi ro chung

- Nhiều chuẩn ngoài chưa đọc được toàn văn (trang DSpace, COAR, ISO 18626, SIP2 khuôn 15 và 65); mỗi đặc tả ghi "chưa xác minh", làm đến đâu kiểm đến đó.
- Văn bản pháp luật mới đến cuối 2026: cần pháp chế của trường duyệt trước khi bật cờ ở đợt E.
- Khối lượng lớn: nếu phải cắt, thứ tự giá trị cao nhất là A (SEO, OAI), C (cài đặt được), D (rate limit, OpenAPI), E1 (Dữ liệu của tôi), rồi B, F1, F2.
- Đo đạc hiệu năng chưa có trên hạ tầng thật; tìm kiếm chưa đạt nhịp mục tiêu (xem `docs/dac-ta/van-hanh.md`).

## Đã làm và chưa làm

**Đã làm:** rà soát; 7 đặc tả kỹ thuật; plan này.
**Chưa làm:** toàn bộ mã; đặc tả giao diện thống nhất đang ở nhánh khác; `lien-truong.md` (giai đoạn 4).
