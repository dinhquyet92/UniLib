# 14. Mượn trả bản in, đặt trước, phí và xác nhận không nợ

Phần này của giai đoạn 2 ([lộ trình](06-van-hanh-lo-trinh.md#65-lộ-trình)). Viết ngày 24/12/2026. Mục 14.9 ghi rõ phần nào đã làm, phần nào chưa.

**Giả định.** Nhà trường chưa gửi quy chế mượn. Mọi con số dưới đây (số cuốn, số ngày, mức phạt, số ngày giữ sách) là **mặc định đề xuất**, lưu thành dữ liệu trong `circulation.rule` và sửa được trên màn hình "Luật mượn" của từng trường, không viết cứng trong mã. Khi trường gửi quy chế bằng văn bản thì chỉ cần nhập lại bảng luật.

## 14.1. Vai trò và quyền

| Vai trò (`iam.role_grant.role`) | Phạm vi | Được làm |
|---|---|---|
| `circulation_desk` | Một cơ sở, hoặc cả trường nếu `library_id` rỗng | Tìm bạn đọc, cho mượn bản in của cơ sở mình, nhận trả **mọi** bản in của trường (sách hay bị trả nhầm cơ sở), gia hạn, đặt trước hộ, báo mất, thu phí, in xác nhận không nợ |
| `circulation_manager` | Cả trường | Mọi việc trên ở mọi cơ sở, thêm: sửa luật mượn, miễn giảm phí |
| Bạn đọc (`member` trên cổng) | Chính mình | Xem sách đang mượn, hạn trả, phí; tự gia hạn; đặt trước và huỷ |
| Hệ thống Quản lý đào tạo | Máy gọi máy | Hỏi trạng thái không nợ theo mã sinh viên (chưa làm, mục 14.9) |

Như phần còn lại của UniLib, vai trò quản trị không kèm quyền mượn trả ([mục 9.5](09-nhieu-truong.md#95-ai-quản-lý)). Thủ thư quầy chỉ thấy sách **đang** mượn của bạn đọc, không thấy lịch sử đã trả. Mọi thao tác ghi đều vào `platform.audit_log`.

## 14.2. Luật mượn

Mỗi dòng của `circulation.rule` áp cho một tổ hợp **cơ sở × nhóm bạn đọc × loại bản in**; cột để trống nghĩa là "mọi". Khi cần luật cho một lượt mượn, chọn dòng khớp có `priority` lớn nhất; hai dòng cùng `priority` thì dòng cụ thể hơn thắng. Không có dòng nào khớp thì **không cho mượn** và báo "Chưa có luật mượn cho trường hợp này".

Nhóm bạn đọc lấy từ `iam.affiliation` còn hiệu lực hôm nay. Một người có nhiều nhóm (vừa học cao học vừa là trợ giảng) thì lấy luật **rộng nhất**: số cuốn và số ngày lớn nhất trong các luật khớp.

| Cột | Ý nghĩa | Mặc định đề xuất |
|---|---|---|
| `max_loans` | Số cuốn được mượn cùng lúc (đếm mọi cơ sở) | Sinh viên 5, học viên sau đại học 10, giảng viên 15. Sách `reference` là 0: chỉ đọc tại chỗ |
| `loan_days` | Số ngày mượn | 14; học viên 30; giảng viên 60; sách `short` 3 |
| `max_renewals` | Số lần gia hạn | 2 |
| `fine_per_day` | Phạt mỗi ngày quá hạn, đồng | 2.000 |
| `fine_cap` | Trần phạt cho một lượt mượn | 100.000 |
| `max_holds` | Số đặt trước đang chờ cùng lúc | 5 |
| `hold_pickup_days` | Số ngày giữ sách chờ lấy | 3 |
| `max_debt` | Nợ vượt mức này thì không mượn, không gia hạn được | 0 (còn nợ là chặn) |
| `lost_fee` | Phí mất sách gợi ý; thủ thư sửa được từng lần | 0 (thủ thư nhập theo giá bìa) |

**Hạn trả** là 23:59:59 theo múi giờ của cơ sở (`iam.library.timezone`), sau đúng `loan_days` ngày. Chưa tránh ngày nghỉ lễ (mục 14.9).

**Luật được chụp lại** vào `loan.rule_snapshot` lúc mượn. Sửa luật không đổi hạn trả, số lần gia hạn hay mức phạt của lượt đang mở.

**Công cụ "thử"**: chọn một bạn đọc và một mã vạch, màn hình cho biết có mượn được không, hạn trả nếu mượn hôm nay, và luật nào được chọn.

## 14.3. Quy trình

### Mượn

1. Thủ thư quét thẻ (mã sinh viên/cán bộ, tức `iam.person.external_id`) hoặc gõ tên, email. Màn hình hiện bạn đọc, nhóm, số đang mượn, nợ và **lý do bị chặn** nếu có.
2. Quét mã vạch liên tục; mỗi cuốn một dòng kết quả, không cần chuột. Mục tiêu: dưới 2 giây mỗi cuốn, API dưới 300 ms ([mục 6.3](06-van-hanh-lo-trinh.md)).
3. Từ chối, với mã lỗi ổn định:

| Mã | Khi nào |
|---|---|
| `patron_inactive` | Hồ sơ `suspended`, `departed`, `erased` |
| `no_affiliation` | Không có nhóm nào còn hiệu lực |
| `has_debt` | Nợ vượt `max_debt` |
| `has_overdue` | Đang có sách quá hạn |
| `limit_reached` | Đã mượn đủ `max_loans` |
| `no_rule` | Không có luật khớp |
| `not_loanable` | Sách `reference`, đang sửa (`repair`), mất, đã thanh lý |
| `already_on_loan` | Cuốn này đang có lượt mượn mở của **người khác**. Quét lại cuốn người đó đang mượn thì trả về lượt cũ, không tạo lượt mới |
| `held_for_other` | Cuốn đang được giữ cho người đặt trước khác |
| `wrong_library` | Cuốn thuộc cơ sở thủ thư không phụ trách |
| `unknown_barcode` | Không có mã vạch này; màn hình mở biểu mẫu **biên mục khi mượn** |

4. Cuốn đang được giữ cho chính người này thì việc đặt trước chuyển sang `fulfilled` trong cùng giao dịch.

Hai quầy cho cùng một người mượn cùng lúc không vượt được `max_loans`: giao dịch khoá theo người (`pg_advisory_xact_lock`) trước khi đếm. Hai quầy cho mượn cùng một cuốn: chỉ mục `one_open_loan_per_item` chặn người thứ hai.

### Biên mục khi mượn

Mã vạch chưa có trong hệ thống ([mục 3.5](03-du-lieu.md#35-tạo-dữ-liệu-ban-đầu)): thủ thư gõ nhan đề (bắt buộc), tác giả, năm. UniLib tạo biểu ghi ở trạng thái `staff` (chưa công bố), đánh dấu `extra.quick = true`, tạo bản in tại cơ sở của quầy rồi cho mượn ngay, cả ba trong một giao dịch. Biểu ghi nằm trong danh sách "Chưa công bố" của màn hình biên mục, lịch sử ghi "tạo nhanh tại quầy"; bộ lọc riêng cho loại biểu ghi này chưa có. Việc tạo biểu ghi do module `catalog` làm qua `public.ts`; `circulation` không ghi vào bảng của `catalog`.

### Trả

1. Quét mã vạch ở màn hình "Trả sách", ở bất kỳ cơ sở nào. Không cần biết ai mượn.
2. Quá hạn thì ghi **một** dòng `fine` vào sổ phí: số ngày trễ tính theo ngày lịch ở múi giờ cơ sở, nhân `fine_per_day`, không quá `fine_cap`. Trả hai lần cùng cuốn không phạt hai lần (chỉ mục duy nhất `one_fine_per_loan`).
3. Có người đang chờ ấn bản này, nhận tại **đúng cơ sở của cuốn vừa trả**: người chờ lâu nhất được giữ cuốn này tới hết ngày thứ `hold_pickup_days`. Màn hình in phiếu "Giữ cho …, đến ngày …" để kẹp vào sách.
4. Cuốn không có lượt mượn mở thì báo "Cuốn này không có ai mượn", không lỗi.

### Gia hạn

Ở quầy hoặc trên cổng. Hạn mới tính **từ hôm nay**, cộng `loan_days`. Từ chối khi: hết lượt gia hạn (`no_renewals_left`), đã quá hạn (`overdue`, phải trả sách và nộp phạt), có người đang chờ ấn bản này (`on_hold`), bạn đọc bị chặn (`has_debt`, `patron_inactive`).

### Đặt trước

- Theo **ấn bản**, nhận ở một cơ sở. Chỉ đặt được khi cơ sở đó không còn bản nào mượn được trên kệ (`available`) và người đặt không đang mượn chính ấn bản này (`already_borrowed`). Mỗi người một đặt trước đang mở cho một ấn bản (`one_active_hold`), tối đa `max_holds`.
- Hàng đợi công bằng: ai đặt trước được phục vụ trước (`placed_at`).
- Sách về: chuyển `ready`, gán cuốn, đặt `pickup_until`. **Cuốn đang được mượn không thể ở trạng thái `ready`** (trigger trong CSDL, mục 14.6).
- Quá hạn lấy: việc nền chuyển `expired` rồi giữ cuốn cho người kế tiếp cùng cơ sở; không còn ai thì cuốn về kệ.
- Bạn đọc huỷ trên cổng; thủ thư huỷ ở quầy. Huỷ một đặt trước `ready` thì cuốn chuyển cho người kế tiếp như trên.

### Phí, thu tiền, miễn giảm

- Sổ phí `circulation.ledger` **chỉ thêm**: sai thì ghi bút toán đảo, không sửa. Số dư của bạn đọc là tổng `amount`.
- **Thu tại quầy** (`payment`): số tiền không quá số dư, **số biên lai bắt buộc** (`external_ref`, duy nhất trong trường) để đối soát với phòng tài chính. Gửi lại cùng số biên lai không ghi hai lần.
- **Miễn giảm** (`waiver`): chỉ `circulation_manager`, bắt buộc ghi lý do (cột `note`).
- **Mất sách**: thủ thư bấm "Báo mất" trên lượt mượn, nhập phí (gợi ý `lost_fee`). Lượt mượn đóng với `outcome = 'lost'`, bản in chuyển `condition = 'lost'` (qua `catalog`), sổ phí ghi `lost_fee` và tiền phạt quá hạn tới hôm đó nếu có. Tìm lại được thì biên mục viên sửa tình trạng bản in, quản lý miễn giảm phí mất.
- **Không có cổng thanh toán trực tuyến** trong đợt này. Thanh toán qua cổng của trường hoặc VietQR làm sau, khi trường chọn đơn vị thanh toán.

### Xác nhận không nợ

Bạn đọc **không nợ** khi: không còn lượt mượn mở và số dư bằng 0. Đặt trước không tính. Thủ thư xem và in giấy xác nhận (họ tên, mã, thời điểm, mã tra cứu). Kết quả **không** nêu tên sách. API cho hệ thống đào tạo ở mục 14.9.

## 14.4. Ẩn danh lịch sử

Đúng [mục 3.4](03-du-lieu.md#34-vòng-đời-dữ-liệu-cá-nhân): lượt mượn đã trả quá 90 ngày, của người hết nợ, được bỏ liên kết tới người (`person_id = NULL`). Việc nền chạy mỗi 10 phút cùng lượt dọn phiên đọc. Sổ phí vẫn giữ `person_id` vì là chứng từ kế toán. Lựa chọn "giữ lịch sử mượn của tôi" chưa làm.

## 14.5. API

Tất cả dưới `/v1`, lỗi theo `application/problem+json` có `code` ổn định như bảng ở 14.3.

**Quầy** (`circulation_desk` hoặc `circulation_manager`, ứng dụng quản trị):

| Gọi | Việc |
|---|---|
| `GET circulation/libraries` | Cơ sở và việc thủ thư được làm ở đó |
| `GET circulation/patrons?q=` | Tìm theo mã, email, tên (tối đa 20) |
| `GET circulation/patrons/:id` | Hồ sơ quầy: nhóm, chặn, đang mượn, đặt trước, sổ phí |
| `POST circulation/checkouts` | `{ personId, barcode }` |
| `POST circulation/checkouts/quick` | `{ personId, barcode, title, author?, year? }`: biên mục khi mượn |
| `POST circulation/checkins` | `{ barcode }`: trả, phạt, giữ cho người chờ |
| `POST circulation/loans/:id/renew` | Gia hạn |
| `POST circulation/loans/:id/lost` | `{ amount }` |
| `POST circulation/holds` | `{ personId, instanceId, libraryId }` |
| `POST circulation/holds/:id/cancel` | Huỷ |
| `GET circulation/holds?libraryId=` | Sách đang giữ chờ lấy ở một cơ sở |
| `POST circulation/patrons/:id/payments` | `{ amount, receipt }` |
| `POST circulation/patrons/:id/waivers` | `{ amount, note }`, chỉ `circulation_manager` |
| `GET circulation/patrons/:id/clearance` | Không nợ hay chưa |
| `GET circulation/rules`, `PUT circulation/rules` | Xem, thay cả bảng luật (chỉ quản lý sửa) |
| `GET circulation/rules/try?personId=&barcode=` | Công cụ "thử" |

**Bạn đọc** (`member`, cổng bạn đọc):

| Gọi | Việc |
|---|---|
| `GET me/circulation` | Đang mượn, hạn, đặt trước và vị trí trong hàng, số dư và các dòng phí |
| `POST me/loans/:id/renew` | Tự gia hạn |
| `POST me/holds` | `{ instanceId, libraryId }` |
| `POST me/holds/:id/cancel` | Huỷ đặt trước của mình |
| `GET instances/:id/hold-options` | Có đặt trước được không, ở cơ sở nào (`anyone`) |

Sự kiện ghi vào `platform.outbox` cùng giao dịch: `loan.created`, `loan.returned`, `hold.ready`, `fee.assessed`, `fee.settled`. Payload chỉ có mã, không có tên sách ([mục 4.6](04-tich-hop.md#46-sự-kiện-và-webhook)). Chưa có bộ gửi đi (outbox relay).

## 14.6. Dữ liệu

Nằm ở `docs/database/schema/40-circulation.sql`:

- `circulation.rule`: thêm `max_holds`, `hold_pickup_days`, `max_debt`, `lost_fee`.
- `circulation.loan`: thêm `outcome` (`returned`, `lost`), bắt buộc có khi đã đóng.
- `circulation.ledger`: thêm `note` (lý do miễn giảm); chỉ mục `one_fine_per_loan`.
- Trigger `hold_ready_not_on_loan`: không đặt `ready` cho cuốn đang có lượt mượn mở. Trigger `loan_not_held_for_other`: không mở lượt mượn cho cuốn đang giữ cho người khác. Hai trigger khoá cùng một thứ tự (dòng `catalog.item`) nên không lọt khi hai giao dịch đến cùng lúc.

Mỗi điểm có kiểm tra trong `docs/database/verify/40-circulation.sql`.

## 14.7. Màn hình

Bản vẽ: trang [Màn hình mượn trả UniLib](https://claude.ai/artifact/LpDe7eyfMakHHrKidu1XFK) (ngoài kho mã, chỉ chủ tài khoản mở được), phong cách A, dựng từ ảnh chụp màn hình thật của bài thử trình duyệt (`apps/admin/test/muon-tra.mjs`, chạy với `SHOTS_DIR`). Mã ở `apps/admin/src/app/quay` và `apps/web/src/app/tai-khoan`.

| Màn hình | Nội dung |
|---|---|
| Quầy · Mượn (`/quay`) | Ô quét thẻ; thẻ bạn đọc (tên, mã, nhóm, nợ, lý do chặn); ô quét sách luôn được chọn sẵn; danh sách vừa quét, mới nhất ở trên, màu theo kết quả; sách đang mượn có nút Gia hạn, Báo mất; đặt trước; phí có Thu tiền, Miễn giảm; nút Xác nhận không nợ |
| Quầy · Trả (`/quay/tra`) | Ô quét; mỗi cuốn một dòng: ai trả (chỉ tên), trễ mấy ngày, phạt bao nhiêu, "Giữ cho … đến …" nổi bật |
| Quầy · Sách chờ lấy (`/quay/cho-lay`) | Theo cơ sở; người đặt, hạn lấy, sắp hết hạn tô màu |
| Quầy · Luật mượn (`/quay/luat`) | Bảng luật sửa tại chỗ, công cụ "thử" |
| Cổng · Tài khoản (`/tai-khoan`) | Đang mượn (hạn, quá hạn tô đỏ, nút Gia hạn hoặc lý do không gia hạn được); đặt trước (vị trí trong hàng, hạn lấy, nút Huỷ); phí và số dư; hướng dẫn nộp tại quầy |
| Cổng · Trang tài liệu | Hết bản trên kệ thì có nút "Đặt trước" và chọn nơi nhận |

Mọi thao tác dùng được bằng bàn phím; ô quét giữ tiêu điểm sau mỗi lần quét; kết quả đọc được bằng trình đọc màn hình (`aria-live`).

## 14.8. Tiêu chí nghiệm thu

1. Cho mượn đúng luật, hạn trả đúng 23:59:59 giờ cơ sở; luật đổi không ảnh hưởng lượt đang mở.
2. Mỗi mã lỗi ở 14.3 có bài thử.
3. 20 yêu cầu mượn cùng lúc cho một bạn đọc có hạn mức 3: đúng 3 lượt mở. 10 quầy mượn cùng một cuốn: đúng 1 lượt.
4. Trả quá hạn ghi đúng một dòng phạt, đúng số tiền, không vượt trần; trả lại lần nữa không phạt thêm.
5. Trả sách có người chờ: người chờ lâu nhất cùng cơ sở được giữ; người đó mượn được, người khác bị `held_for_other`; quá hạn lấy thì sang người kế tiếp.
6. Thu tiền không vượt số dư; cùng biên lai không ghi hai lần; miễn giảm cần vai trò quản lý và lý do.
7. Không nợ khi và chỉ khi không còn sách và số dư bằng 0.
8. Trường B không mượn, trả, xem bạn đọc hay sổ phí của trường A dù biết mã.
9. Thủ thư một cơ sở không cho mượn sách của cơ sở khác; vai trò quản trị không mở được màn hình quầy.
10. Bạn đọc chỉ thấy và gia hạn, huỷ của chính mình.

## 14.9. Đã làm và chưa làm

Đã làm: mọi mục ở 14.2 tới 14.7 trừ những dòng dưới đây. Mã ở `apps/api/src/modules/circulation`, `apps/api/src/modules/catalog/desk-catalog.ts`, `apps/admin/src/app/quay`, `apps/web/src/app/tai-khoan` và `apps/web/src/components/hold-button.tsx`. Bài thử: `apps/api/test/circulation.test.ts` (21 bài, mỗi tiêu chí ở 14.8 có ít nhất một bài), 6 kiểm tra trong `docs/database/verify/40-circulation.sql`, và luồng trình duyệt `apps/admin/test/muon-tra.mjs` trong `scripts/thu-chay.sh`.

Thủ thư đặt trước hộ bạn đọc mới có API (`POST circulation/holds`), chưa có nút trên màn hình quầy.

Chưa làm:

- API không nợ cho hệ thống Quản lý đào tạo (`GET /v1/patrons/{code}/clearance`, xác thực máy–máy `clearance:read`). Cần thêm kiểu token máy vào phần đăng nhập dùng chung; đợi biết hệ thống đào tạo gọi bằng gì.
- Cổng thanh toán, VietQR. Thông báo email, Zalo khi sắp đến hạn, sách đã về (đã ghi sự kiện, chưa gửi).
- Lịch nghỉ lễ khi tính hạn trả; mượn liên cơ sở (đặt ở cơ sở này, nhận cuốn của cơ sở khác).
- Ghi đè chặn tại quầy (cho mượn dù còn nợ) có người duyệt; chế độ mất mạng; RFID, SIP2; kiểm kê.
- Lựa chọn "giữ lịch sử mượn của tôi".
- Chưa đo tốc độ quầy với dữ liệu cỡ thật (mục tiêu API dưới 300 ms mỗi cuốn). Chưa thử với đầu đọc mã vạch thật và máy in phiếu.
