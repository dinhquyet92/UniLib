# Chia thread cho giai đoạn 2, 3, 4

Viết ngày 24/12/2026. Đọc cùng [kế hoạch](giai-doan-2-4.md) (thứ tự, việc chờ bên ngoài) và [làm song song](lam-song-song.md) (quy tắc, đặc tả phần nền). Mỗi thread bắt đầu bằng việc viết đặc tả của mình ở `docs/dac-ta/<tên>.md` (không đánh số), chốt hợp đồng với thread khác, rồi mới làm.

## 1. Quy ước chung cho mọi thread

- **Sở hữu** = thư mục/tệp thread tạo và sửa tự do. **Được chạm** = tệp của thread khác, chỉ sửa đúng cách đã ghi. Mọi thứ khác là **cấm**; cần thì nhắn người điều phối.
- Tệp đóng băng ([làm song song, mục 3](lam-song-song.md#3-quy-tắc-làm-việc-áp-dụng-ngay-không-cần-mã)) không thread tính năng nào sửa; thêm menu, việc nền, vai trò, mục tài khoản bằng cơ chế đăng ký của N1.
- Lược đồ: tệp `docs/database/schema/NN-<module>.sql` và `verify/NN-<module>.sql` của module mình (sau N2). Tên schema CSDL, tên bảng, vai trò, khoá cờ, tiền tố sự kiện dưới đây là **đã giữ chỗ**; đổi phải báo.
- Mọi bảng nghiệp vụ có `tenant_id`, RLS, FK và unique gồm `tenant_id` ([tài liệu 9](../09-nhieu-truong.md)); `verify` thêm kiểm tra cho bảng, ràng buộc mới.
- Thread **cung cấp** một hợp đồng gộp phần `public/` của nó **trước**; thread **dùng** bắt đầu viết mã gọi sau đó (trước đó chỉ được viết đặc tả và bài thử với bản giả).
- Mỗi PR một lát cắt chạy được, PR vào `develop`, mô tả ghi "Tệp dùng chung đã sửa", "Đã chạy", "Chưa kiểm tra được". Hỏi người dùng trước khi mở và gộp PR ([AGENTS.md](../../AGENTS.md#git)).
- Model và effort ghi ở từng thread là **gợi ý**: Opus 5.6 cho phần bảo mật, phân quyền, lõi; Sonnet 5.6 cho nghiệp vụ thông thường.

## 2. Bảng tóm tắt

| Mã | Thread | Đợt | Phụ thuộc | Model, effort |
|---|---|---|---|---|
| T0 | Nền song song (N1, N2, N3) | 0 (ngay) | PR #16, #17 đã gộp | Opus 5.6, high |
| T1 | Sự kiện và thông báo (N4, rồi `notification`) | 1 | N1, N2 | Opus 5.6, high |
| T2 | Mượn trả nâng cao | 1 | N1, N2 | Sonnet 5.6, high |
| T3 | Tồn đọng giai đoạn 1 | 1 | N1, N2 | Sonnet 5.6, medium |
| T4 | Vận hành và chất lượng | 1 | N1, N2 | Sonnet 5.6, high |
| T5 | Đặt phòng, ghi chú, tủ sách | 1 (nếu còn chỗ) | N1, N2 | Sonnet 5.6, medium |
| T6 | Không nợ và đồng bộ Quản lý đào tạo | 2 | N4 (relay), T2 (phần `public/`) | Opus 5.6, high |
| T7 | Thanh toán phí | 2 | T2 (`public/ledger.ts`) | Sonnet 5.6, high |
| T8 | Mua bổ sung và cơ sở dữ liệu mua | 2 | N1, N2 | Sonnet 5.6, medium |
| T9 | Tự phục vụ: SIP2, RFID, kiểm kê | 3 | T2, T6 (máy chủ xác thực máy) | Sonnet 5.6, high |
| T10 | Phân tích và báo cáo kiểm định | 3 | N4 (nhật ký tìm kiếm, sự kiện) | Sonnet 5.6, high |
| T11 | Trợ lý AI: nền | 3 | N4 (cờ), `course`, `fulltext` | Opus 5.6, high |
| T12 | Trợ lý AI: ứng dụng | 4 | T11 đạt bộ đánh giá | Sonnet 5.6, high |
| T13 | Chế độ mất mạng ở quầy | 4 | T2 | Opus 5.6, high |
| T14 | Giai đoạn 4: liên trường, di động (chỉ đặc tả) | khi có trường dùng thật | Cổng cuối giai đoạn 1 | Opus 5.6, high |

Đợt 1 mở khi T0 xong N1 và N2. Đợt 2 mở khi N4 vào `develop` hoặc khi hợp đồng `public/` của thread cung cấp đã vào. Tối đa 4 đến 5 thread cùng lúc; nếu phải chọn, ưu tiên T1, T2, T3, T4 (đóng giai đoạn 1 và đi tiếp 2B).

## 3. Giữ chỗ tên (để không trùng)

| Thread | Schema CSDL, tầng | Vai trò (`role_grant.role`) | Tiền tố tuyến API | Khoá cờ | Sự kiện (`vn.edu.unilib.…v1`) | Tiền tố UUID kiểm thử |
|---|---|---|---|---|---|---|
| T1 | `events` (nếu cần) + `notification`, 55 | `notification_admin` | `/v1/notifications`, `/v1/webhooks` | `notification` | Chỉ nhận; webhook ra theo mọi loại | `55` |
| T2 | `circulation` (đã có), 40 | dùng `circulation_*` có sẵn | `/v1/circulation` | `interbranch_loans` | `loan.due_soon`, `loan.overdue`, `loan.renewed`, `hold.expired`, `override.approved` | `40` |
| T3 | `repository`, `settings` (có sẵn) | dùng có sẵn | có sẵn | | | `30` |
| T4 | không có | không | không | | | không |
| T5 | `space` (có), `engagement` (có), 60 và 65 | `space_manager` | `/v1/rooms`, `/v1/notes` | `rooms` | `booking.created`, `booking.cancelled` | `60`, `65` |
| T6 | `sis`, 52 | `sis_admin` | `/v1/sis`, `/v1/patrons/{code}/clearance` | | `clearance.changed` | `52` |
| T7 | `payment`, 48 | `cashier` | `/v1/payments` | `online_payment` | `payment.received`, `payment.reconciled` (và dùng `fee.settled` có sẵn) | `48` |
| T8 | `acquisition`, `eresource`, 45 và 47 | `acquisitions`, `eresource_manager` | `/v1/acquisitions`, `/v1/eresources` | `acquisitions` | `order.received`, `eresource.expiring` | `45`, `47` |
| T9 | `inventory`, 42 (+ ứng dụng `apps/sip-bridge`) | `inventory_clerk` | `/v1/inventory` | `self_service` | `inventory.discrepancy` | `42` |
| T10 | `analytics`, 80 | `analyst` | `/v1/analytics` | `analytics` | Chỉ nhận | `80` |
| T11 | `assistant`, 85 | `assistant_admin` | `/v1/assistant` | `assistant` | `assistant.answered` (không chứa nội dung câu hỏi) | `85` |
| T12 | `assistant` (cùng T11) | | `/v1/assistant` | `assistant` | | `85` |
| T13 | không (phía client) | | | `offline_desk` | | |
| T14 | `consortium`, 95 (chưa làm) | | | | | |

Tên tài liệu (không số): `docs/dac-ta/<module>.md` với module = `events`, `notification`, `circulation-nang-cao`, `ton-dong-gd1`, `van-hanh`, `phong-ghi-chu`, `sis`, `payment`, `acquisition`, `eresource`, `inventory`, `analytics`, `assistant`, `offline-desk`, `lien-truong`.

## 4. Hợp đồng giữa các thread

Hợp đồng là các tệp `public/` nên thread cung cấp gộp trước. Mọi sự kiện mới có kiểu trong `packages/contracts/src/events/<module>.ts` do **thread phát** viết.

| Cung cấp | Dùng bởi | Nội dung | Tệp |
|---|---|---|---|
| T2 | T6, T7, T9, T13 | `LoanPort`: kiểm tra và cho mượn, trả theo mã vạch bản in với một chủ thể (người hoặc máy); `ClearancePort.balance(personCode)`: nợ và sách chưa trả; mọi hàm nhận khoá idempotency | `modules/circulation/public/loans.ts`, `public/clearance.ts` |
| T2 | T7 | `LedgerPort.post(personId, kind, amount, externalRef)` (ghi vào `circulation.ledger`, trùng `externalRef` thì trả bút toán cũ) | `modules/circulation/public/ledger.ts` |
| T1 | mọi thread | `@EventConsumer`, `Features.isOn(key)`, `Notifier.send({ personId, templateKey, data })` (xếp hàng, chưa gửi ngay) | `modules/events/public/*.ts`, `modules/notification/public/notify.ts` |
| T6 | T9 | Chủ thể máy: token máy–máy `clearance:read`, `sip:session` (xác thực SIP2 qua khoá của trạm, không dùng tài khoản người) | `auth/machine-token.ts`, `auth/public/machine.ts` |
| T8 | T10 | Sự kiện `order.received`, bảng chi phí theo khoa (đọc qua `Acquisitions.spendByUnit()`) | `modules/acquisition/public/spend.ts` |
| T11 | T12 | `Retriever.search(question, principal)` đã **lọc quyền trước truy xuất**; `AssistantProvider` (cổng nhà cung cấp); `Budget.check(personId)` | `modules/assistant/public/*.ts` |
| T10 | T12 | `Analytics.record(event)` để ghi lượt dùng trợ lý ẩn danh | `modules/analytics/public/record.ts` |

Sự kiện đã có trong mã: `loan.created`, `loan.returned`, `hold.ready`, `fee.assessed`, `fee.settled`, `submission.approved`. **Chưa có** dù [mục 4.6](../04-tich-hop.md) đã liệt kê: `loan.overdue`, `loan.due_soon`, `clearance.changed`, `instance.published/updated/withdrawn`, `readinglist.updated`. Mỗi sự kiện do module sở hữu dữ liệu phát: `instance.*` thuộc `catalog` (T3 thêm, vì cùng đụng tới công bố), `readinglist.updated` thuộc `course` (T6 thêm khi thay cổng đồng bộ).

## 5. Từng thread

### T0. Nền song song
- **Mục tiêu:** N1, N2, N3 trong [làm song song, mục 4](lam-song-song.md#4-đặc-tả-kỹ-thuật-phần-nền), chung một PR. Chỗ khác với đặc tả đầu ở [mục 4.5](lam-song-song.md#45-đã-làm-n1-đến-n3-khác-bản-đặc-tả-đầu-ở-đâu).
- **Sở hữu:** `scripts/gen-registry.mjs`, `scripts/db.mjs`, `scripts/kiem-tra*`, `docs/quy-trinh-song-song.md`, `docs/database/schema/`, `docs/database/verify/`, `.github/pull_request_template.md`.
- **Được chạm** (đây là lúc duy nhất): mọi tệp đóng băng, `.github/workflows/ci.yml`, `AGENTS.md`, `README.md`, `apps/api/test/global-setup.ts`, `scripts/thu-chay.sh`, `worker.ts`, `app.ts`, `shell.tsx`.
- **Trong lúc làm:** không thread nào khác gộp vào `develop` tệp đóng băng. Báo ngay khi N1 và N2 đã vào `develop` để đợt 1 mở.
- **Nghiệm thu:** như mục 4.1, 4.2 ở [làm song song](lam-song-song.md#41-n1-đăng-ký-tự-động-không-sửa-tệp-dùng-chung), gồm so sánh `pg_dump` và `verify` vẫn 149 OK.
- **Cắt nhỏ:** N1 và N2 độc lập về tệp (N1 mã, N2 SQL và script); nếu chạy hai phiên song song thì N2 làm sau cùng lúc N1 gộp, vì cả hai sửa `ci.yml` và `AGENTS.md`.

### T1. Sự kiện và thông báo
- **Mục tiêu:** N4 ([làm song song, mục 4.4](lam-song-song.md#44-n4-nền-sự-kiện-cờ-tính-năng-theo-trường-thread-sự-kiện)): relay, consumer, inbox, webhook, cờ tính năng, nhật ký tìm kiếm ẩn danh. Sau đó module `notification`: email qua SMTP của trường (`tenancy.integration` kind `smtp` đã có), mẫu thư theo trường và ngôn ngữ, tuỳ chọn kênh và giờ yên lặng của bạn đọc; ba consumer đầu: sắp đến hạn và quá hạn, sách chờ lấy, luận văn đổi trạng thái.
- **Sở hữu:** `modules/events/**`, `modules/notification/**`, `packages/contracts/**` (trừ `events/<module>.ts` của thread phát), `apps/admin/src/features/thong-bao/**`, `apps/web/src/features/thong-bao/**`.
- **Được chạm:** `modules/discovery/search-log.ts` (tệp mới) cùng **một** lời gọi trong `search.service.ts`; `modules/repository/` chỉ để phát thêm sự kiện trạng thái luận văn nếu T3 chưa làm.
- **Bảng:** `events.*` không cần (dùng `platform.outbox/inbox`); thêm `platform.feature` (tệp `15-platform.sql`), `discovery.search_log` (tệp `75-discovery.sql`), `notification.template`, `notification.preference`, `notification.message (status queued|sent|failed, attempts, next_attempt_at)`.
- **Hai PR trở lên:** (1) relay + consumer + inbox + cờ; (2) nhật ký tìm kiếm; (3) webhook; (4) `notification` email.
- **Nghiệm thu:** bài thử "đúng một lần" dù hai relay chạy và dù consumer lỗi giữa chừng; sự kiện trường A không vào ngữ cảnh trường B; mẫu thư không chứa nhan đề sách bạn đọc mượn (Payload không chứa tên sách, [mục 4.6](../04-tich-hop.md)); không gửi thư thật trong bài thử (dùng cổng SMTP giả). Chưa thể kiểm bằng SMTP thật của trường; ghi rõ trong PR.

### T2. Mượn trả nâng cao
- **Mục tiêu:** lịch nghỉ lễ khi tính hạn trả; mượn liên cơ sở; ghi đè chặn tại quầy có người duyệt; lựa chọn "giữ lịch sử mượn của tôi"; nút đặt trước hộ trên màn hình quầy; phát `loan.due_soon`, `loan.overdue`; cung cấp các hợp đồng `public/loans.ts`, `clearance.ts`, `ledger.ts` **ngay ở PR đầu** (chỉ là cổng và kiểu, bọc phần đã có).
- **Sở hữu:** `modules/circulation/**`, `apps/admin/src/app/quay/**` và `apps/admin/src/features/quay/**`, `apps/web/src/features/muon-tra/**`, `docs/dac-ta/circulation-nang-cao.md`.
- **Được chạm:** `packages/contracts/src/events/circulation.ts` (tệp của mình).
- **Bảng:** `circulation.calendar (library_id, day, closed, note)`, `circulation.override (loan attempt, requested_by, approved_by, reason)`, cột `iam.person.keep_history` (tệp `10-iam.sql`, một cột).
- **Nghiệm thu:** bài thử tranh chấp (hai quầy cùng một cuốn) vẫn đạt; hạn trả qua ngày nghỉ lễ và múi giờ; ghi đè cần người khác duyệt (`approved_by <> requested_by`); bài thử trình duyệt `muon-tra.mjs` chạy lại được. Luật mặc định vẫn là giả định, chờ quy chế thật.

### T3. Tồn đọng giai đoạn 1
- **Mục tiêu:** xem trước toàn văn khi GVHD và thủ thư duyệt luận văn; lệnh xử lý lại tài liệu vào kho trước khi có OCR; tải logo, biểu tượng, ảnh trang chủ (chuyển SVG sang PNG sau khi quét); màn hình thêm loại nhận nộp (`repository.submission_target`); phát `instance.published/updated/withdrawn`; kiểm EPUB có cần ở giai đoạn này không (ghi quyết định, chưa làm).
- **Sở hữu:** `modules/repository/**`, `modules/fulltext/**`, `modules/settings/**`, `apps/admin/src/features/luan-van/**`, `.../nhan-dien/**`, `docs/dac-ta/ton-dong-gd1.md`.
- **Được chạm:** `modules/catalog/` chỉ một tệp mới `catalog/events.ts` để phát `instance.*`; không sửa luồng công bố hiện có ngoài lời gọi đó.
- **Nghiệm thu:** `submission.test.ts`, `upload.test.ts`, `fulltext.test.ts` đạt (cần dựng `file-processor` và SeaweedFS như [AGENTS.md](../../AGENTS.md)); bài thử trình duyệt `apps/admin/test/tinh-nang/luan-van.mjs`.

### T4. Vận hành và chất lượng
- **Mục tiêu:** đo và bảo đảm các điều kiện qua cổng: OpenTelemetry (một `traceId` từ trình duyệt đến CSDL, log không chứa truy vấn gắn danh tính); k6 mô phỏng tuần đầu học kỳ (gấp 3 lần đỉnh dự kiến) cho tìm kiếm, mượn trả, mở trang đầu tài liệu; axe trong bài thử trình duyệt; kịch bản sao lưu và khôi phục thử (đo RTO một trường, [mục 6.3](../06-van-hanh-lo-trinh.md#63-sao-lưu-và-khôi-phục)); danh sách kiểm thử xâm nhập bài gọi chéo trường; **đóng băng lược đồ gốc và dựng khung migration** (mở rộng rồi thu gọn) để dùng ngay trước lần cài đầu; PgBouncer kiểm tra `set_config(..., true)`.
- **Sở hữu:** `ops/**` (mới), `tests/load/**`, `tests/a11y/**`, `docs/dac-ta/van-hanh.md`, `docs/database/migrations/**` (mới).
- **Được chạm:** `apps/api/src/main.ts` và `apps/web`, `apps/admin` chỉ để gắn công cụ đo (một tệp khởi tạo mỗi ứng dụng, không đụng nghiệp vụ).
- **Nghiệm thu:** báo cáo số đo thật ghi vào tài liệu, ghi rõ máy đo; mục tiêu ở [mục 6.2](../06-van-hanh-lo-trinh.md#62-mục-tiêu-dịch-vụ) là kết quả đo chứ không phải phần mềm. Chưa đo được trên hạ tầng của trường.

### T5. Đặt phòng, ghi chú, tủ sách
- **Mục tiêu:** đặt phòng và chỗ ngồi (ràng buộc loại trừ chống đặt chồng đã có trong `space.booking`); ghi chú và tủ sách của bạn đọc (chỉ chủ nhân đọc được, có chia sẻ, đã có RLS ở `engagement.annotation`).
- **Sở hữu:** `modules/space/**`, `modules/engagement/**`, `apps/web/src/features/dat-phong/**`, `.../ghi-chu/**`, `apps/admin/src/features/phong/**`, `docs/dac-ta/phong-ghi-chu.md`.
- **Phát sự kiện:** `booking.created`, `booking.cancelled` (T1 dùng để nhắc).
- **Nghiệm thu:** chống đặt chồng khi hai người cùng giành; ghi chú riêng tư không lộ cho người khác, kể cả thủ thư quản trị.

### T6. Không nợ và đồng bộ Quản lý đào tạo
- **Mục tiêu:** API `GET /v1/patrons/{code}/clearance` cho hệ thống đào tạo (xác thực máy–máy, `clearance:read`); phát `clearance.changed`; cổng đồng bộ (port) `SisFeed` có hai bản: CSV/SFTP và API; chuyển bộ đọc CSV của học liệu (PR #16, `course/feed.ts`, `sync.ts`) đứng sau cổng này **mà không đổi hành vi**; đồng bộ người học, lớp, danh sách lớp; phát `readinglist.updated`.
- **Sở hữu:** `modules/sis/**`, `apps/admin/src/features/sis/**`, `docs/dac-ta/sis.md`; **duy nhất thread này được sửa `auth/`** (token máy `auth/machine-token.ts` + một chỗ đăng ký trong `auth.module.ts`) trong giai đoạn này.
- **Được chạm:** `modules/course/` chỉ để bọc nguồn dữ liệu qua `SisFeed`; `modules/circulation/` chỉ **gọi** `ClearancePort` của T2, không sửa.
- **Chờ ngoài:** API và quy ước của Quản lý đào tạo ([kế hoạch, mục 5](giai-doan-2-4.md#5-việc-chờ-bên-ngoài-tách-khỏi-việc-làm-được-ngay)); bản CSV chạy không cần chờ.
- **Nghiệm thu:** token máy không dùng được như token người và ngược lại; chỉ trả lời "còn nợ/không nợ" cùng số liệu cần thiết, không trả lịch sử mượn; học liệu giữ nguyên 9 kiểm tra và bài thử của PR #16.

### T7. Thanh toán phí
- **Mục tiêu:** VietQR (mã tĩnh theo tài khoản của trường, nội dung chuyển khoản chứa mã tham chiếu), nhập tệp sao kê để đối soát, ghi `circulation.ledger` qua `LedgerPort`, phát `payment.received`; cổng `PaymentGateway` để sau này nối cổng của trường; thủ thư thu tiền mặt vẫn như hiện nay.
- **Sở hữu:** `modules/payment/**`, `apps/admin/src/features/thu-phi/**`, `apps/web/src/features/thanh-toan/**`, `docs/dac-ta/payment.md`.
- **Được chạm:** không sửa `circulation`; chỉ gọi `LedgerPort`.
- **Nghiệm thu:** gửi lại cùng tệp sao kê hay cùng mã giao dịch không ghi hai lần; số dư = tổng sổ cái; mọi thao tác có nhật ký; số tiền là số nguyên đồng (không dùng số thực).

### T8. Mua bổ sung và cơ sở dữ liệu mua
- **Mục tiêu:** đề nghị, duyệt, đơn hàng, nhận, biên mục (tạo biểu ghi nháp qua `Catalog` public), theo dõi ngân sách theo khoa (`iam.org_unit` có sẵn); hợp đồng cơ sở dữ liệu mua, ngày hết hạn, nhập báo cáo COUNTER 5.1 (tệp JSON/TSV), tính chi phí mỗi lượt dùng; đầu vào gợi ý mua từ `discovery.search_log` (T1) khi có.
- **Sở hữu:** `modules/acquisition/**`, `modules/eresource/**`, `apps/admin/src/features/bo-sung/**`, `.../csdl-mua/**`, `docs/dac-ta/acquisition.md`, `docs/dac-ta/eresource.md`.
- **Được chạm:** `modules/catalog/public/draft.ts` (tệp mới, hàm tạo bản nháp), nhờ T3 hoặc người điều phối duyệt vì `catalog` đang có thread khác.
- **Nghiệm thu:** vượt ngân sách bị chặn khi duyệt; nhập lại cùng tệp COUNTER không nhân đôi số liệu; biên mục từ đơn nhận không bỏ qua bước thủ thư duyệt.

### T9. Tự phục vụ: SIP2, RFID, kiểm kê
- **Mục tiêu:** `apps/sip-bridge` (SIP2 chạy trong mạng nội bộ của thiết bị, [mục 1.4](../01-kien-truc.md#14-sơ-đồ-hệ-thống)) gọi `LoanPort` của T2 bằng chủ thể máy của T6; bộ lệnh SIP2 tối thiểu (đăng nhập, mượn, trả, gia hạn, thông tin bạn đọc, thông tin sách); `modules/inventory` cho kiểm kê (quét bằng điện thoại hoặc đầu đọc, báo sách sai kệ và thất lạc).
- **Sở hữu:** `apps/sip-bridge/**`, `modules/inventory/**`, `apps/admin/src/features/kiem-ke/**`, `docs/dac-ta/inventory.md`.
- **Chờ ngoài:** thiết bị thật; viết và nghiệm thu bằng trình giả lập SIP2.
- **Nghiệm thu:** mượn qua SIP2 và qua quầy cho cùng kết quả; không lộ SIP2 ra ngoài mạng thiết bị; mất kết nối giữa chừng không tạo lượt mượn trùng (khoá idempotency).

### T10. Phân tích và báo cáo kiểm định
- **Mục tiêu:** bảng điều khiển (lượt dùng, vòng quay sách, tài liệu không ai đọc, tìm không ra kết quả); báo cáo kiểm định từ dữ liệu học liệu (độ phủ giáo trình, số bản trên đầu người học) với **ngưỡng là tham số cấu hình**; COUNTER cho tài liệu do trường phát hành. Số liệu theo nhóm dưới 5 người thì ẩn.
- **Sở hữu:** `modules/analytics/**`, `apps/admin/src/features/thong-ke/**`, `docs/dac-ta/analytics.md`.
- **Nguồn dữ liệu:** consumer sự kiện (T1) và `discovery.search_log`; không `JOIN` xuyên schema ([mục 1.5](../01-kien-truc.md#15-các-module-trong-lõi)); khuyến nghị bảng tổng hợp riêng trong schema `analytics` thay vì đọc bảng nghiệp vụ.
- **Nghiệm thu:** không suy ra được cá nhân từ số liệu (nhóm nhỏ bị ẩn); số khớp với truy vấn trực tiếp trên dữ liệu thử.

### T11. Trợ lý AI: nền
- **Mục tiêu:** `AssistantProvider` (cổng nhà cung cấp, bản giả cho bài thử), hạn mức chi phí theo người và theo ngày, **chỉ mục vector theo trường chỉ chứa tài liệu `allow_ai = true`** và đoạn thuộc học phần đang mở (`course_chunks`), `Retriever` **lọc quyền trước truy xuất**, kiểm tra máy rằng mọi trích dẫn là trang có thật trong ngữ cảnh, bộ đánh giá (tỷ lệ trích dẫn đúng, tỷ lệ từ chối đúng) bắt đầu bằng bộ tổng hợp, bật qua cờ `assistant` (mặc định tắt).
- **Sở hữu:** `modules/assistant/**`, `packages/ai-eval/**`, `docs/dac-ta/assistant.md`.
- **Được chạm:** không sửa `access/decide.ts` (nguồn duy nhất quyết quyền đọc); gọi nó. Không sửa `auth/`.
- **Nghiệm thu:** bài thử bắt buộc: đoạn người dùng không đọc được **không bao giờ** vào ngữ cảnh gửi cho mô hình; tài liệu `allow_ai = false` không có trong chỉ mục; hết hạn mức thì từ chối rõ; câu trả lời không có nguồn thì nói không biết.

### T12. Trợ lý AI: ứng dụng
- **Mục tiêu:** tìm bằng câu hỏi tự nhiên và giải thích vì sao phù hợp; hỏi đáp trên học liệu của môn, dẫn nguồn đến từng trang; tìm tài liệu tiếng Anh bằng câu hỏi tiếng Việt; gợi ý đề mục, tóm tắt, từ khoá cho biên mục viên (người duyệt mới ghi); giảng viên tắt được cho từng học phần; nhãn nội dung do AI tạo.
- **Sở hữu:** `apps/web/src/features/tro-ly/**`, `apps/admin/src/features/tro-ly-bien-muc/**`, `modules/assistant/` phần `http/` (sau khi T11 đã gộp).
- **Bắt đầu khi:** T11 đạt ngưỡng trên bộ đánh giá.

### T13. Chế độ mất mạng ở quầy
- **Mục tiêu:** ứng dụng thủ thư ghi mượn trả vào hàng đợi cục bộ (service worker + IndexedDB), đồng bộ khi có mạng, liệt kê xung đột để xử lý; mọi thao tác mang khoá idempotency do máy khách tạo.
- **Sở hữu:** `apps/admin/src/lib/offline/**`, `apps/admin/public/sw.js`, `docs/dac-ta/offline-desk.md`.
- **Được chạm:** `apps/admin/src/features/quay/**` (của T2) chỉ để gắn lớp ngoại tuyến; bắt đầu **sau khi** PR cuối của T2 đã gộp.
- **Nghiệm thu:** cắt mạng giữa chừng, ghi 50 lượt, nối lại: không lượt nào mất hoặc nhân đôi; xung đột (cuốn đã được người khác mượn trên mạng) hiện rõ cho thủ thư.

### T14. Giai đoạn 4 (chỉ đặc tả)
- **Mục tiêu:** quyết định kiến trúc cho liên trường (qua giao diện công khai, không nới RLS; thoả thuận dữ liệu giữa hai trường) và cho ứng dụng di động, đọc ngoại tuyến bằng LCP (cột `lcp_licence_id` đã có). Chưa viết mã.
- **Sở hữu:** `docs/dac-ta/lien-truong.md`.
- **Mở thread triển khai khi** có trường thứ hai hoặc nhu cầu thật.

## 6. Bản đồ vùng sở hữu (kiểm nhanh va chạm)

| Vùng | Chủ | Ai khác được chạm |
|---|---|---|
| `modules/circulation`, `apps/admin/.../quay` | T2 | T13 (sau T2) |
| `modules/repository`, `fulltext`, `settings` | T3 | T1 (chỉ sự kiện luận văn, nếu T3 chưa làm) |
| `modules/catalog` | không có chủ cố định | T3 (`events.ts`), T8 (`public/draft.ts`): mỗi bên một tệp mới |
| `auth/` | T6 | không ai khác |
| `modules/access/decide.ts` | không ai sửa trong giai đoạn này | T11 chỉ gọi |
| `modules/discovery` | không có chủ cố định | T1 (`search-log.ts`, một lời gọi) |
| `packages/contracts/src/events/<m>.ts` | thread phát sự kiện đó | |
| Tệp đóng băng | T0 | không ai |
