# Giao diện thống nhất

Mục đích: mọi màn hình của UniLib, kể cả do nhiều nhánh làm song song, trông và dùng như một sản phẩm. Đây là đặc tả thiết kế, chưa phải mã. Xem mẫu bấm được ở [`docs/thiet-ke/mau-giao-dien.html`](../thiet-ke/mau-giao-dien.html) (mở bằng trình duyệt; có chuyển sáng/tối, Việt/Anh, đổi màu trường).

Giữ nguyên các điều đã chốt: phong cách A "học thuật, trang trọng" (đỏ rượu, vàng, tiêu đề có chân, góc vuông), nhận diện trường là dữ liệu ([docs/09 mục 9.4](../09-nhieu-truong.md)), toàn bộ giao diện Next.js.

## 1. Hiện trạng (đọc code `develop` 1f312f6)

Tốt, giữ lại:
- Phong cách A nhất quán, tiêu đề serif, nút 44-46px, focus ring 3px, `skip link`, bảng kiểm axe 48 trang.
- Nhận diện qua 4 biến `--primary --accent --radius --heading`, tính từ CSDL.
- Bố cục `flex-wrap` co giãn không cần breakpoint nhiều.

Cần thống nhất:
1. **Không có `packages/ui`** dù docs/09 nói có. Hai `globals.css` (web 202 dòng, admin 214 dòng) chép lại cùng token và cùng nút, tag, bảng; 20 tệp CSS tính năng thêm màu riêng.
2. **Màu viết cứng** trong CSS: `#7a1f06` (lỗi) 17 chỗ, `#1f5140` (tốt) 10 chỗ, `#f6e6c2`, `#fdf0ec`, ... Không có token trạng thái, không đổi được sang chế độ tối.
3. Cỡ chữ lẻ (14, 15, 17, 18, 19, 20, 22, 26, 27, 28, 30px), không có thang.
4. Menu admin là **một danh sách phẳng** tự đăng ký; đã gần 20 mục, kế hoạch hoàn thiện thêm khoảng 20 mục nữa, không dùng nổi.
5. Chưa có `error.tsx`, `loading.tsx`, chế độ tối, tiếng Anh (`/vi/` và `lang="vi"` gắn cứng), `prefers-reduced-motion`.
6. Mẫu trang chưa thống nhất: mỗi tính năng tự dựng đầu trang, bộ lọc, bảng, phân trang.
7. LMS có hệ riêng (`@lms/ui`: `--brand --ink --line --bg-soft`, bo 8px, ô tìm bo tròn). Xem mục 9.

## 2. Nguyên tắc

1. **Token trước, component sau, màn hình cuối cùng.** Màn hình mới chỉ ghép component có sẵn; thiếu thì thêm vào `packages/ui` rồi mới dùng.
2. **Không màu viết cứng** ngoài `packages/ui`. `pnpm kiem-tra` chặn (mục 8).
3. **Trường chỉ đổi 4 thứ** (màu chính, màu nhấn, góc, kiểu chữ tiêu đề). Màu trạng thái, cỡ chữ, bố cục, trợ năng thì không.
4. **Trạng thái luôn có chữ**, không chỉ màu. Mọi trang có đủ 4 trạng thái: đang tải, rỗng, lỗi, không có quyền.
5. **Tối thiểu WCAG 2.1 AA**, đo bằng axe trong bài thử trình duyệt, cả sáng lẫn tối.
6. Chữ trên giao diện lấy từ từ điển (mục 7), không gõ cứng trong component dùng chung.

## 3. Token (`packages/ui/tokens.css`)

| Nhóm | Token | Ghi chú |
|---|---|---|
| Trường (từ CSDL) | `--primary --accent --radius --heading` | Giữ nguyên tên hiện có, không đổi tên |
| Nền, chữ | `--surface --surface-2 --surface-3 --ink --muted --line --edge` | Gom từ `--ink --muted --line --edge --paper` hiện có (`--paper` thành `--surface-2`) |
| Màu chính dùng làm chữ | `--p-text --p-soft` | Sáng: = `--primary`. Tối: trộn 30% màu chính với trắng để đủ tương phản |
| Trạng thái | `--ok-* --warn-* --bad-* --info-*` mỗi loại `bg` và `fg` | Cố định, trường không đổi. Tương phản ≥ 4,5:1 ở cả sáng và tối |
| Focus | `--focus` | Sáng `#9a6b1f`, tối `#e8c987`; vòng 3px, lệch 2px |
| Chữ | `--t-xs 14, --t-sm 15, --t-md 17, --t-lg 20, --t-xl 26, --t-2xl 30-40` | Chỉ 6 cỡ; thay hết cỡ lẻ |
| Khoảng | `--s1..s7` = 4, 8, 12, 16, 24, 32, 48 | |
| Chạm | 44px mặc định, quầy 48px, trạm tự mượn 72px | |

