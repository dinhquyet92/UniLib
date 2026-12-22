# 4. Tích hợp

Hệ sinh thái cần nối là các phần mềm quản lý của trường, trước hết là **Quản lý đào tạo**, sau đó là LMS. Nguyên tắc: **dùng chuẩn quốc tế ở biên, adapter ở giữa, mô hình riêng ở trong**. Đổi LMS hay
phần mềm đào tạo chỉ thay một adapter.

## 4.1. Bản đồ tích hợp

| Hệ thống | Chuẩn / cách nối | Chiều | GĐ |
|---|---|---|---|
| SSO của trường | OpenID Connect; SAML 2.0 qua môi giới | Vào | 1 |
| **LMS của trường** | **REST tương thích DSpace 7+**, dự phòng OAI-PMH ([tài liệu 8](08-tuong-thich-dspace.md)) | Ra | 1 |
| LMS khác, nếu có sau này | LTI 1.3 Advantage | Hai chiều | 4 |
| **Quản lý đào tạo** | **REST API + webhook trực tiếp**; dự phòng bằng OneRoster 1.2 hoặc tệp | Vào, và trả "không nợ" | 1–2 |
| Nhân sự | SCIM hoặc adapter như trên | Vào | 1 |
| Tài chính, thanh toán | API + webhook có đối soát | Hai chiều | 2 |
| Thiết bị RFID, trạm tự mượn | SIP2, NCIP | Hai chiều | 2 |
| Thư viện khác | OAI-PMH, Z39.50/SRU | Hai chiều | 1–2 |
| Google Scholar, OpenAIRE, CORE | Thẻ meta, OAI-PMH | Ra | 1 |
| Nhà xuất bản | OpenURL, KBART, COUNTER 5.1 (SUSHI) | Vào | 3 |
| Đọc CSDL mua từ ngoài trường | OpenAthens hoặc EZproxy; SAML nếu nhà cung cấp hỗ trợ | Ra | 1 |
| ORCID, DataCite, Crossref, OpenAlex | REST API | Hai chiều | 1–3 |
| Kiểm tra trùng lặp, OJS | API nhà cung cấp, OAI-PMH | Hai chiều | 2–3 |

## 4.2. Đăng nhập một lần

```mermaid
flowchart LR
  entra[Entra ID / Google Workspace] --> kc
  ldap[LDAP / AD] --> kc
  fed[Liên đoàn SAML<br/>eduGAIN] --> kc
  kc[Máy chủ SSO của trường<br/>WSO2 hoặc Keycloak] -- OIDC --> unilib[UniLib]
  kc -- OIDC / SAML --> other[LMS, Quản lý đào tạo]
```

- UniLib chỉ biết một nhà cung cấp OIDC. LMS đã hỗ trợ WSO2 qua OpenID Connect (thử với WSO2 Identity Server 7.1). Nếu trường bật WSO2 khi chạy thật thì UniLib **dùng luôn, không dựng Keycloak**. Nhà trường cần chốt điểm này trước khi làm phần đăng nhập.
- LMS và UniLib phải chung một máy chủ SSO thì sinh viên mới không phải đăng nhập hai lần.
- MFA bắt buộc cho thủ thư và quản trị, ưu tiên passkey.
- SSO nói "bạn là ai". UniLib tự quyết "bạn được làm gì" từ dữ liệu đào tạo và phân quyền của mình; không nhét quyền nghiệp vụ vào token.
- Khoá người dùng ở nguồn có hiệu lực trong 5 phút nhờ back-channel logout và token ngắn hạn.

## 4.3. LMS

**Đường chính: giao diện tương thích DSpace.** LMS của trường đã viết sẵn phần này. Giảng viên tìm tài liệu UniLib ngay trong LMS và gắn vào bài; sinh viên bấm vào thì mở trên UniLib, nơi quyền đọc
được xét. Chi tiết, ánh xạ dữ liệu và các câu hỏi còn mở nằm ở [tài liệu 8](08-tuong-thich-dspace.md).

**LTI 1.3: để sau.** Giao diện DSpace chỉ đọc và không biết sinh viên đang ở lớp nào. Chỉ cần thêm LTI khi có một trong các nhu cầu sau:

| Nhu cầu | Dịch vụ LTI |
|---|---|
| Nhúng cả danh mục học liệu theo tuần vào khoá học | Resource Link, Deep Linking 2.0 |
| Ghi nhận hoàn thành bài đọc vào bảng điểm | Assignment and Grade Services 2.0 |
| Trường dùng thêm LMS thương mại hoặc Moodle, Canvas | Cả bộ LTI Advantage |

Quyền theo lớp hiện không cần LTI: UniLib biết danh tính từ SSO và lớp học từ Quản lý đào tạo. Cột `course.section.lti_context` đã để sẵn cho lúc đó. Khi làm, không tự nối tài khoản theo email nếu LMS cho
người dùng tự sửa email, vì đó là lỗ hổng chiếm tài khoản.

## 4.4. Quản lý đào tạo

Hệ thống đào tạo là **nguồn chuẩn** cho người học, lớp, đăng ký học. UniLib không sửa các dữ liệu này.

```ts
export interface StudentInformationPort {
  /** Thay đổi kể từ con trỏ; con trỏ rỗng = tải toàn bộ. */
  fetchPeople(cursor?: string): AsyncIterable<PersonChange>;
  fetchSections(term: string): AsyncIterable<SectionChange>;
  fetchEnrolments(term: string): AsyncIterable<EnrolmentChange>;
  /** Cho hệ thống đào tạo biết tình trạng nợ sách, nợ phí. */
  publishClearance(status: ClearanceStatus): Promise<void>;
}
```

Adapter chính là `TrainingSystemRestAdapter`, gọi API của phần mềm Quản lý đào tạo. Hai bên cùng nền tảng NestJS nên dùng chung được nhiều thứ:

| Dùng chung | Không dùng chung |
|---|---|
| Máy chủ SSO | **CSDL**. Dù cùng PostgreSQL, UniLib không đọc thẳng bảng của Quản lý đào tạo: mỗi lần bên kia đổi cấu trúc là bên này hỏng |
| Hợp đồng OpenAPI, kiểu TypeScript sinh tự động từ đó | Module nghiệp vụ, entity ORM |
| Quy ước lỗi, chữ ký webhook, `traceId` | Lịch phát hành |

API cần từ Quản lý đào tạo (đề xuất để hai nhóm thống nhất ở giai đoạn 0):

| Endpoint | Nội dung |
|---|---|
| `GET /people?updatedSince=&cursor=` | Mã, họ tên, email, loại, khoa, trạng thái, ngày hiệu lực |
| `GET /sections?term=` | Lớp học phần, học phần, giảng viên, học kỳ |
| `GET /enrolments?term=&cursor=` | Người học – lớp học phần, trạng thái |
| `GET /programmes/{id}/courses` | Chương trình đào tạo, phục vụ báo cáo độ phủ học liệu |
| Webhook `person.updated`, `enrolment.updated` | Chỉ gửi mã; UniLib gọi API lấy chi tiết |

Nếu API chưa sẵn sàng, dùng tạm `CsvSftpAdapter` để không chặn tiến độ. `OneRosterAdapter` chỉ viết khi có hệ thống khác cần tới.

- **Lịch**: toàn bộ mỗi đêm, thay đổi mỗi 15 phút trong tuần đăng ký học; nhận webhook nếu nguồn hỗ trợ.
- **Cầu dao an toàn**: nếu một lần đồng bộ định khoá hơn 5% người dùng, dừng và báo động. Lỗi nguồn trả về danh sách rỗng là sự cố phổ biến nhất của loại
  tích hợp này, và hậu quả là khoá cả trường.
- **Không xoá**, chỉ đặt ngày kết thúc cho `affiliation`.
- **Xác nhận không nợ**: hệ thống đào tạo gọi `GET /v1/patrons/{studentCode}/clearance`, trả về trạng thái và số khoản nợ, **không trả tên sách**.

## 4.5. API công khai

REST + OpenAPI 3.1, sinh từ code NestJS, có SDK TypeScript. Chưa dùng GraphQL: bộ client còn ít và phân quyền theo trường dữ liệu sẽ phức tạp hơn lợi ích.

