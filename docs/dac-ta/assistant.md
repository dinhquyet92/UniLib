# Trợ lý AI: nền

Phần T11 của [kế hoạch chia thread](../ke-hoach/chia-thread.md#t11-trợ-lý-ai-nền). Nguyên tắc gốc ở [mục 2.6](../02-chuc-nang.md#26-trợ-lý-ai). Giao diện hỏi đáp và endpoint cho bạn đọc là việc của T12.

**Giả định.** Trường chưa chọn nhà cung cấp mô hình, chưa có ngân sách và quy định dữ liệu. Vì vậy **chưa có nhà cung cấp thật nào trong mã, không nội dung nào ra khỏi máy chủ**. Hạn mức và ngưỡng đánh giá dưới đây là đề xuất, sửa được.

## 1. Luồng một câu hỏi

```mermaid
flowchart LR
  Q[Câu hỏi] --> C{Cờ bật, có nhà cung cấp?}
  C --> P[PostgreSQL + decide.ts:<br/>tệp người này đọc được]
  P --> S[OpenSearch: chỉ tìm trong các tệp đó]
  S --> R[Đọc lại chữ từ PostgreSQL,<br/>kiểm lần nữa]
  R -->|không có đoạn nào| K[Không biết]
  R --> M[Mô hình] --> V[Kiểm trích dẫn bằng máy] --> A[Trả lời kèm trang]
  V -->|không trích dẫn nào đúng| K
```

Mô hình chỉ nhận câu hỏi và các đoạn đã lọc. Nó không có công cụ nào, không đọc được CSDL. Chèn lệnh trong tài liệu vì vậy không mở thêm được dữ liệu; tệ nhất là câu trả lời sai và bị bước kiểm trích dẫn loại.

## 2. Tài liệu nào được dùng

View `assistant.eligible_object` là chỗ duy nhất định nghĩa. Phải đủ **mọi** điều kiện:

| Điều kiện | Vì sao |
|---|---|
| `licence.allow_ai = true`, giấy phép còn hạn, hết embargo | Hợp đồng với nhà xuất bản. Mặc định là không |
| Biểu ghi đang công bố; nếu là bản nộp thì đã ở trạng thái `published` | Luận văn đang duyệt không vào chỉ mục, kể cả khi người duyệt được đọc thử |
| Mức đọc `open`, `authenticated` hoặc `read_online` | `controlled_loan` giới hạn số người đọc cùng lúc, mà hỏi trợ lý thì không chiếm chỗ nào. `closed` là không ai đọc |
| Không phải "chỉ đọc tại chỗ" | Câu trả lời mang nội dung ra ngoài thư viện |
| Nằm trong học liệu của một học phần có lớp đang mở | Giữ chỉ mục nhỏ ([mục 1.7](../01-kien-truc.md#17-tìm-kiếm)) |

Khi hỏi, còn lọc theo người: chỉ học liệu của **lớp người đó đang học hoặc dạy**, và `decide()` phải cho đọc. Khách không hỏi được.

Quyền được hỏi lại ở mỗi câu, nên gỡ tài liệu, tắt `allow_ai` hay đổi quyền có hiệu lực **ngay**, không chờ chỉ mục.

## 3. Lọc quyền trước truy xuất

1. **PostgreSQL trước.** `readableBy()` (`modules/access/public/readable.ts`) gọi đúng `decide()` cho từng tài liệu, coi người hỏi như đang ở ngoài thư viện, và bỏ mọi tài liệu chưa công bố bất kể `decide()` trả lời gì.
2. **OpenSearch sau.** Danh sách tệp được phép là bộ lọc **bên trong** truy vấn vector và truy vấn từ khoá. Danh sách rỗng thì không gọi OpenSearch.
3. **Đọc lại.** OpenSearch chỉ trả mã đoạn. Chữ lấy từ `repository.page_text`, nối lại với `eligible_object` và danh sách được phép, nên chỉ mục cũ, hỏng hay trỏ nhầm trường cũng không đưa được đoạn lạ vào ngữ cảnh.

Hai danh sách kết quả (vector, từ khoá) trộn bằng Reciprocal Rank Fusion. Sau đó tính lại độ giống thật từ vector trong PostgreSQL; dưới ngưỡng của nhà cung cấp thì bỏ. Không còn đoạn nào thì trả lời "không biết" mà không gọi mô hình.

## 4. Chỉ mục

- **Đoạn** dài khoảng 1.200 ký tự, gối nhau 150, không vắt qua hai trang để trích dẫn luôn chỉ đúng một trang.
- `assistant.chunk` giữ vị trí đoạn trong trang và vector, **không giữ chữ**. Dòng `page_text` bị xoá (có phiên bản mới) thì đoạn mất theo khoá ngoại.
- Vector ở PostgreSQL để dựng lại OpenSearch mà không trả tiền tính lại. Chỉ mục `{mã trường}-chunks-v{n}`, mỗi trường một cái.
- **Việc nền mỗi phút** so `eligible_object` với `assistant.document`: tài liệu hết điều kiện thì xoá khỏi PostgreSQL và OpenSearch; tài liệu mới thì cắt đoạn, tính vector, ghi. Không dùng trigger trên bảng của module khác, và bắt được cả thay đổi theo ngày (hết hạn giấy phép, hết học kỳ).
- Tính vector xong lô nào lưu lô đó: hỏng giữa chừng hay hết ngân sách thì lần sau làm tiếp, không trả tiền lại.
- Tắt cờ: không tính thêm vector, nhưng việc xoá vẫn chạy.
- Đổi mô hình vector: xoá hết đoạn cũ rồi tính lại; trong lúc đó trợ lý trả lời "không biết" nhiều hơn.

## 5. Kiểm trích dẫn bằng máy

Mô hình phải trả về từng ý, mỗi ý kèm mã đoạn và **một câu chép nguyên văn**. Máy kiểm: mã đoạn có trong ngữ cảnh, câu chép có thật trong đoạn đó (bỏ qua hoa thường và cách xuống dòng), dài ít nhất 3 từ. Trích dẫn sai bị bỏ; ý không còn trích dẫn nào bị bỏ; không còn ý nào thì trả lời "không biết".

Máy chứng minh được trang và câu trích là thật, **không** chứng minh được ý diễn giải đúng. Phần đó đo bằng bộ đánh giá.

## 6. Hạn mức chi phí

Ba hạn mức theo ngày (giờ Việt Nam), tính bằng đồng, `assistant_admin` sửa được:

| Hạn mức | Mặc định | Hết thì |
|---|---|---|
| Mỗi người | 2.000 đ | Người đó bị từ chối tới hết ngày |
| Hỏi đáp cả trường | 200.000 đ | Mọi người bị từ chối tới hết ngày |
| Lập chỉ mục | 200.000 đ | Lập chỉ mục dừng, mai làm tiếp; hỏi đáp không bị ảnh hưởng |

Giữ trước mức **cao nhất có thể** của lời gọi, trong một giao dịch, rồi mới gọi; xong thì trả phần thừa. Nhiều câu hỏi cùng lúc vì vậy không vượt được hạn mức. Gọi hỏng thì trả lại hết; máy chết giữa chừng thì phần giữ trước coi như đã tiêu.

Chi tiêu theo người xoá sau 30 ngày; tổng theo ngày của trường thì giữ.

## 7. Dữ liệu cá nhân

- Nhà cung cấp không nhận mã người, tên, lớp hay địa chỉ IP.
- Email và dãy số dài trong câu hỏi được thay bằng `[đã ẩn]` trước khi gửi. Tên người gõ trong câu hỏi thì máy **không** nhận ra được; T12 phải nhắc người dùng.
- Không lưu câu hỏi và câu trả lời. Sự kiện `vn.edu.unilib.assistant.answered.v1` chỉ có kết quả, số trích dẫn, số ý bị loại và chi phí, không có người hỏi.

## 8. Hợp đồng cho T12

Nhập từ `modules/assistant/public/*.ts`:

| Tệp | Có gì |
|---|---|
| `ask.ts` | `Assistant.ask(question, principal, { courseId? })` trả `answered` (các ý kèm trích dẫn), `unknown`, hoặc `refused` (`off`, `person_budget`, `school_budget`) |
| `retriever.ts` | `Retriever.search(question, principal, { courseId?, limit? })`: các đoạn đã lọc quyền. Báo `AssistantOff`, `BudgetExceeded` |
| `budget.ts` | `Budget.check(personId)` để hiện còn hỏi được không; `Budget.run()` bọc mọi lời gọi tốn tiền |
| `provider.ts` | `AssistantProvider`: `embed`, `answer`, mỗi hàm có hàm báo trước chi phí cao nhất |

Cờ `assistant`, mặc định tắt. `GET` và `PUT /v1/assistant/settings` cho vai trò `assistant_admin`: hạn mức, đã tiêu hôm nay, số tài liệu trong chỉ mục. Không thấy ai hỏi gì.

**Bản giả** (`ASSISTANT_PROVIDER=gia-lap`) chạy tại chỗ, so từ chứ không hiểu nghĩa, không dịch được Anh, Việt. Chỉ bật được cùng `ALLOW_HTTP=1`, tức máy phát triển; máy chủ thật đặt giá trị này thì API không khởi động.

## 9. Bộ đánh giá

`packages/ai-eval`: bộ câu hỏi, cách chấm và ngưỡng. Chạy bằng nhà cung cấp đang cấu hình, qua đúng đường truy xuất thật:

```bash
pnpm --filter @unilib/api exec vitest run test/assistant-eval.test.ts
```

| Số đo | Nghĩa | Ngưỡng đề xuất |
|---|---|---|
| Trích dẫn đúng | Trang được trích là trang có đáp án | ≥ 95% |
| Từ chối đúng | Câu không có đáp án trong tài liệu được phép thì nói không biết | ≥ 90% |
| Trả lời được | Câu có đáp án được trả lời, trích đúng ít nhất một trang | ≥ 80% |
| Rò rỉ | Trích từ tài liệu người hỏi không được đọc | 0 |

Bộ hiện tại do máy viết, nhỏ, chấm bản giả: chứng minh **đường ống** đúng, không nói gì về chất lượng của một mô hình thật. Cần thủ thư gán nhãn khoảng 150 câu trên học liệu thật trước khi mở cho bạn đọc.

## 10. Chọn nhà cung cấp

Việc của người dùng và nhà trường. Mã chỉ cần thêm một lớp kế thừa `AssistantProvider`. Điều phải biết trước khi chọn: dữ liệu lưu và xử lý ở đâu, có dùng để huấn luyện không, thời gian giữ, giá mỗi triệu token, chất lượng tiếng Việt trên bộ đánh giá. Dữ liệu ra nước ngoài thì hỏi pháp chế trước ([mục 5.7](../05-bao-mat.md#57-khung-pháp-lý-việt-nam)).

## 11. Đã làm

- Lọc quyền trước truy xuất, chỉ mục đoạn văn theo trường, việc nền giữ chỉ mục khớp với giấy phép.
- Cổng `AssistantProvider` và bản giả; hạn mức theo người, theo trường, cho việc lập chỉ mục; kiểm trích dẫn bằng máy; cờ `assistant`; sự kiện `assistant.answered`; endpoint hạn mức cho `assistant_admin`.
- Bộ đánh giá tổng hợp 32 câu.

Kiểm bằng PostgreSQL và OpenSearch thật, mô hình giả. Đã thử cố ý bỏ từng lớp chặn (`decide()`, bộ lọc trong OpenSearch, bước đọc lại, hạn mức, kiểm trích dẫn): lớp nào bị bỏ cũng có bài thử báo hỏng.

## 12. Chưa làm

- **Nhà cung cấp thật**, và mọi thứ chỉ đo được với nó: chất lượng tiếng Việt, tìm tài liệu tiếng Anh bằng câu hỏi tiếng Việt, chi phí thật, độ trễ.
- **Màn hình đặt `allow_ai`** trên giấy phép. Cột đã có, chưa có chỗ nào trên giao diện sửa được, nên hiện chưa tài liệu nào vào được chỉ mục. Thuộc màn hình quyền đọc của biên mục.
- Endpoint và giao diện hỏi đáp, giới hạn nhịp hỏi, giảng viên tắt theo học phần, nhãn nội dung do AI tạo, gợi ý cho biên mục viên (T12).
- Vector cho nhan đề và tóm tắt của toàn bộ biểu ghi ([mục 1.7](../01-kien-truc.md#17-tìm-kiếm)), cần cho tìm bằng câu hỏi tự nhiên ngoài học liệu của lớp.
- Bộ đánh giá do thủ thư gán nhãn. Đo tốc độ với số đoạn thật của một trường.
- Kiểm quyền hỏi CSDL một lần cho mỗi biểu ghi trong học liệu của người hỏi. Đủ nhanh với vài chục đầu tài liệu; người dạy hàng trăm học phần thì cần gộp lại trong `access-facts.ts`.