Chữ thân: Source Sans 3, tiêu đề: Source Serif 4 hoặc Source Sans 3 theo trường (đủ dấu tiếng Việt). Không thêm phông khác.

**Chế độ tối.** Theo `prefers-color-scheme`, có nút ghi đè lưu ở cookie `ul-theme` (không lưu CSDL). Đặt `data-theme` trên `<html>` ở máy chủ để không nháy. Trang đọc tài liệu giữ nền giấy riêng (đã có). Mã khi `--primary` quá tối: `--p-text` luôn là biến dùng cho chữ và viền, `--primary` chỉ dùng làm nền nút/dải.

**Kiểm tra tương phản khi trường công bố nhận diện** mở rộng thêm: màu chính phải đạt 4,5:1 với trắng (đã có) **và** `--p-text` tối phải đạt 4,5:1 với `--surface` tối. Không đạt thì không công bố.

## 4. Component (`packages/ui`, một tệp CSS + một tệp TSX mỗi nhóm)

Nút (chính, phụ, nhẹ, nguy hiểm, nhỏ, tắt) · Ô nhập, chọn, ngày, khối `Field` (nhãn, gợi ý, lỗi) · `Tag` trạng thái · `Notice` (info, ok, chú ý, lỗi; `role` đúng) · `Card` · `Breadcrumb` · `Tabs` kèm số đếm · `Table` (cuộn ngang, dense, hàng chọn) · `BulkBar` · `Pager` · `Facet` · `Stepper` (quy trình nộp, duyệt) · `Tile` (chỉ số) · `Dialog` (xác nhận, nhập lý do) · `Toast` có hoàn tác · `Skeleton` · `EmptyState` · `ErrorState` · `DescriptionList` · `Cover` (bìa mặc định tô theo màu trường).

Quy ước:
- **Một nút chính mỗi vùng.** Thao tác huỷ, xoá không hoàn tác dùng nút nguy hiểm và `Dialog` nói rõ hậu quả.
- **Lỗi nhập** hiện cạnh ô, nối bằng `aria-describedby`, và tóm tắt ở đầu form khi có từ hai lỗi.
- **Số liệu**: dấu chấm hàng nghìn, ngày `dd/MM/yyyy`, tiền `12.000 đ`, theo ngôn ngữ giao diện.
- Bảng dài: tiêu đề cột cố định, `scope` đúng, cột hành động cuối, không chỉ cuộn vô hạn (phân trang, 20 dòng mặc định).

## 5. Các bề mặt và khung

| Bề mặt | Người dùng | Khung | Khác biệt |
|---|---|---|---|
| **Cổng bạn đọc** `apps/web` | Bạn đọc | Đầu trang (logo, Tìm, Duyệt kho, Đề nghị mua, Tài khoản, VI/EN, Đăng nhập), chân trang đỏ | Rộng tối đa 1240px, chữ rộng rãi |
| **Ứng dụng thủ thư** `apps/admin` | Thủ thư, quản trị | Thanh bên **gom nhóm** + thanh trên (ô lệnh nhanh, trường, người dùng) | Mật độ cao, bảng, thao tác hàng loạt |
| **Quản trị nền tảng** `apps/platform` (dự kiến, đợt C) | Quản trị hệ thống | Như thủ thư, một nhóm menu duy nhất, thanh trên ghi rõ "Nền tảng" (không phải một trường) | Dùng chung `packages/ui`, không dùng menu tự đăng ký của thủ thư; mẫu Trạng thái hệ thống và Danh sách. Mọi nhãn tiếng Việt |
| **Quầy** `admin/quay` | Nhân viên quầy | Như thủ thư nhưng bỏ thanh trên, ô quét to | Bàn phím, phím tắt, âm báo, chạm 48px, có chế độ mất mạng |
| **Trạm tự mượn** | Bạn đọc | Toàn màn hình, không menu | Chạm 72px, chữ ≥ 22px, không cuộn, tự thoát (thanh đếm ngược), không phụ thuộc chuột |
| **Trình đọc** | Bạn đọc | Toàn màn hình (đã có) | Giữ nguyên, chỉ chuyển sang token |

