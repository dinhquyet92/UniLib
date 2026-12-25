# Trợ lý AI: ứng dụng

Phần T12 của [kế hoạch chia thread](../ke-hoach/chia-thread.md#t12-trợ-lý-ai-ứng-dụng), làm trên [nền trợ lý AI](assistant.md). Cờ `assistant` vẫn mặc định tắt và chưa có nhà cung cấp mô hình thật.

## 1. Ai làm được gì

| Người | Làm được | Ở đâu |
|---|---|---|
| Thành viên trường | Hỏi trên học liệu của lớp mình; tìm tài liệu bằng câu hỏi | Cổng bạn đọc, `/tro-ly` |
| Giảng viên của học phần | Tắt, bật hỏi đáp AI cho học phần mình dạy | Cùng trang đó |
| Biên mục viên | Xin gợi ý đề mục, từ khoá, tóm tắt; chọn rồi mới ghi | Ứng dụng quản trị, `/tro-ly-bien-muc` |
| Biên mục viên toàn trường | Đặt `licence.allow_ai` ở quyền đọc của tài liệu số | Trang sửa biểu ghi |

Khách không dùng được.

## 2. Endpoint

| Endpoint | Vai trò | Trả về |
|---|---|---|
| `GET /v1/assistant/me` | thành viên | `enabled`, `budget`, `courses[]` (`teaching`, `off`) |
| `POST /v1/assistant/ask` `{question, courseId?}` | thành viên | `answered` (ý kèm trích dẫn trang), `unknown`, `refused` (`off`, `person_budget`, `school_budget`, `course_off`) |
| `POST /v1/assistant/find` `{question}` | thành viên | `found` (`queries`, `results[]` kèm `reason`, `quote`), `unknown`, `refused` |
| `PUT /v1/assistant/courses/:id` `{enabled}` | giảng viên của học phần | `{id, off}` |
| `POST /v1/assistant/cataloging/suggest` | `cataloger` | `suggested` (`subjects`, `keywords`, `abstract`, `basedOn`, `pages`), `unknown`, `refused` |

Mỗi người tối đa 10 lượt một phút (429), đếm trong bộ nhớ từng máy chủ API. Trần thật vẫn là hạn mức chi phí.

## 3. Tìm tài liệu bằng câu hỏi

1. Mô hình đổi câu hỏi thành vài cụm từ khoá, tiếng Việt và tiếng Anh (`plan`).
2. Mỗi cụm, và chính câu hỏi, được tìm bằng **tìm kiếm sẵn có** (`SearchService.find`, không ghi nhật ký tìm kiếm). Trộn các danh sách bằng Reciprocal Rank Fusion.
3. Đọc lại 8 biểu ghi đang công bố từ PostgreSQL.
4. Mô hình nhận nhan đề, tác giả, tóm tắt của 8 biểu ghi đó và nói vì sao phù hợp (`recommend`). Lý do nào không kèm câu chép đúng từ biểu ghi thì bỏ; biểu ghi vẫn hiện, không có lời giải thích.

Chỉ siêu dữ liệu công khai được gửi đi. Tìm tài liệu tiếng Anh bằng câu hỏi tiếng Việt dựa vào bước 1. Cách này không cần thêm chỉ mục; chỉ mục vector cho toàn bộ biểu ghi ([mục 1.7](../01-kien-truc.md#17-tìm-kiếm)) làm sau nếu đo thấy tìm sót.

## 4. Hỏi đáp và tắt theo học phần

Hỏi đáp đi qua `Assistant.ask` (lọc quyền trước truy xuất, kiểm trích dẫn). Bảng `assistant.course_off` ghi học phần đã tắt; `Retriever` bỏ học liệu của các học phần đó ngay câu hỏi kế tiếp. Tài liệu vẫn hỏi được từ học phần khác chưa tắt. Giảng viên của một lớp tắt là tắt cho cả học phần. Mỗi lần tắt, bật có trong nhật ký. Chỉ mục giữ nguyên để bật lại không tốn tiền tính lại.

## 5. Gợi ý cho biên mục viên

- Gửi nhan đề, tóm tắt đang có. Thêm chữ tối đa 8 trang đầu **chỉ khi** tài liệu thoả view `assistant.licensed_object` (giấy phép cho AI, còn hạn, hết embargo, mức đọc phù hợp, không phải bản nộp đang duyệt). Email và dãy số dài bị che.
- Cụm trùng với đề mục đã có trong danh mục xếp vào "Đề mục", còn lại là "Từ khoá mới". Cả hai khi nhận đều vào ô Chủ đề.
- **Không tự ghi gì.** Biên mục viên đánh dấu mục muốn nhận rồi bấm ghi; việc ghi đi qua API biên mục sẵn có, có kiểm phiên bản và nhật ký.

## 6. Quyền cho AI của tài liệu số

`PolicySettings` thêm `allowAi` (mặc định không). Màn hình quyền đọc có ô "Giấy phép cho phép dùng cho trợ lý AI". `access/decide.ts` không đổi. Mức "giới hạn số người đọc", "chỉ đọc tại chỗ" hay "không ai đọc" thì có đánh dấu cũng không vào chỉ mục.

## 7. Nhãn và dữ liệu cá nhân

- Câu trả lời, lời giải thích và gợi ý đều có nhãn "do AI tạo, hãy kiểm tra lại".
- Trang hỏi nhắc không gõ tên, mã số vào câu hỏi: máy chỉ che được email và dãy số dài.
- Không lưu câu hỏi, câu trả lời. Lượt hỏi và tìm đếm ẩn danh bằng `Analytics.record('assistant.question')`.
- Nội dung biên mục viên đã duyệt là dữ liệu danh mục bình thường, không gắn nhãn AI trên trang công khai.

## 8. Cổng nhà cung cấp: phần thêm

`AssistantProvider` thêm `plan`, `recommend`, `suggest`, mỗi hàm có `...Ceiling`. Bản giả làm theo luật cố định (bảng dịch vài từ, chép câu khớp), chỉ để thử đường ống.

## 9. Đã làm

- Các endpoint ở mục 2, trang `/tro-ly`, trang `/tro-ly-bien-muc`, ô "cho trợ lý AI dùng" ở màn hình quyền đọc (cả màn hình duyệt luận văn, vì dùng chung biểu mẫu).
- Bài thử API `apps/api/test/assistant-app.test.ts`. Bài thử trình duyệt `apps/admin/test/tinh-nang/tro-ly-bien-muc.mjs`: mặc định chỉ kiểm lúc chưa bật và ô cho AI; trọn luồng với bản giả thì chạy

```bash
ALLOW_HTTP=1 ASSISTANT_PROVIDER=gia-lap scripts/thu-chay.sh
```

## 10. Chưa làm

- **Chưa thử với mô hình thật.** Chất lượng câu trả lời, lời giải thích, gợi ý, và việc tìm tài liệu tiếng Anh bằng câu hỏi tiếng Việt đều chưa đo được. Bản giả chỉ dịch được vài cụm có sẵn.
- Bộ đánh giá của T11 chỉ chấm hỏi đáp, chưa chấm tìm và gợi ý.
- Chỉ mục vector cho toàn bộ biểu ghi.
- Lệnh `ingest` và nhập bảng tính chưa đặt được `allowAi`; chưa có cách đặt hàng loạt.
- Chưa xin đồng ý của tác giả luận văn cho việc dùng AI trong thoả thuận nộp; người duyệt không nên đánh dấu nếu thoả thuận không nói tới.
- Màn hình đặt hạn mức cho `assistant_admin` (đã có endpoint).
- Giới hạn nhịp hỏi đếm riêng từng máy chủ API.
