# 4. Tích hợp

Hệ sinh thái cần nối là các phần mềm quản lý của trường, trước hết là **Quản lý đào tạo**, sau đó là LMS. Nguyên tắc: **dùng chuẩn quốc tế ở biên, adapter ở giữa, mô hình riêng ở trong**. Đổi LMS hay
phần mềm đào tạo chỉ thay một adapter.

## 4.1. Bản đồ tích hợp

| Hệ thống | Chuẩn / cách nối | Chiều | GĐ |
|---|---|---|---|
| **WSO2 Identity Server** (SSO của trường) | OpenID Connect | Vào | 1 |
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

## 4.2. Đăng nhập một lần với WSO2

Trường đầu tiên dùng **WSO2 Identity Server** làm đăng nhập chung. UniLib nối thẳng vào đó bằng OpenID Connect, không dựng thêm máy chủ định danh nào. Mỗi trường khai báo nhà cung cấp OIDC của mình
([mục 9.3](09-nhieu-truong.md#93-tách-những-gì)); trường khác dùng sản phẩm khác cũng được, miễn đúng chuẩn.

```mermaid
flowchart LR
  src[Nguồn tài khoản<br/>của trường] --> wso2[WSO2 Identity Server]
  wso2 -- OIDC --> lms[LMS]
  wso2 -- OIDC --> web[UniLib web]
  wso2 -- OIDC --> admin[UniLib admin]
  sis[Quản lý đào tạo] -- vai trò, lớp học --> core[UniLib lõi]
  web --> core
  admin --> core
```

| Cần cấu hình trên WSO2 | Giá trị |
|---|---|
| Ứng dụng | Hai ứng dụng OIDC riêng: `unilib-web` và `unilib-admin`, loại có máy chủ (confidential client) |
| Luồng | Authorization Code + PKCE; địa chỉ quay về khai báo chính xác. WSO2 chỉ nhận nhiều địa chỉ qua `regexp=(...)`, nên phải thoát dấu chấm: `lib\.truong\.edu\.vn` |
| `sub` | Giữ mặc định là mã người dùng (user ID). Không đổi sang email hay tên đăng nhập, vì các giá trị này có thể thay đổi [1] |
| Thuộc tính chia sẻ | Họ tên, email và **mã sinh viên / mã cán bộ**. Mặc định WSO2 chỉ trả `sub`, phải bật từng thuộc tính [1] |
| Back-channel logout | `https://lib.truong.edu.vn/api/auth/backchannel-logout` và địa chỉ tương ứng của `admin`. WSO2 phải gọi tới được [2] |
| Xác thực `unilib-admin` | Bắt buộc bước hai bằng passkey hoặc TOTP, qua conditional authentication [3] |

**Nối tài khoản.** Lần đăng nhập đầu, UniLib tìm người theo **mã sinh viên/cán bộ** trong dữ liệu đã đồng bộ từ Quản lý đào tạo, rồi ghi `sub` vào `iam.person.idp_subject`. Từ đó chỉ dùng `sub`.

- **Phải chặn việc tự sửa mã sinh viên trước khi chạy thật.** Trên WSO2 7.1 cài mặc định, bất kỳ ai cũng đổi được mã của mình qua `/scim2/Me` và mã mới vào thẳng token, đủ để chiếm hồ sơ của người chưa đăng nhập lần nào.
  Đặt thuộc tính thành `readOnly` **không** chặn được. Hai cách đã thử và chặn được, chọn một:
  1. Nếu tên đăng nhập chính là mã sinh viên/cán bộ thì dùng luôn tên đăng nhập (`code_claim`), vì WSO2 không cho tự đổi. Nên chọn cách này.
  2. Khoá quyền ghi `/scim2/Me` trong `deployment.toml`. Đổi lại, người dùng không tự sửa được hồ sơ (số điện thoại, email) trên WSO2 nữa.

     ```toml
     [[resource.access_control]]
     context = "(.*)/scim2/Me"
     secure = "true"
     http_method = "PUT, PATCH, DELETE"
     permissions = ["/permission/admin/manage/identity/usermgt/update"]
     scopes = ["internal_user_mgt_update"]
     ```
- Không tự nối theo email.
- Không tìm thấy mã, hoặc mã đã thuộc về tài khoản khác: vẫn cho vào với quyền khách và ghi vào nhật ký, không tự tạo hồ sơ sinh viên. Thủ thư xử lý ở màn hình "Tài khoản chưa khớp" ([mục 18.3](18-viec-nho-con-no.md#183-tài-khoản-chưa-khớp-mã-sinh-viên)).

**Ai quyết định gì.** WSO2 nói "bạn là ai". UniLib tự quyết "bạn được làm gì" từ dữ liệu đào tạo và phân quyền của mình; không đưa quyền nghiệp vụ vào token.

**Phần quản trị.** Vì phiên WSO2 dùng chung, thủ thư đã đăng nhập LMS sẽ vào thẳng cổng bạn đọc, nhưng `unilib-admin` phải đòi bước hai. UniLib kiểm `acr`/`amr` trong token và từ chối nếu thiếu,
không chỉ dựa vào cấu hình phía WSO2.

**Thu hồi quyền.** Đăng xuất ở một nơi thì UniLib kết thúc phiên qua back-channel logout, quan trọng với máy dùng chung trong phòng đọc. Token có hạn 5 phút nên tài khoản bị khoá mất quyền chậm nhất sau chừng đó.

**Đã thử với WSO2 Identity Server 7.1.0 thật** (bản Docker, cấu hình bằng [`wso2-dev.mjs`](../scripts/wso2-dev.mjs)), đăng nhập bằng trình duyệt qua cổng web:

| Câu hỏi | Kết quả |
|---|---|
| Khoá tài khoản thì làm mới token có bị từ chối không | Có. Phiên UniLib mất ở lần làm mới kế tiếp, tức chậm nhất 5 phút |
| `prompt=login` và `max_age` có được tôn trọng không | Có, đều bắt đăng nhập lại. Chưa xem token có kèm `auth_time` khi xin `max_age` không, phải biết trước khi làm phần xác thực lại của ứng dụng quản trị |
| Kết thúc phiên phía WSO2 có đẩy sang UniLib không | Có, phiên UniLib mất trong vài giây |
| Refresh token | Đổi mới sau mỗi lần dùng, token cũ bị từ chối ngay. UniLib cho một yêu cầu làm mới, các yêu cầu cùng lúc chờ |
| `amr` | Ghi tên bộ xác thực, ví dụ `BasicAuthenticator`. Giá trị của bước hai chưa thử |
| Client id có dấu `_` | WSO2 từ chối nếu gửi bí mật bằng header Basic đúng chuẩn, nên UniLib gửi trong thân yêu cầu |

Bản WSO2 của trường có thể khác phiên bản và cấu hình, nên vẫn phải chạy lại các bước này trên môi trường thử của trường.

### Khai báo cho một trường

Dòng `oidc` trong `tenancy.integration`:

| Khoá trong `config` | Ý nghĩa |
|---|---|
| `issuer`, `web_client_id`, `admin_client_id` | Máy chủ định danh và hai ứng dụng của trường. Token không đúng cả hai đều bị từ chối |
| `code_claim` | Claim trong ID token chứa mã sinh viên/cán bộ, trùng `iam.person.external_id` |
| `scope` | Mặc định `openid profile email`; thêm scope chứa `code_claim` nếu cần |
| `second_factors` | Giá trị `amr` được coi là bước hai, cho phần quản trị. Để trống thì ứng dụng thủ thư không cho đăng nhập. Chưa đối chiếu giá trị thật với WSO2, phải xem trong ID token lúc cài |

Client secret không nằm trong CSDL. Kho bí mật ghi ra tệp `<SECRETS_DIR>/<mã trường>/oidc-web` trên máy chạy cổng web, và `oidc-admin` trên máy chạy ứng dụng thủ thư. Tên miền của ứng dụng thủ thư là một dòng `app = 'admin'` trong `tenancy.domain`.

Dòng `sru` khai các thư viện để lấy biểu ghi theo ISBN, tối đa 5, hỏi cùng lúc:

```json
{"servers": [{"name": "Tên hiện cho thủ thư", "url": "https://sru.example/catalog",
              "isbn_index": "bath.isbn", "record_schema": "marcxml", "allow_private": false}]}
```

Chỉ HTTPS, không đi theo chuyển hướng, có hạn thời gian và dung lượng. Địa chỉ IP được kiểm ngay trong lần phân giải DNS của chính kết nối đó nên đổi DNS giữa chừng không lách được. `allow_private` chỉ bật cho máy chủ trong mạng trường.
Mới thử với máy chủ giả, **chưa thử với máy chủ SRU thật nào**.

Nguồn: [1] [thuộc tính cho ứng dụng OIDC](https://is.docs.wso2.com/en/7.0.0/guides/authentication/user-attributes/enable-attributes-for-oidc-app/), [2] [back-channel logout](https://is.docs.wso2.com/en/7.1.0/guides/authentication/oidc/add-back-channel-logout/),
[3] [MFA theo vai trò](https://is.docs.wso2.com/en/7.0.0/guides/authentication/conditional-auth/role-based-template/), [ACR](https://is.docs.wso2.com/en/7.0.0/guides/authentication/conditional-auth/acr-based-adaptive-auth/).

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
| Cách định danh người dùng theo mã sinh viên/cán bộ | **CSDL**. Dù cùng PostgreSQL, UniLib không đọc thẳng bảng của Quản lý đào tạo: mỗi lần bên kia đổi cấu trúc là bên này hỏng |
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
| `submission.public_period_met` | Hệ thống đào tạo (đủ thời gian công khai toàn văn) |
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
| WSO2 | Phiên đang mở tiếp tục tới khi token cần làm mới; tìm kiếm và tài liệu mở vẫn chạy; quầy dùng chế độ ngoại tuyến |
| OpenSearch | Tìm theo nhan đề, tác giả, ISBN trên PostgreSQL, không có bộ lọc, giới hạn số câu cùng lúc |
| Nhà cung cấp AI | Tắt trợ lý; tìm kiếm quay về từ khoá |
| Tài chính | Ghi nợ bình thường, đẩy lại sau |

Mọi lệnh gọi ra ngoài có timeout, giới hạn số lần thử lại và ngắt mạch.

## 4.8. Mở rộng không sửa lõi

Theo thứ tự ưu tiên: **cấu hình** (luật mượn, quy trình duyệt, loại tài liệu) → **webhook + API** (ứng dụng do khoa tự viết) → **adapter** (cài đặt một port có sẵn) →
**module mới** trong lõi. Không nạp plugin tuỳ ý vào tiến trình API: một plugin lỗi sẽ kéo sập mọi thứ và có toàn quyền trên dữ liệu.