### 5.1. Menu thủ thư gom nhóm

Mỗi `features/<tên>/feature.ts` thêm một trường `group` (đúng một trong các mã dưới); thiếu thì vào nhóm "Khác" và bài thử báo. Nhóm chỉ hiện khi người dùng có ít nhất một mục. Nhóm có mục đang mở thì tự mở, còn lại gập; trạng thái gập nhớ ở `localStorage`. Mục có thể có `badge` (số việc chờ, lấy từ API nhẹ).

| Mã nhóm | Tên | Mục |
|---|---|---|
| `kho` | Kho tài liệu | Biên mục, Bộ sưu tập, Hộp thư yêu cầu bản sao, Nhập/xuất hàng loạt, Sửa metadata hàng loạt, Authority |
| `luu-thong` | Lưu thông | Quầy mượn trả, Đặt phòng, Kiểm kê, Trạm tự mượn |
| `bo-sung` | Bổ sung và tài nguyên | Mua bổ sung, Nhà cung cấp và hoá đơn, Tạp chí định kỳ, Liên thư viện, Hợp đồng CSDL, CSDL mua |
| `luan-van` | Luận văn và học liệu | Nộp luận văn (kể cả cờ mật, bộ đếm 30 ngày), Học liệu học phần |
| `bao-cao` | Báo cáo | Thống kê, Thống kê lượt tải, Báo cáo toàn vẹn tệp, Báo cáo theo thông tư, Nhật ký thao tác |
| `quan-tri` | Quản trị | Nhận diện, Phân quyền, Token máy, Webhook, Giới hạn tốc độ, Cấu hình SUSHI, Tính năng, Yêu cầu dữ liệu cá nhân, Quản trị hệ thống, Trạng thái hệ thống |

Ô lệnh nhanh (`Ctrl K`) tìm mọi mục menu và vài thao tác ("Tạo biểu ghi", "Tìm bạn đọc"), chỉ liệt kê cái người dùng có quyền.

### 5.2. Mẫu trang (mọi màn hình mới chọn một)

1. **Danh sách**: Breadcrumb → đầu trang (`h1` + nút chính) → Tabs trạng thái có số → thanh lọc → bảng → `BulkBar` khi chọn → `Pager`. Mẫu: Hộp thư yêu cầu bản sao, hàng chờ luận văn, Yêu cầu dữ liệu cá nhân, Nhà cung cấp, Hóa đơn, Authority.
2. **Chi tiết**: Breadcrumb → đầu trang (nhan đề, `Tag` trạng thái, hành động) → Tabs (Thông tin, Lịch sử, Tệp...) → nội dung hai cột, cột phải là `DescriptionList` và thao tác phụ. Mẫu: biểu ghi, tạp chí, hợp đồng CSDL, trường.
3. **Biểu mẫu**: một cột tối đa 640px, nhóm bằng `fieldset`/`legend`, nút chính ở cuối, huỷ bên cạnh; lưu nháp tự động cho biểu mẫu dài. Mẫu: sửa metadata, đề nghị mua, tạo trường.
4. **Báo cáo**: Bộ lọc → hàng `Tile` → biểu đồ (có `aria-label` và bảng số liệu thay thế) → bảng → Xuất. Biểu đồ dùng màu chính và màu nhấn, thêm hoa văn khi có từ ba chuỗi. Mẫu: thống kê lượt tải, toàn vẹn tệp, báo cáo thông tư.
5. **Thao tác hàng loạt / nhập xuất**: bốn bước `Stepper` (Chọn tệp, Xem trước, Chạy, Kết quả); luôn có bước xem trước và tệp lỗi tải về được. Mẫu: SAF, sửa metadata hàng loạt, nhập hoá đơn.
6. **Hàng chờ có hạn xử lý**: như Danh sách, thêm cột hạn, `Tag` "Quá hạn" ưu tiên lên đầu. Mẫu: yêu cầu bản sao, yêu cầu dữ liệu cá nhân (72 giờ), ILL.
7. **Trang quyền cá nhân**: mỗi quyền một `Card`, nói **hậu quả trước khi bấm**, hành động không hoàn tác dùng `Dialog`. Mẫu: Dữ liệu của tôi.
8. **Trang trạng thái hệ thống**: `Tile` sức khoẻ (Ổn/Lỗi bằng chữ), bảng việc nền, liên kết tới nhật ký. Mẫu: Trạng thái hệ thống, Quản trị hệ thống.

