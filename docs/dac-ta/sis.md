# Không nợ và đồng bộ Quản lý đào tạo

Đặc tả của phần T6 ([chia thread](../ke-hoach/chia-thread.md#t6-không-nợ-và-đồng-bộ-quản-lý-đào-tạo)), nối tiếp [mục 4.4](../04-tich-hop.md#44-quản-lý-đào-tạo) và [tài liệu 15](../15-hoc-lieu-hoc-phan.md). Viết ngày 25/12/2026.

**Chưa có API thật của phòng Quản lý đào tạo.** Bản này chạy bằng tệp CSV; chỗ nối API sau này là cổng `SisFeed` (mục 4). Những điều phải đoán nằm ở [mục 9](#9-giả-định-chờ-nhà-trường-xác-nhận).

```mermaid
flowchart LR
  qldt[Quản lý đào tạo] -- CSV qua SFTP hoặc tải lên --> feed[SisFeed] --> sync[SisSync]
  sync --> iam[(iam.person, iam.affiliation)]
  sync --> course[CourseSync] --> c[(course.*)]
  circ[Mượn trả] -- loan.*, fee.* --> cl[Clearance] -- clearance.changed --> wh[Webhook] --> qldt
  qldt -- token máy, GET clearance --> cl
```

## 1. Token máy

Hệ thống khác gọi API bằng OAuth 2.0 client credentials, token do **WSO2 của trường** cấp. UniLib không cấp và không giữ khoá bí mật nào của máy.

Endpoint cho máy khai `@Access({ machine: 'clearance:read' })`, đọc chủ thể bằng `@CurrentMachine()`. Token phải qua **đủ** các bước:

| Bước | Vì sao |
|---|---|
| Chữ ký, `iss`, hạn, kiểu `at+jwt` như token của người | Dùng chung `TokenVerifier` |
| Là token của ứng dụng: `aut = "APPLICATION"`; máy chủ định danh không có `aut` thì `sub` phải bằng client id | Phần mềm đào tạo cũng dùng WSO2 để đăng nhập. Token của sinh viên đăng nhập vào đó có cùng `azp`, không được dùng để tra nợ của người khác |
| `aud` có client id, và client id không phải ứng dụng web hay quản trị của trường | |
| Client id đã khai ở `iam.machine_client` của trường này và đang bật | Hai trường chung một WSO2 thì vẫn tách nhau |
| Scope có trong **cả** token lẫn dòng đã khai | Thu hồi được từ một trong hai phía |

Chiều ngược lại, token ứng dụng bị từ chối ở mọi endpoint của người, kể cả khi do chính `unilib-web` xin.

Đã xem token thật của WSO2 7.1.0: token máy có `sub = azp = aud = client id`, `aut = "APPLICATION"`; token người có `aut = "APPLICATION_USER"`. WSO2 bỏ qua scope chưa được cấp thay vì báo lỗi.

**Người quản trị WSO2 cần làm:** tạo API resource có scope `clearance:read`; tạo ứng dụng loại M2M cho phần mềm đào tạo, kiểu access token là JWT, xác thực bằng `private_key_jwt`; cấp scope đó cho ứng dụng.

**Module khác dùng lại (SIP2):** `auth/public/machine.ts` có `MachineClients` (khai, liệt kê, bật tắt, xoá), `CurrentMachine`, kiểu `Machine { clientId, name, scopes, libraryId }`. Scope `sip:session` đã giữ chỗ; `libraryId` là cơ sở đặt máy, để dựng `CirculationActor` loại `machine`.

## 2. API không nợ

`GET /v1/patrons/{mã sinh viên hoặc cán bộ}/clearance`, scope `clearance:read`:

```json
{ "personCode": "20210001", "clear": false, "openLoans": 1, "balance": 15000, "checkedAt": "2026-12-25T02:00:00.000Z" }
```

- `clear`: không còn sách đang mượn **và** số dư bằng 0. `balance` là đồng, số nguyên. Không có tên người, tên sách hay lịch sử.
- 404 `unknown_patron`: trường này không có mã đó. Bên gọi không được coi 404 là "không nợ".
- 401: token sai hoặc không phải token máy. 403: máy chưa khai, đang tắt, hoặc thiếu scope.
- Luôn đọc trực tiếp từ sổ mượn trả, không qua bản lưu. Câu trả lời có `cache-control: no-store`.

Gọi qua tên miền nào của trường cũng được. Nên dùng tên miền kho (`app = 'repo'`), vốn đã đi thẳng tới API; proxy phía trước phải cho qua `/v1/patrons/`.

## 3. Sự kiện `clearance.changed`

`vn.edu.unilib.clearance.changed.v1`, `subject: patrons/<mã hồ sơ>`, `data: { personId, personCode, clear }` (webhook bỏ `personId`). Chỉ phát khi **chuyển** giữa còn nợ và không nợ, không phát theo từng lượt mượn. Bên nhận muốn số liệu thì gọi API ở mục 2.

- Một consumer nghe `loan.created`, `loan.returned`, `fee.assessed`, `fee.settled`, hỏi lại `ClearancePort` rồi so với `sis.clearance_state`. Dòng của người đó bị khoá trong lúc so, nên hai worker không phát trùng hay ngược.
- Lần đầu thấy một người thì phát luôn, vì chưa biết trước đó ra sao.
- Người chưa có mã sinh viên, cán bộ thì không phát.
- Việc nền rà lại mỗi ngày những người đang ghi là còn nợ. Lý do: báo mất sách mà không thu phí thì hết nợ nhưng `circulation` không phát sự kiện nào.

## 4. Cổng `SisFeed`

`apps/api/src/modules/sis/public/feed.ts`:

```ts
abstract class SisFeed {
  abstract readonly source: 'folder' | 'api';
  /** Bản dữ liệu mới nhất của từng loại. */
  abstract batches(): AsyncIterable<SisBatch>;   // people, rồi sections, rồi enrolments
}
type SisBatch = { kind; name; version; complete; read(): Feed<...> };
```

`version` đổi khi dữ liệu đổi; `SisSync` bỏ qua bản đã xử lý. Bản chạy được hôm nay là `FolderFeed`. Khi có API: viết `ApiFeed` trả đúng các kiểu này và chọn theo dòng `sis` trong `tenancy.integration`; phần áp dụng, cầu dao, màn hình giữ nguyên.

Bộ đọc CSV của học liệu (`course/feed.ts`) và `CourseSync` giữ nguyên hành vi. `CourseSync.apply()` nhận `Feed` đã đọc, không biết dữ liệu từ đâu; `sis` gọi nó qua `course/public/sync.ts`. Đề cương (`readings`) vẫn chỉ nhập bằng tay ở màn hình Học liệu.

### Thư mục SFTP

UniLib không tự chạy máy chủ hay máy khách SFTP. Người vận hành cho phòng đào tạo đẩy tệp (SFTP của máy chủ, rsync...) vào `<SIS_DROP_DIR>/<mã ngắn của trường>/`; worker chỉ cần quyền đọc.

| Tệp | Nội dung |
|---|---|
| `people.csv` | Người học, cán bộ có thay đổi. Người không có trong tệp thì giữ nguyên |
| `people-full.csv` | Danh sách **đầy đủ**. Người không có trong tệp thì ngừng hoạt động |
| `sections.csv`, `enrolments.csv` | Như tệp 1 và 2 ở [mục 15.4](../15-hoc-lieu-hoc-phan.md#154-nguồn-dữ-liệu-csv-trước-api-sau) |

Worker xem 5 phút một lần, bỏ qua tệp vừa sửa trong 1 phút (có thể đang tải lên dở). Tốt nhất là tải lên tên tạm rồi đổi tên. UniLib không xoá, không di chuyển tệp.

## 5. Người học, cán bộ

Tối đa 60.000 dòng, 10 MB, quy ước chung như [mục 15.4](../15-hoc-lieu-hoc-phan.md#quy-ước-chung-của-tệp).

| Cột | Bắt buộc | Ý nghĩa |
|---|---|---|
| `ma_so` | Có | Mã sinh viên hoặc cán bộ, trùng mã trên WSO2 |
| `ho_ten` | Có | |
| `loai` | Có | `dai_hoc`, `sau_dai_hoc`, `giang_vien`, `can_bo`, `cuu_sinh_vien` |
| `khoa` | | Mã khoa |
| `email` | | Trống thì giữ email đang có |
| `trang_thai` | | `hoat_dong` (mặc định), `tam_dung`, `da_nghi`; nhận cả `dang_hoc`, `bao_luu`, `tot_nghiep`, `thoi_hoc`, `nghi_viec` |
| `tu_ngay`, `den_ngay` | | Thời gian học hoặc làm việc. Trống `den_ngay` là chưa biết |

- Một người có nhiều dòng (vừa là học viên vừa là trợ giảng) thì mỗi dòng là một tư cách. Còn một dòng đang hoạt động là người đó đang hoạt động. Có một dòng lỗi thì cả người đó giữ nguyên, chờ sửa.
- **Chỉ sửa hồ sơ `source = 'sis'`.** Hồ sơ thư viện tự tạo (`local`), từ nhân sự (`hr`) hay đã xoá danh tính thì bỏ qua, có cảnh báo.
- Danh sách đầy đủ chỉ khoá người Quản lý đào tạo **từng gửi** (`synced_at` có giá trị). Người quản trị do người vận hành thêm tay không bị khoá vì vắng mặt.
- **Không xoá ai.** Nghỉ thì `status = 'departed'` và tư cách kết thúc hôm nay; vẫn trả sách, trả phí được. Tư cách `guest` không bị đụng tới. Người đã nghỉ mà chưa có hồ sơ thì không tạo.
- Email đang thuộc hồ sơ khác thì không gán, có cảnh báo.
- **Cầu dao:** một lần định cho ngừng hoạt động quá 5% số người đang hoạt động (khi có từ 20 người) thì dừng, không ghi gì. Tải lên bằng tay thì phải tích ô xác nhận; từ thư mục thì chờ người có vai trò `sis_admin` bấm duyệt đúng bản tệp đó.
- Mỗi lần nhập là một giao dịch. Nhập lại cùng tệp không đổi gì.

## 6. `readinglist.updated`

`vn.edu.unilib.readinglist.updated.v1`, `subject: courses/<mã nội bộ>`, `data: { courseCode, instanceIds }`. `instanceIds` là các tài liệu **đã công bố** trong danh mục, dùng làm `uuid` ở giao diện DSpace. Phát khi nhập đề cương có thay đổi, khi thủ thư gắn hoặc gỡ biểu ghi, khi đối chiếu lại thấy thêm.

Cả hai sự kiện đều khai cho webhook.

## 7. Quyền và màn hình

Vai trò mới `sis_admin`, quản trị trường cấp. Tách khỏi `tenant_admin` vì khai một máy có `clearance:read` là cho hệ thống khác xem nợ của bạn đọc ([mục 9.5](../09-nhieu-truong.md#95-ai-quản-lý)).

| Màn hình | Việc |
|---|---|
| `/dao-tao` | Nhập tệp người học (xem trước rồi nhập), các lần đồng bộ gần đây, duyệt lần bị cầu dao chặn |
| `/dao-tao/ket-noi` | Khai hệ thống được hỏi không nợ, bật tắt, xoá, lần dùng gần nhất |

| Gọi | Việc |
|---|---|
| `POST /v1/sis/people/preview?complete=1` | Xem trước, không ghi gì |
| `POST /v1/sis/people?digest=&name=&complete=1&confirm=1` | Nhập đúng tệp đã xem |
| `GET /v1/sis/runs`, `POST /v1/sis/runs/:id/approve` | Các lần đồng bộ, duyệt |
| `GET`, `POST /v1/sis/clients`, `PUT`, `DELETE /v1/sis/clients/:id` | Hệ thống được hỏi không nợ |

Mọi thao tác ghi có nhật ký kiểm toán.

## 8. Dữ liệu

- `12-machine.sql`: `iam.machine_client`. Để riêng, vì T9 cũng dùng và phải đứng trước mọi module nghiệp vụ.
- `52-sis.sql`: `sis.run` (mỗi lần đồng bộ, giữ 90 ngày), `sis.clearance_state` (còn nợ hay không, để biết lúc nào chuyển).

## 9. Giả định, chờ nhà trường xác nhận

1. Phần mềm đào tạo lấy được token client credentials từ WSO2 của trường. Nếu không, phải thêm kiểu xác thực khác.
2. Tên cột, mã loại và mã trạng thái ở mục 5 là đề xuất.
3. Bảo lưu thì khoá tài khoản thư viện như nghỉ học, nhưng giữ tư cách.
4. Tốt nghiệp là ngừng hoạt động. Trường muốn cựu sinh viên vẫn dùng thư viện thì xuất thêm dòng `cuu_sinh_vien`.
5. Ngưỡng cầu dao 5%, theo [mục 4.4](../04-tich-hop.md#44-quản-lý-đào-tạo).

## 10. Vận hành

- Worker cần biến `SIS_DROP_DIR` và quyền đọc thư mục đó. Không đặt thì chỉ nhập bằng tay. API không cần biến này.
- Mỗi trường một thư mục con, chủ sở hữu là tài khoản SFTP của trường đó; tài khoản này không được thấy thư mục trường khác.
- Tệp là liên kết (symlink) bị từ chối: người đẩy tệp ghi được vào thư mục nên có thể trỏ sang tệp bí mật.

## 11. Đã làm

- Token máy ở `auth/`, API không nợ, màn hình khai hệ thống được hỏi.
- `clearance.changed`, `readinglist.updated`, khai cho webhook.
- Cổng `SisFeed`, bản đọc thư mục CSV, đồng bộ người học, lớp, danh sách lớp; cầu dao và duyệt; nhập tay người học.
- Bộ đọc CSV và `CourseSync` của học liệu dùng lại sau cổng này; bài thử cũ của học liệu giữ nguyên.
- Bài thử: `apps/api/test/machine.test.ts`, `apps/api/test/sis.test.ts`, `apps/admin/test/tinh-nang/dao-tao.mjs`. Trong bài thử, 60.000 người đọc, đối chiếu và ghi xong trong vài giây.

## 12. Chưa làm

- `ApiFeed`: chờ nhà trường cho tài liệu API của Quản lý đào tạo.
- Kiểm `requests_per_s` theo máy gọi. Endpoint chưa giới hạn tốc độ.
- Báo cho người có vai trò `sis_admin` khi một lần đồng bộ bị chặn; hiện phải mở màn hình mới thấy.

## 13. Chưa kiểm tra được

- Tệp xuất thật từ phần mềm Quản lý đào tạo, và phần mềm đó tự xin token `private_key_jwt`.
- Máy chủ SFTP thật.