| Quy ước | Chi tiết |
|---|---|
| Phiên bản | `/v1/`; thay đổi phá vỡ tương thích thì ra `/v2/`, giữ bản cũ ít nhất 12 tháng, có header `Deprecation` và `Sunset` |
| Xác thực máy–máy | OAuth 2.0 client credentials, `private_key_jwt`; scope hẹp như `clearance:read` |
| Lỗi | `application/problem+json` (RFC 9457), có `code` ổn định và `traceId` |
| Phân trang | Con trỏ, không dùng `offset` |
| Ghi an toàn | Header `Idempotency-Key`. Cùng khoá, cùng nội dung: trả kết quả cũ. Cùng khoá, khác nội dung: 422 |
| Sửa đồng thời | `ETag` + `If-Match`, lệch phiên bản trả 412 |
| Hạn mức | Theo client; trả 429 kèm `Retry-After` |

Nhóm tài nguyên chính: `/instances`, `/search`, `/digital-objects`, `/reading-sessions`, `/loans`, `/holds`, `/reading-lists`, `/submissions`, `/bookings`,
`/patrons/{code}/clearance`, `/webhooks`.

## 4.6. Sự kiện và webhook

Định dạng CloudEvents 1.0:

```json
{
  "specversion": "1.0",
  "id": "019b45c2-7f10-7c3e-9a51-2f6f0f4f8a11",
  "type": "vn.edu.unilib.loan.overdue.v1",
  "source": "/unilib/circulation",
  "subject": "loans/019b45c2-11aa-7d20-8d0e-6a1b1c9e0f42",
  "time": "2026-12-22T09:00:00+07:00",
  "datacontenttype": "application/json",
  "data": { "personCode": "20210001", "dueAt": "2026-12-20T23:59:59+07:00", "daysOverdue": 2 }
}
```

| Sự kiện | Bên quan tâm |
|---|---|
| `instance.published` / `updated` / `withdrawn` | Chỉ mục, trang web, thư viện liên kết |
| `loan.created` / `returned` / `overdue` | Thông báo, thống kê |
| `clearance.changed` | Hệ thống đào tạo |
| `submission.approved` | Hệ thống đào tạo (điều kiện tốt nghiệp) |
| `readinglist.updated` | LMS |
| `fee.assessed` / `settled` | Tài chính |

- Webhook ký HMAC-SHA256 trên `timestamp.body`; bên nhận từ chối nếu lệch quá 5 phút. Có hai khoá cùng hiệu lực để xoay khoá.
- Thử lại với khoảng cách tăng dần trong 24 giờ, sau đó vào hàng đợi lỗi; giao diện quản trị cho phát lại.
- Giao **ít nhất một lần, không bảo đảm thứ tự**: bên nhận khử trùng theo `id` và so `time`.
- Payload không chứa tên sách người dùng mượn. Bên cần chi tiết phải gọi API bằng quyền của mình.
- Địa chỉ webhook được kiểm tra chống SSRF: chỉ HTTPS, chặn dải IP nội bộ sau khi phân giải DNS, trừ các máy chủ của trường đã khai báo.

## 4.7. Khi hệ thống ngoài hỏng

| Hỏng | UniLib vẫn làm được |
|---|---|
| Quản lý đào tạo | Mọi thứ, dùng dữ liệu đồng bộ gần nhất |
| LMS | Vào thẳng cổng thư viện |
| Máy chủ SSO | Phiên đang mở tiếp tục; tìm kiếm và tài liệu mở vẫn chạy; quầy dùng chế độ ngoại tuyến |
| OpenSearch | Tìm theo nhan đề, tác giả, ISBN trên PostgreSQL |
| Nhà cung cấp AI | Tắt trợ lý; tìm kiếm quay về từ khoá |
| Tài chính | Ghi nợ bình thường, đẩy lại sau |

Mọi lệnh gọi ra ngoài có timeout, giới hạn số lần thử lại và ngắt mạch.

## 4.8. Mở rộng không sửa lõi

Theo thứ tự ưu tiên: **cấu hình** (luật mượn, quy trình duyệt, loại tài liệu) → **webhook + API** (ứng dụng do khoa tự viết) → **adapter** (cài đặt một port có sẵn) →
**module mới** trong lõi. Không nạp plugin tuỳ ý vào tiến trình API: một plugin lỗi sẽ kéo sập mọi thứ và có toàn quyền trên dữ liệu.