### 5.3. Cổng bạn đọc: trang mới

- **Duyệt kho**: tab Tác giả, Nhan đề, Ngày, Chủ đề, Bộ sưu tập; thanh chữ cái, ô lọc nhanh, phân trang; mỗi dòng ra danh sách tài liệu đã lọc. URL ổn định để Google và liên kết ngoài dùng (`/vi/duyet/tac-gia?bat-dau=N`).
- **Bộ sưu tập**: cây (mở rộng/thu gọn), có số tài liệu, mô tả, RSS.
- **Tìm kiếm**: facets thêm Tác giả, Bộ sưu tập; trên điện thoại facets gập vào nút "Lọc", bộ lọc đang chọn hiện thành `Tag` bấm xoá được phía trên kết quả.
- **Trang tài liệu**: thêm khối **Giấy phép** (nhãn CC + một câu giải thích, liên kết văn bản gốc), nút **Yêu cầu bản sao** khi tệp hạn chế (mở form tại chỗ, gửi xong có `Notice` và mã theo dõi), **lượt tải 30 ngày** đã lọc bot ở cột phải.
- **Dữ liệu của tôi**: trong Tài khoản (mục 5.2 mẫu 7).
- **Đề nghị mua**: biểu mẫu (mẫu 3), có trạng thái theo dõi trong Tài khoản.

## 6. Bốn trạng thái bắt buộc

| Trạng thái | Cách làm |
|---|---|
| Đang tải | `loading.tsx` cho mỗi nhóm đường dẫn, `Skeleton` **đúng bố cục trang đích**, `aria-busy`; không quay vòng tròn trơ |
| Rỗng | `EmptyState`: một câu nói vì sao rỗng và một hành động kế tiếp |
| Lỗi | `error.tsx` (`role="alert"`): câu không đổ lỗi, nút Tải lại, **mã lỗi** khớp nhật ký máy chủ; `not-found.tsx` có ô tìm; hết phiên giữ lại phần đang nhập |
| Không có quyền | Giải thích thiếu vai trò nào và hỏi ai (không tiết lộ dữ liệu); không tự chuyển trang lặng lẽ |

Chuyển động: chỉ làm mờ và trượt ≤ 150ms; `prefers-reduced-motion` tắt hết.

## 7. Hai ngôn ngữ

- Đường dẫn `/vi/...` và `/en/...`; `<html lang>` theo đường dẫn; thẻ `hreflang` và liên kết đổi ngôn ngữ giữ nguyên trang.
- Từ điển `packages/ui/i18n/{vi,en}.json` cho chuỗi dùng chung (nút, trạng thái, lỗi); chuỗi riêng tính năng ở `features/<tên>/i18n/`. Khoá theo `<tính năng>.<ngữ cảnh>.<ý>`; thiếu bản Anh thì rơi về tiếng Việt và bài thử báo.
- Dữ liệu biên mục đã có trường song ngữ; tên trường, thư viện lấy `schoolName.en`/`libraryName.en` khi có.
- Ứng dụng thủ thư và quầy: **chỉ tiếng Việt** ở giai đoạn này (người dùng nội bộ); component vẫn dùng từ điển để mở rộng sau. Cổng bạn đọc và trạm tự mượn: Việt và Anh.
- Định dạng số, ngày theo `Intl` của ngôn ngữ.

## 8. Cách thực thi (để nhiều nhánh vẫn khớp)

- `packages/ui` là gói mới, **mọi ứng dụng Next.js (web, admin, và platform nếu đợt C tạo) cùng dùng, không chép lại**; **do một nhánh G0 làm trước** (mục 9). Các nhánh tính năng khác không sửa gói này; thiếu component thì xin G0 hoặc thêm tệp mới `packages/ui/src/<tên>.tsx` + `.css` (tệp mới, không đụng tệp có sẵn) và báo người điều phối.
- `scripts/kiem-giao-dien.mjs` (chạy trong `pnpm kiem-tra`): (1) chặn mã màu `#rgb` trong `apps/**/*.css|tsx` ngoài `packages/ui`; (2) chặn `font-size` ngoài thang; (3) mục menu thiếu `group`; (4) trang thiếu `loading.tsx`/`error.tsx` ở thư mục tuyến chính; (5) khoá i18n thiếu.
- Bài thử axe chạy cả `data-theme=dark`; ảnh chụp 4 màn hình chuẩn (duyệt kho, tài liệu, danh sách admin, quầy) ở sáng và tối để người duyệt xem lại.
- CSS tính năng cũ **không viết lại một lượt**: đổi màu cứng thành token ngay (cơ học, ít rủi ro), đổi cấu trúc khi chạm đến màn hình đó.

