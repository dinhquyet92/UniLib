# 18. Các việc nhỏ còn nợ của giai đoạn 1

Bốn việc trong danh sách "Việc nhỏ còn nợ" của [tài liệu 12](12-tien-do.md) mà các tài liệu khác mới nhắc một dòng, chưa có đặc tả.
Mỗi mục dưới đây nói cách làm, ai làm được gì, và các **giả định** chưa được người dùng hay nhà trường xác nhận.

Không thuộc tài liệu này: hạn mức gọi riêng cho IP của LMS (đặt ở hạ tầng khi có IP), bảng bản in trên điện thoại và màn hình
bộ sưu tập (đã làm ở tài liệu 13 về tìm kiếm và nhập liệu, nhánh `claude/tim-kiem-nhap-lieu`).

## 18.1. Tự gỡ phân vùng nhật ký quá 24 tháng

[Mục 3.4](03-du-lieu.md#34-vòng-đời-dữ-liệu-cá-nhân) đề xuất giữ nhật ký kiểm toán 24 tháng rồi gỡ cả phân vùng tháng. Trước đây việc này làm tay.

- Hàm `platform.drop_expired_audit_partitions()` chạy bằng quyền chủ sở hữu, không có tham số, chỉ `unilib_worker` gọi được.
- Gỡ phân vùng có **cả tháng** nằm trước mốc "đầu tháng này theo giờ UTC lùi 24 tháng". Vì vậy luôn còn đủ 24 tháng trọn vẹn
  cộng tháng đang chạy; dòng cũ nhất bị gỡ khi đã được từ 24 tới 25 tháng. Hàm kiểm cả tên phân vùng lẫn ranh giới thật.
- Gỡ là `DROP` cả bảng con. Lệnh này khoá hẳn bảng cha trong chốc lát, nên chỉ chờ khoá 1 giây; không được thì worker ghi cảnh báo
  và thử lại sau 10 phút. Trong 1 giây chờ đó, thao tác ghi nhật ký mới cũng phải chờ theo.
- Worker gọi ngay sau `ensure_audit_partitions()`, lúc khởi động và mỗi 6 giờ.

**Giả định:** 24 tháng là thời hạn đề xuất, chưa có bộ phận pháp chế duyệt. Thời hạn nằm trong hàm, đổi thì sửa `docs/database/schema/15-platform.sql`.

## 18.2. Hạn mức dung lượng theo trường

Cột `tenancy.tenant.storage_bytes` (mặc định 1 TiB, người vận hành nền tảng đặt) nay được kiểm lúc **bắt đầu** tải một tệp lên,
ở `Uploads.begin()`. Mọi đường nạp tệp đều đi qua đây: màn hình thủ thư, lệnh `ingest`, và nộp luận văn khi nhánh đó được gộp.

- Dung lượng đã dùng = tổng `byte_size` của mọi tệp trong `repository.file` (bản gốc, bản đọc, và sau này OCR, ảnh trang)
  + 2 × cỡ các lượt tải đang làm. Hệ số 2 vì mỗi tệp được cất hai bản, gốc và đọc.
- Hai người bắt đầu tải cùng lúc thì lần lượt (khoá theo trường trong giao dịch), nên không cùng lọt qua khi chỉ còn chỗ cho một người.
- Quá hạn mức thì thủ thư thấy ngay ở ô chọn tệp: đã dùng bao nhiêu trên bao nhiêu GB, còn chỗ cho tệp tới bao nhiêu,
  và nên báo quản trị nền tảng.

**Giả định:**

- Tính theo dung lượng dữ liệu, không nhân hệ số sao chép hay mã hoá xoá của SeaweedFS ([mục 7.2](07-luu-tru-seaweedfs.md#72-cụm-và-dung-lượng)).
- Tệp sinh ra sau khi vào kho (OCR, ảnh trang) không được giữ chỗ trước, nên trường có thể vượt hạn mức một chút. Chỉ chặn tải mới, không xoá gì.
- Tổng được tính lại mỗi lần bắt đầu tải. Khi một trường có hàng triệu tệp mà việc này chậm, chuyển sang bộ đếm cập nhật bằng trigger.

## 18.3. Tài khoản chưa khớp mã sinh viên

Lần đầu đăng nhập, UniLib nối tài khoản WSO2 với hồ sơ theo mã sinh viên, cán bộ ([mục 4.2](04-tich-hop.md)). Hai trường hợp không nối được:

| Trường hợp | Thường do |
|---|---|
| `not_found`: không có hồ sơ nào mang mã này | Phòng đào tạo chưa gửi dữ liệu người này, hoặc mã trong WSO2 bị gõ sai |
| `conflict`: mã đã thuộc hồ sơ đang nối với tài khoản đăng nhập khác | Người này được cấp tài khoản mới; hoặc người khác mượn mã |

Người đó vẫn vào được với quyền khách. Không bao giờ tự nối theo email và không tự tạo hồ sơ.

**Dữ liệu.** Bảng `iam.account_mismatch`: mỗi tài khoản đăng nhập tối đa một dòng đang chờ; đăng nhập lại thì tăng số lần và cập nhật
thời điểm. Có tên và email trong ID token, chỉ để thủ thư nhận ra người. Lần sau nối được (ví dụ phòng đào tạo vừa gửi dữ liệu) thì dòng
tự đóng. Dòng đã xử lý được giữ 90 ngày để xem lại, rồi worker xoá.

**Ai xử lý.** Vai trò mới `patron_records` (quản lý tài khoản bạn đọc), cấp cho cả trường, ở ứng dụng thủ thư. Màn hình có thấy tên và mã
của hồ sơ nên đây là vai trò nghiệp vụ, không phải của quản trị trường. Màn hình "Tài khoản chưa khớp":

- **Nối với hồ sơ đúng** (`not_found`): nhập đúng mã, bấm Tra để thấy tên, rồi nối. Chỉ tra đúng mã, không tìm gần đúng, để màn hình không thành danh bạ bạn đọc.
- **Chuyển hồ sơ sang tài khoản mới** (`conflict`): phải đánh dấu đã đối chiếu thẻ hay giấy tờ. Tài khoản cũ thành khách ngay ở yêu cầu kế tiếp;
  lượt mượn, ghi chú, lịch sử vẫn ở trong hồ sơ.
- **Đóng, không nối**: bắt buộc ghi lý do.

Từ chối: hồ sơ không còn hoạt động, hồ sơ đã có chủ (khi nối), hồ sơ của chính người xử lý, và **hồ sơ có vai trò nghiệp vụ**, vì nối sang
tài khoản khác thì người dùng tài khoản đó nhận luôn các vai trò; phải nhờ quản trị trường thu hồi vai trò trước. Hai thủ thư cùng xử lý một
dòng thì người sau được báo. Mọi thao tác vào nhật ký (`iam.account.linked_by_staff`, `iam.account.relinked`, `iam.account.mismatch_dismissed`).

**API** (`patron_records` cho cả trường):

| Endpoint | Ghi chú |
|---|---|
| `GET /v1/account-issues?state=open\|resolved` | Tối đa 200 dòng |
| `GET /v1/account-issues/people?code=` | Tra đúng một mã: tên, tình trạng, đã nối chưa, có vai trò không |
| `POST /v1/account-issues/:id/link` | `{ code }` của hồ sơ đúng |
| `POST /v1/account-issues/:id/relink` | `{ confirmed: true }` |
| `POST /v1/account-issues/:id/dismiss` | `{ note }`, tối đa 500 ký tự |

**Giả định:** tách vai trò `patron_records` khỏi quầy mượn trả. Trường muốn gộp thì cấp cả hai vai trò cho cùng người, không phải sửa mã.

## 18.4. Phân quyền và cấu hình đăng nhập cho quản trị trường

Trước đây hai việc này phải chạy SQL lúc cài đặt ([mục 9.5](09-nhieu-truong.md#95-ai-quản-lý)). Nay quản trị trường (`tenant_admin`, cùng vai trò
với màn hình nhận diện ở tài liệu 13) làm ở ứng dụng thủ thư, mục "Phân quyền" và "Đăng nhập".

**Phân quyền.** Bảng người đang có vai trò (người, vai trò, phạm vi, hạn, người cấp) và biểu mẫu cấp:

- Nhập đúng mã cán bộ hoặc sinh viên, bấm Tra để thấy tên trước khi cấp.
- Chọn vai trò trong danh sách có sẵn (mỗi module khai vai trò của mình ở `manifest.ts`, [`RoleRegistry`](../apps/api/src/auth/roles.ts) gom lại), kèm một câu nói vai trò làm được gì.
  Biên mục và quầy mượn trả giới hạn được trong một cơ sở; các vai trò khác luôn cho cả trường.
- Hạn (không bắt buộc): hết ngày đó theo giờ Việt Nam thì mất quyền, trong vòng 10 năm. Dùng cho người hỗ trợ kỹ thuật tạm thời.
- **Không tự cấp vai trò cho chính mình**, nên quản trị trường không tự mở được dữ liệu nghiệp vụ. Hai quản trị trường cấp cho nhau thì vẫn
  được; nhật ký ghi rõ ai cấp.
- Thu hồi phải bấm hai lần. Không thu hồi được quản trị trường cuối cùng còn hiệu lực, kể cả khi hai người thu hồi của nhau cùng lúc.
- Đổi hạn: thu hồi rồi cấp lại. Có hiệu lực ở yêu cầu kế tiếp của người được cấp. Nhật ký `iam.role.granted`, `iam.role.revoked`.

**Đăng nhập.** Biểu mẫu sửa dòng `oidc` của trường: máy chủ định danh, mã ứng dụng của cổng bạn đọc và phần quản trị, claim chứa mã,
scope, các giá trị `amr` của bước hai. Không có mật khẩu ứng dụng nào ở đây; người vận hành vẫn đặt chúng trong kho bí mật.

- Đổi máy chủ định danh, mã ứng dụng hay bước hai thì mọi người phải đăng nhập lại, và nếu sai thì không ai vào được, kể cả quản trị trường.
  Màn hình hiện lời cảnh báo và nút Lưu chỉ bật khi đánh dấu "đã thử trên máy chủ định danh của trường". API cũng đòi xác nhận này.
- Hai người cùng sửa thì người sau được báo và tải lại (so phiên bản).
- Có hiệu lực trong khoảng 1 phút, khi API và ứng dụng hết nhớ đệm.
- Ghi bằng hàm hẹp `tenancy.set_login_config(bản đã xem, bản mới)`: chỉ dòng `oidc` của trường đang đặt trong giao dịch, chỉ các khoá đã biết,
  phải có bước hai nếu có ứng dụng quản trị. Tài khoản API vẫn không ghi thẳng được `tenancy.integration`, và `unilib_platform` không gọi được hàm này.
  Nhật ký `tenancy.login.updated` giữ cả bản trước và sau.

**API** (`tenant_admin`):

| Endpoint | Ghi chú |
|---|---|
| `GET /v1/tenant-admin/roles` | `{ roles, libraries, grants }` |
| `GET /v1/tenant-admin/people?code=` | Tra đúng một mã: tên, tình trạng, đã đăng nhập lần nào chưa |
| `POST /v1/tenant-admin/roles` | `{ code, role, libraryId?, expiresOn? }` |
| `POST /v1/tenant-admin/roles/:id/revoke` | |
| `GET /v1/tenant-admin/login` | Cấu hình hiện tại kèm `version` |
| `PUT /v1/tenant-admin/login` | Cả biểu mẫu, `version`, và `confirmed: true` khi đổi mục nguy hiểm |

**Giả định:**

- Quản trị trường tra được tên của một người nếu biết đúng mã. Đây là chút dữ liệu bạn đọc cần để cấp quyền đúng người.
- Cấu hình sai làm mất đăng nhập thì chỉ người vận hành sửa được bằng lệnh SQL, như lúc cài đặt.
- Nhánh tìm kiếm và nhập liệu cũng thêm vai trò `tenant_admin` và mục "Cấu hình" ở thanh bên. Khi gộp, thanh bên gộp cả hai danh sách.

## 18.5. Chưa làm

- Báo cho người được nối tài khoản hay được cấp vai trò (cần SMTP của trường).
- Đổi hạn một vai trò mà không phải thu hồi rồi cấp lại; cấp nhiều người một lượt.
- Hiện dung lượng đã dùng cho quản trị trường; cảnh báo sớm khi gần hết.
- Sửa các dòng `lms`, `sis`, `smtp`, `sru` của `tenancy.integration` trên màn hình.
