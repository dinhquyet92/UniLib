# 13. Nộp và duyệt luận văn

Đặc tả cho việc 1 của giai đoạn 1 ([mục 12.2](12-tien-do.md#122-chưa-làm-theo-thứ-tự-đề-xuất)). Trước tài liệu này chỉ có sơ đồ trạng thái ở [mục 1.8](01-kien-truc.md#nộp-khoá-luận-luận-văn),
một dòng ở [mục 2.3](02-chuc-nang.md#23-kho-tài-liệu-số) và bảng `repository.submission`; chưa có quy trình, quyền, API hay màn hình.

Những chỗ ghi **Giả định** là mặc định do nhóm phát triển chọn khi chưa có quyết định của nhà trường. Đổi được mà không phải sửa lược đồ lớn.

## 13.1. Quy trình

```mermaid
stateDiagram-v2
  [*] --> draft: Sinh viên tạo bản nộp
  draft --> advisor_review: Nộp (đã đồng ý thoả thuận, tệp đã quét sạch)
  advisor_review --> library_review: GVHD đồng ý
  advisor_review --> changes_requested: GVHD trả lại, có ghi chú
  library_review --> changes_requested: Thủ thư trả lại, có ghi chú
  changes_requested --> advisor_review: Sinh viên sửa, nộp lại
  library_review --> approved: Thủ thư duyệt, đặt quyền đọc
  library_review --> rejected: Thủ thư từ chối, có lý do
  approved --> published: Thủ thư công bố
  published --> [*]
  rejected --> [*]
```

1. **Sinh viên** đăng nhập cổng bạn đọc, vào *Tài khoản → Luận văn của tôi*, chọn loại (ví dụ "Luận văn thạc sĩ"). Hệ thống tạo bản nháp, tự điền họ tên và khoa từ hồ sơ đồng bộ từ Quản lý đào tạo.
2. Sinh viên nhập nhan đề, tóm tắt, từ khoá, năm, email trường của giảng viên hướng dẫn, rồi tải PDF toàn văn. Tệp đi qua đúng đường quét virus, kiểm PDF như tệp của thủ thư ([mục 5.4](05-bao-mat.md#54-xử-lý-tệp-nộp)).
3. Sinh viên đánh dấu đồng ý thoả thuận bản quyền rồi bấm **Nộp**. Chỉ nộp được khi đủ mục bắt buộc và mọi tệp đã quét xong, sạch.
4. **Giảng viên hướng dẫn** thấy bản nộp trong *Tài khoản → Luận văn chờ tôi duyệt*. Đồng ý thì chuyển sang thư viện; trả lại thì phải ghi điều cần sửa.
5. **Thủ thư kho số** (vai trò `repository_manager`, ứng dụng quản trị) xem hàng chờ, sửa siêu dữ liệu nếu cần, rồi:
   - trả lại cho sinh viên, có ghi chú; sinh viên sửa và nộp lại thì quay về bước 4;
   - từ chối hẳn, có lý do (ví dụ nộp nhầm, trùng);
   - duyệt, kèm quyền đọc toàn văn theo cách đặt quyền sẵn có ([Bản đọc online](02-chuc-nang.md#bản-đọc-online-phần-đã-làm)), có thể có ngày hết embargo.
6. Thủ thư bấm **Công bố**: biểu ghi `thesis` thành công khai, được cấp handle, vào bộ sưu tập đã chọn, vào tìm kiếm, OAI-PMH và giao diện DSpace. Toàn văn đọc được theo quyền đã đặt; đang embargo thì bạn đọc chỉ thấy tóm tắt và ngày mở.

Duyệt và công bố là hai bước để trường nào cần chờ ký quyết định công nhận thì chờ được. Trường không cần thì bấm liền hai nút.

Trạng thái `submitted` trong lược đồ chưa dùng: tệp phải quét xong trước khi nộp, nên nộp là sang thẳng `advisor_review`.

## 13.2. Vai trò và quyền

| Ai | Ứng dụng | Thấy | Làm được |
|---|---|---|---|
| Người nộp | Cổng bạn đọc, đã nối hồ sơ | Bản nộp của mình, mọi trạng thái, ghi chú của người duyệt | Sửa và tải tệp khi `draft` hoặc `changes_requested`; nộp |
| GVHD | Cổng bạn đọc | Bản nộp ghi mình là GVHD, từ lúc được nộp lần đầu | Đồng ý hoặc trả lại khi `advisor_review` |
| `repository_manager` | Quản trị | Mọi bản nộp của trường đã từng nộp, không thấy bản nháp chưa nộp | Sửa siêu dữ liệu, trả lại, từ chối, duyệt khi `library_review`; công bố khi `approved` |

- GVHD được xác định bằng **email trường** mà sinh viên nhập. Người đó phải có hồ sơ đang hoạt động và tư cách `lecturer` còn hiệu lực. Không được tự làm GVHD của mình.
- **Giả định:** mọi loại bản nộp đều qua GVHD, và CSDL buộc bản đã nộp phải có GVHD. Loại không cần GVHD (bài báo, công trình) để sau; khi đó dùng trạng thái `submitted`.
- **Giả định:** chưa duyệt theo khoa. Mọi `repository_manager` của trường thấy mọi bản nộp. Duyệt nhiều cấp theo khoa ([mục 2.3](02-chuc-nang.md#23-kho-tài-liệu-số)) để giai đoạn sau.
- Quản trị trường cấp vai trò `repository_manager` (tên hiện "Thủ thư kho số") ở màn hình phân quyền ([mục 18.4](18-viec-nho-con-no.md#184-phân-quyền-và-cấu-hình-đăng-nhập-cho-quản-trị-trường)). Quản trị trường không tự có vai trò này.
- Chỉ người nộp gửi được tệp vào lượt tải của mình. Người khác gọi đúng địa chỉ nhận 404, không biết bản nộp có tồn tại.

## 13.3. Dữ liệu

Nằm ở `docs/database/schema/30-repository.sql`, không sửa bảng cũ ngoài việc thêm cột:

| Đối tượng | Nội dung |
|---|---|
| `repository.submission_target` | Loại nhận nộp: bộ sưu tập, bậc (`bachelor`, `master`, `doctor`), nhãn hiển thị, đang mở hay không |
| Cột mới của `repository.submission` | `target_id`, `advisor_id`, `created_at`, `submitted_at`, `published_at`, `access` (quyền đọc thủ thư đặt khi duyệt) |
| `repository.submission_event` | Mỗi lần chuyển trạng thái: ai, từ đâu sang đâu, ghi chú. Chỉ thêm, không sửa, không xoá |

`metadata` của bản nộp:

```json
{
  "title": "…", "subtitle": null, "language": "vi", "year": 2026,
  "abstract": { "vi": "…", "en": null }, "keywords": ["…"],
  "orgUnit": "CNTT", "program": "Khoa học máy tính"
}
```

Ngay khi tạo bản nháp, hệ thống tạo một biểu ghi `catalog.instance` loại `thesis`, ở trạng thái `staff` (chưa ai ngoài nhân viên thấy). Tệp tải lên gắn vào biểu ghi này qua đúng bảng `repository.upload`, `digital_object`, `file` đang dùng, **không có chính sách đọc** nên không ai đọc được. Lúc công bố, siêu dữ liệu của bản nộp được ghi sang biểu ghi: tác giả là người nộp, GVHD có vai trò `advisor`, từ khoá thành đề mục.

Danh sách biên mục không hiện biểu ghi của bản nộp chưa công bố. Sau khi công bố, biểu ghi do biên mục viên quản lý như mọi biểu ghi khác.

**Bất biến trong CSDL** (có kiểm tra trong `docs/database/verify/30-repository.sql`):

| Luật | Cơ chế |
|---|---|
| Nộp rồi thì phải có GVHD | `CHECK` trên `submission` |
| Một biểu ghi chỉ thuộc một bản nộp | Chỉ mục duy nhất |
| Không công bố biểu ghi của bản nộp chưa được duyệt, kể cả từ màn hình biên mục | Trigger trên `catalog.instance` |
| Bản nộp đã `published` hoặc `rejected` thì không đổi trạng thái nữa | Trigger trên `submission` |
| Lịch sử duyệt không sửa, không xoá | Trigger trên `submission_event` |
| Trả lại hoặc từ chối phải có ghi chú | `CHECK` trên `submission_event` |

## 13.4. API

Mọi lệnh ghi nhận `version` (khoá lạc quan): lệch thì trả 409 kèm bản hiện tại, không ghi gì. Lỗi nhập liệu trả 422 với `fields`, như biên mục.

Cổng bạn đọc, `@Access('member')`:

| Lệnh | Việc |
|---|---|
| `GET /v1/submissions/targets` | Các loại đang nhận nộp |
| `GET /v1/submissions/mine` | Bản nộp của tôi và bản nộp chờ tôi duyệt (GVHD) |
| `POST /v1/submissions` | Tạo bản nháp `{ targetId }` |
| `GET /v1/submissions/:id` | Chi tiết, tệp, lịch sử; chỉ người nộp hoặc GVHD |
| `PUT /v1/submissions/:id` | Lưu `{ metadata, advisorEmail, version }` |
| `POST /v1/submissions/:id/uploads` | Mở lượt tải `{ fileName, size, label }`, hoặc `{ objectId, … }` để thay bằng phiên bản mới |
| `PUT /v1/submissions/uploads/:id/parts/:n`, `POST …/finish`, `POST …/cancel` | Gửi tệp từng phần, như màn hình biên mục |
| `POST /v1/submissions/:id/submit` | Nộp `{ agree: true, version }` |
| `POST /v1/submissions/:id/advisor` | GVHD quyết `{ decision: 'approve' \| 'changes', note, version }` |

Quản trị, `@Access({ roles: ['repository_manager'] })`:

| Lệnh | Việc |
|---|---|
| `GET /v1/repository/submissions?state=` | Hàng chờ, mặc định `library_review`; mới nộp lâu nhất trước |
| `GET /v1/repository/submissions/:id` | Chi tiết |
| `PUT /v1/repository/submissions/:id` | Sửa `{ metadata, version }` khi `library_review` |
| `POST /v1/repository/submissions/:id/decision` | `{ decision: 'changes' \| 'reject' \| 'approve', note, access, version }`; `access` theo cùng dạng quyền đọc của biên mục, bắt buộc khi duyệt |
| `POST /v1/repository/submissions/:id/publish` | `{ version }` khi `approved` |

Thư viện duyệt thì ghi sự kiện `vn.edu.unilib.submission.approved.v1` vào `platform.outbox` cùng giao dịch, để Quản lý đào tạo biết điều kiện tốt nghiệp ([mục 4.6](04-tich-hop.md#46-sự-kiện-và-webhook)). Payload chỉ có mã sinh viên, mã bản nộp và thời điểm duyệt; không có nhan đề. Chưa có bộ phát outbox ra webhook nên sự kiện mới nằm trong bảng.

## 13.5. Trường hợp lỗi

| Tình huống | Hệ thống làm gì |
|---|---|
| Nộp khi thiếu nhan đề, tóm tắt tiếng Việt, năm, từ khoá, GVHD hoặc toàn văn | 422, chỉ đúng mục thiếu |
| Email GVHD không phải giảng viên đang hoạt động của trường, hoặc là chính mình | 422 ở ô email |
| Còn tệp đang quét hoặc bị từ chối | 422: "Chờ tệp quét xong" hoặc "Gỡ tệp bị từ chối trước khi nộp" |
| Chưa đánh dấu đồng ý thoả thuận | 422 ở ô đồng ý; CSDL cũng chặn |
| Sửa hoặc tải tệp khi không ở `draft`, `changes_requested` | 409 "Bản nộp đang được duyệt, chưa sửa được" |
| Hai người duyệt cùng lúc | Người sau nhận 409 và bản mới, không quyết đè |
| Trả lại, từ chối mà không ghi chú | 422 |
| Duyệt mà quyền đọc sai (thiếu căn cứ bản quyền, ngày sai) | 422 theo từng ô, như màn hình biên mục |
| Biên mục viên thử công bố biểu ghi của bản nộp chưa duyệt | CSDL từ chối |
| Hồ sơ người nộp bị khoá giữa chừng | Không đăng nhập được nữa; bản nộp giữ nguyên để thủ thư xử lý |
| Gọi chéo trường, hoặc người không liên quan | 404 |

## 13.6. Màn hình

Theo phong cách A ([mục 9.4](09-nhieu-truong.md#94-nhận-diện-thương-hiệu)), dùng lại thành phần sẵn có của hai ứng dụng.

| Màn hình | Ứng dụng | Đường dẫn |
|---|---|---|
| Luận văn của tôi, và chờ tôi duyệt | Cổng bạn đọc | `/tai-khoan/luan-van` |
| Soạn và nộp; xem trạng thái, ghi chú | Cổng bạn đọc | `/tai-khoan/luan-van/[id]` |
| GVHD xem và quyết | Cổng bạn đọc | `/tai-khoan/luan-van/[id]` (cùng trang, phần dưới đổi theo vai) |
| Hàng chờ của thư viện, lọc theo trạng thái | Quản trị | `/luan-van` |
| Duyệt: siêu dữ liệu, tệp, lịch sử, quyền đọc, công bố | Quản trị | `/luan-van/[id]` |

Màn hình thật, dựng từ mã của nhánh này với dữ liệu mẫu: [Màn hình nộp và duyệt luận văn UniLib](https://claude.ai/artifact/TJVdgPz8mBmr1ryyqdymQf) (chỉ chủ tài khoản mở được).

Trên mọi màn hình: trạng thái viết bằng lời thường ("Chờ giảng viên hướng dẫn duyệt"), ghi chú gần nhất của người duyệt nằm ngay đầu trang, nút chính chỉ hiện khi người đang xem làm được việc đó.

**Giả định ở màn hình:**

- Lời thoả thuận bản quyền sinh viên đánh dấu là câu mẫu ("đồng ý để thư viện lưu giữ, bảo quản lâu dài và cho bạn đọc truy cập theo quy định của nhà trường"). Nhà trường cần đưa lời chính thức.
- Khi duyệt, quyền đọc chọn sẵn là "Thành viên trường, chỉ đọc trên trang", căn cứ "Tác giả cho phép", giấy phép "Thoả thuận nộp luận văn". Thủ thư đổi được trước khi bấm Duyệt.
- Vai trò thủ thư kho số tên là `repository_manager`, tách khỏi `cataloger`. Một người có thể giữ cả hai.

## 13.7. Tiêu chí nghiệm thu

1. Sinh viên tạo, lưu, tải PDF, nộp được; thiếu mục nào thì biết đúng mục đó.
2. Trước khi công bố, không ai ngoài người nộp, GVHD và thủ thư kho số thấy bản nộp; tìm kiếm, OAI-PMH, giao diện DSpace không lộ gì.
3. GVHD chỉ thấy bản nộp ghi mình; trả lại thì sinh viên thấy ghi chú và sửa được; nộp lại thì về lại GVHD.
4. Thủ thư trả lại, từ chối, duyệt được; duyệt phải có quyền đọc hợp lệ.
5. Công bố: biểu ghi công khai, có handle (khi trường có tiền tố), vào bộ sưu tập, tìm được; toàn văn đọc được đúng theo quyền đã đặt, embargo được tôn trọng.
6. Mọi lần chuyển trạng thái có trong lịch sử, có người làm và ghi chú; sự kiện cho Quản lý đào tạo nằm trong outbox.
7. Hai người quyết cùng lúc không đè nhau; gọi chéo trường đều 404.

## 13.8. Chưa làm

- **Xem trước toàn văn khi duyệt.** GVHD và thủ thư thấy tên tệp, số trang, dung lượng, có lớp chữ hay không, nhưng chưa mở được tệp trong trình đọc, vì trình đọc hiện chỉ phục vụ tài liệu đã công bố. Cách làm dự kiến: phiên đọc loại "duyệt", quyết ở `decide.ts`, kèm watermark tên người duyệt.
- Thông báo email cho GVHD và sinh viên khi đổi trạng thái. Hiện người dùng phải tự vào xem.
- Duyệt nhiều cấp, cấu hình theo khoa; kiểm tra trùng lặp (Turnitin, DoiT); màn hình cấu hình loại nhận nộp.
- Xoá hẳn một tệp đã tải (hiện chỉ thay bằng phiên bản mới); sinh viên tự rút bản nộp.
- Lấy tên GVHD từ Quản lý đào tạo thay vì sinh viên tự nhập email.
- Chạy bài thử trình duyệt `apps/admin/test/luan-van.mjs` (gọi từ `tron-luong.mjs`): đã viết, chưa chạy vì máy làm việc không có Chrome.
- Phân trang hàng chờ của thư viện (hiện tối đa 200 dòng mỗi trạng thái).