## 9. Kế hoạch làm

| Nhánh | Nội dung | Phụ thuộc | Cỡ |
|---|---|---|---|
| **G0 Nền** | `packages/ui` (token, component, i18n), `scripts/kiem-giao-dien.mjs`, cờ chặn mới; đổi hai `globals.css` sang token (không đổi diện mạo); thêm `group` vào `feature.ts` và menu gom nhóm; `error.tsx`, `loading.tsx`, `not-found.tsx` chung | không | ~800 dòng ×2 PR |
| **G1 Tối và Anh** | Chế độ tối, `/en`, từ điển chung, đổi màu cứng còn sót | G0 | vừa |
| **G2 Mẫu cho thread khác** | Dựng sẵn 8 mẫu trang (5.2) thành component bố cục `ListPage`, `DetailPage`... và 3 màn hình mẫu thật: Duyệt kho, Hộp thư yêu cầu bản sao, Thống kê lượt tải | G0 | vừa |
| Các đợt A đến F của thread rà soát | Làm màn hình của mình **chỉ bằng** component G0/G2 | G0 xong là mở được; không cần chờ G1 | |

G0 nên đi trước các đợt A đến F vài ngày; trong lúc chờ, các đợt đó vẫn viết logic API, còn giao diện thì dựa vào mẫu HTML và mục 5.2 để khỏi làm lại.

Commit nên tách: (1) token và gói, (2) chuyển hai `globals.css`, (3) menu gom nhóm, (4) trạng thái chung, (5) kiểm tra tự động.

**Quyết định cần người dùng:** xem cuối tệp.

## 10. LMS và UniLib khi người học đi qua lại

Hai sản phẩm có tính cách riêng (UniLib trang trọng, LMS hiện đại hơn); **không ép giống hệt**, nhưng thống nhất những chỗ người dùng nhận ra khi chuyển:
- Cùng **tên token ngữ nghĩa**: `--ink --muted --line --surface` (LMS đổi `--bg-soft` thành `--surface-2` khi tiện, không bắt buộc). Cùng bảng **màu trạng thái** (mục 3) để "Quá hạn", "Thành công" giống nhau.
- **Cùng một ô người dùng** (tên, đăng xuất) và cùng **nút VI/EN** ở góc phải; đăng nhập chung WSO2 nên không hỏi lại.
- **Liên kết chéo có ngữ cảnh**: từ LMS mở tài liệu thư viện mở thẻ mới; trang thư viện nhận `?tu=lms&quay-lai=<url>` (chỉ URL cùng miền đã đăng ký) và hiện dải "Quay lại khoá học" phía trên, bỏ khi đóng.
- Cùng yêu cầu AA, cùng bốn trạng thái, chế độ tối cùng quy tắc.
- Mở rộng nhận diện: màu chính trường dùng cho cả hai sản phẩm nếu LMS đọc cùng `/v1/brand` (chưa làm; hỏi người dùng khi tới G1).

## Quyết định cần người dùng

1. **Phạm vi ngôn ngữ:** cổng bạn đọc và trạm tự mượn có Việt và Anh, còn quản trị chỉ Việt. Đồng ý không? (Khuyến nghị: đồng ý.)
2. **Chế độ tối:** làm cho cả cổng bạn đọc và quản trị ngay ở G1, hay chỉ cổng bạn đọc? (Khuyến nghị: cả hai, vì token đã sẵn.)
3. **LMS:** chỉ thống nhất tên token và màu trạng thái, hay đổi LMS sang cùng phong cách học thuật? (Khuyến nghị: chỉ thống nhất như mục 10.)

## Đã làm

- Rà giao diện hiện có và thu thập màu, cỡ chữ cứng.
- Đặc tả này và mẫu bấm được `docs/thiet-ke/mau-giao-dien.html` (11 màn hình, sáng/tối, đổi màu trường, Việt/Anh).

## Chưa làm

- `packages/ui` và mọi mã ở mục 9.
- Thử chế độ tối với màu trường thật; đo tương phản của bộ màu trường khác ngoài đỏ rượu.
- Thử trạm tự mượn trên màn hình cảm ứng thật.
- Danh sách màn hình cuối cùng chờ thread rà soát chốt (tên màn hình trong mục 5.1 lấy từ danh sách tạm của thread đó, 2026-12-28).
