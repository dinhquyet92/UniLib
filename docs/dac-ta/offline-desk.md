# Chế độ mất mạng ở quầy

Quầy vẫn ghi mượn, nhận trả khi mất mạng; có mạng thì tự gửi lên. Phần nối tiếp của [mượn trả nâng cao](circulation-nang-cao.md), dùng khoá idempotency đã có ở đó ([mục 2](circulation-nang-cao.md#2-khoá-idempotency)). Viết ngày 25/12/2026.

Bật theo trường bằng cờ `offline_desk`, mặc định tắt.

## 1. Phạm vi

| Làm được khi mất mạng | Không làm được khi mất mạng |
|---|---|
| Ghi mượn theo mã thẻ và mã vạch | Tìm bạn đọc theo tên, xem nợ, xem sách đang mượn |
| Ghi trả theo mã vạch | Thu phí, gia hạn, đặt trước, biên mục khi mượn, duyệt ghi đè |
| Mở lại, tải lại trang quầy | Mở trang khác của ứng dụng thủ thư |

Bản ghi ở quầy là **lời khai của thủ thư**, chưa phải lượt mượn. Máy chủ vẫn xét đủ luật lúc đồng bộ, và có thể từ chối.

## 2. Các hệ thống khác làm thế nào

- **Alma**: ghi ra tệp, tải lên, một việc nền xử lý từng dòng rồi báo dòng nào hỏng. Tài liệu của họ dặn phải tắt tự xử lý với chặn "đang có người khác mượn" trước khi tải lên, nếu không dữ liệu có thể sai ([Offline Circulation](https://knowledge.exlibrisgroup.com/Alma/Product_Documentation/Alma_Online_Help_(English)/Fulfillment/070Advanced_Tools/060Offline_Circulation)). UniLib vì vậy **không bao giờ tự ghi đè xung đột**.
- **Koha**: công cụ ngay trong trình duyệt, ghi vào hàng chờ rồi đồng bộ ([Offline circulation](https://koha-community.org/manual/22.05/en/html/circulation.html)). UniLib theo hướng này, nên thủ thư không phải cài hay chép tệp.
- **Background Sync** của trình duyệt chưa có ở mọi trình duyệt phổ biến ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Background_Synchronization_API)), nên không dùng. Trang quầy tự gửi khi đang mở.

## 3. Cách chạy

```mermaid
flowchart LR
  Q[Quét] --> D[(IndexedDB)] --> G{Gửi được?}
  G -- nhận --> X[Xoá khỏi hàng đợi]
  G -- từ chối --> C[Cần xử lý]
  G -- không nối được --> D
```

1. **Ghi trước, gửi sau.** Bật cờ thì mọi lần quét đều ghi vào IndexedDB kèm khoá idempotency rồi mới gửi, kể cả lúc có mạng. Mất mạng giữa chừng, đóng trang hay mất điện thì lượt đó vẫn còn, và gửi lại với đúng khoá cũ nên không nhân đôi.
2. **Đúng thứ tự.** Gửi từng lượt theo thứ tự quét. Còn lượt đang chờ thì lượt mới xếp sau, không vượt lên. Nhờ vậy "trả rồi cho người khác mượn" không bị đảo.
3. **Một bên gửi.** Mở nhiều thẻ thì Web Locks chỉ cho một thẻ gửi tại một thời điểm.
4. **Khi nào gửi lại:** trình duyệt báo có mạng, mỗi 10 giây khi còn lượt chờ, hoặc bấm "Đồng bộ ngay". Mỗi yêu cầu chờ tối đa 8 giây.

### Máy chủ trả lời gì thì làm gì

| Trả lời | Xử lý |
|---|---|
| 2xx đúng dạng của UniLib | Xong. Có việc phải làm tay thì chuyển sang "Cần xử lý" (mục 4) |
| 4xx có mã hoặc lời báo của API | Từ chối: "Cần xử lý", rồi gửi tiếp lượt sau |
| 401 | Dừng, mời đăng nhập lại. Không mất lượt nào |
| Không nối được, hết giờ, 429, 5xx | Dừng, thử lại sau |
| 500 năm lần liền cho cùng một lượt | "Cần xử lý", để một lượt lỗi không chặn cả hàng |
| 2xx hay 4xx không phải của UniLib (trang đăng nhập Wi-Fi, proxy) | Coi như chưa nối được |

### Khoá idempotency gắn với người ghi

API nhớ khoá theo từng thủ thư, trong 7 ngày. Do đó:

- Mỗi lượt gắn với tài khoản đã ghi. Trước khi gửi, trang hỏi API ai đang đăng nhập; khác người thì không gửi.
- Người khác có thể bấm **"Đồng bộ thay"**, ví dụ khi người ghi nghỉ. Lượt chưa từng gửi thì chuyển sang tên người bấm. Lượt đã thử gửi mà chưa rõ kết quả thì vào "Cần xử lý", vì gửi bằng tài khoản khác có thể thành hai lần.
- Lượt đã thử gửi mà quá 6 ngày cũng vào "Cần xử lý", không tự gửi lại.

## 4. "Cần xử lý"

Hiện ở cả màn hình Mượn, Trả và trang mất mạng, trên cùng một máy. Mỗi dòng có mã vạch, mã thẻ, giờ quét, lý do, việc nên làm, và hai nút "Gửi lại", "Đã xử lý". Dòng chỉ mất khi thủ thư bấm hoặc gửi lại thành công.

| Trường hợp | Việc nên làm |
|---|---|
| Cuốn đang có **người khác mượn** (`already_on_loan`) | Sách đã theo bạn đọc ra khỏi quầy. Kiểm lượt của người kia; đúng là đã trả thì nhận trả rồi gửi lại |
| Đang giữ cho người khác, thẻ khoá, còn nợ, quá số cuốn | Liên hệ bạn đọc, hoặc xin duyệt ghi đè ở màn hình Mượn |
| Mã vạch, mã thẻ không có | Kiểm mã, quét lại ở màn hình Mượn |
| Trả rồi mà có người đặt trước, hoặc phải gửi sang cơ sở khác | Lấy sách từ kệ ra, đặt riêng |
| Trả mà không có ai mượn | Kiểm xem có quét nhầm không |
| Trả hôm trước, đồng bộ hôm sau và bị tính trễ | Xem lại tiền phạt (mục 7) |

Lúc có mạng, lượt bị từ chối hiện ngay ở kết quả quét như trước, không vào danh sách này.

## 5. Mở trang khi mất mạng

`/sw.js` là service worker, chỉ đăng ký cho phạm vi `/quay`.

- Giữ sẵn trang `/quay/mat-mang` cùng tệp tĩnh của nó. Mỗi lần mở trang quầy lúc có mạng thì lấy lại; lấy đủ mới thay bản cũ.
- Mở `/quay` hoặc `/quay/tra` mà không nối được, quá 8 giây, hoặc nhận 502, 503, 504 thì chuyển sang `/quay/mat-mang`.
- **Không lưu trang nào có dữ liệu.** Trang mất mạng được lấy không kèm cookie, không có tên thủ thư hay bạn đọc. Không lưu câu trả lời nào của API.
- Tắt cờ thì gỡ service worker. Lượt còn trong hàng đợi vẫn hiện và vẫn gửi tiếp.

## 6. Dữ liệu trên máy quầy

- IndexedDB `unilib-quay`, riêng theo tên miền của trường. Mỗi lượt: khoá, loại, mã vạch, mã thẻ, giờ quét, người ghi, trạng thái, lý do. Chỉ lưu tên bạn đọc khi người đó không có mã thẻ, hoặc trong lời báo giữ sách khi người đặt không có mã thẻ.
- Đồng bộ xong là xoá. Trình duyệt được xin giữ bộ nhớ lâu dài (`navigator.storage.persist`).
- Đăng xuất không xoá hàng đợi, vì xoá là mất lượt mượn. Trang mất mạng chỉ ghi dưới tên người dùng quầy gần nhất, trong 12 giờ, và quên người đó khi đăng xuất từ trang quầy.
- Cần HTTPS, vì service worker và Web Locks đòi hỏi vậy. Trình duyệt không hỗ trợ thì quầy chạy như khi tắt cờ và có báo.

## 7. Giới hạn: giờ trả và tiền phạt

API chưa nhận giờ quét, nên ngày trả là **lúc đồng bộ**. Sách trả lúc mất mạng mà hôm sau mới đồng bộ có thể bị tính trễ và phạt oan. Bản này chỉ chỉ ra các lượt đó cho thủ thư miễn giảm. Hạn trả của lượt mượn cũng tính từ lúc đồng bộ, có lợi cho bạn đọc.

**Người dùng chốt ngày 25/12/2026: giữ theo giờ đồng bộ**, quản lý miễn giảm bằng tay các lượt bị phạt oan. Phương án dưới đây chỉ để dành nếu sau này đổi ý.

`POST checkins` nhận thêm `occurredAt`. Giờ máy quầy có thể sai hoặc bị chỉnh lùi để tránh phạt, nên cần chặn:

1. Máy khách gửi thêm giờ hiện tại của nó. API tính độ lệch với giờ máy chủ và bù vào `occurredAt`. Lệch quá 5 phút thì vẫn nhận trả, nhưng tính theo giờ máy chủ và báo thủ thư.
2. `occurredAt` không được ở tương lai, không trước lúc mượn, không lùi quá 3 ngày. Ngoài khoảng thì tính theo giờ máy chủ.
3. Máy khách ghi thêm `performance.now()` để thấy đồng hồ bị chỉnh trong lúc trang đang mở.
4. Nhật ký ghi cả hai giờ và số tiền phạt được giảm so với tính theo giờ máy chủ, để quản lý soát.

Cách này không chặn được người cố ý chỉnh đồng hồ trước khi quét rồi chỉnh lại; điểm 4 là để phát hiện việc đó.

## 8. API thêm

| Gọi | Việc |
|---|---|
| `GET /v1/circulation/offline` | `{ enabled, staffId }`: cờ của trường và mã người đang đăng nhập. Vai trò quầy |

Không đổi lược đồ.

## 9. Nghiệm thu

Bài thử trình duyệt `apps/admin/test/tinh-nang/quay-mat-mang.mjs`:

1. Cắt mạng giữa chừng, ghi 50 lượt, tải lại trang khi đang mất mạng, nối lại: đúng 50 lượt trong CSDL.
2. Máy chủ đã ghi nhưng câu trả lời bị mất: gửi lại không nhân đôi.
3. Cuốn đã được người khác mượn trên mạng hiện ở "Cần xử lý", lượt của người kia không đổi.
4. Hết phiên, đổi thủ thư, trang đăng nhập Wi-Fi trả 200: không mất, không gửi nhầm tên.
5. Máy chủ lỗi 500 mãi ở một lượt: các lượt sau vẫn được gửi.

## Đã làm

Mục 1 đến 6, 8, 9. Mã ở `apps/admin/src/lib/offline/`, `apps/admin/public/sw.js`, `apps/api/src/modules/circulation/offline.ts`.

## Chưa làm

- `occurredAt` cho nhận trả (mục 7): đã chốt là không làm.
- Gia hạn, thu phí khi mất mạng.
- Nhật ký phía máy chủ chưa phân biệt lượt ghi lúc mất mạng với lượt thường. Bấm "Đã xử lý" chỉ xoá ở máy quầy, máy chủ không biết.

## Chưa kiểm tra được

- Mạng thật của trường: Wi-Fi chập chờn, proxy, tường lửa. Bài thử cắt mạng bằng công cụ của Chrome.
- Firefox, Safari, và chạy qua HTTPS thật.
