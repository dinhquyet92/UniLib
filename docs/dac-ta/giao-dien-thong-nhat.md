# Giao diện thống nhất

Mục đích: mọi màn hình của UniLib, kể cả do nhiều nhánh làm song song, trông và dùng như một sản phẩm. Đây là đặc tả thiết kế, chưa phải mã. Xem mẫu bấm được ở [`docs/thiet-ke/mau-giao-dien.html`](../thiet-ke/mau-giao-dien.html) (mở bằng trình duyệt; có chuyển Việt/Anh, đổi màu trường).

Giữ nguyên các điều đã chốt: phong cách A "học thuật, trang trọng" (đỏ rượu, vàng, tiêu đề có chân, góc vuông), nhận diện trường là dữ liệu ([docs/09 mục 9.4](../09-nhieu-truong.md)), toàn bộ giao diện Next.js.

## 1. Hiện trạng (đọc code `develop` 1f312f6)

Tốt, giữ lại:
- Phong cách A nhất quán, tiêu đề serif, nút 44-46px, focus ring 3px, `skip link`, bảng kiểm axe 48 trang.
- Nhận diện qua 4 biến `--primary --accent --radius --heading`, tính từ CSDL.
- Bố cục `flex-wrap` co giãn không cần breakpoint nhiều.

Cần thống nhất:
1. **Không có `packages/ui`** dù docs/09 nói có. Hai `globals.css` (web 202 dòng, admin 214 dòng) chép lại cùng token và cùng nút, tag, bảng; 20 tệp CSS tính năng thêm màu riêng.
2. **Màu viết cứng** trong CSS: `#7a1f06` (lỗi) 17 chỗ, `#1f5140` (tốt) 10 chỗ, `#f6e6c2`, `#fdf0ec`, ... Không có token trạng thái.
3. Cỡ chữ lẻ (14, 15, 17, 18, 19, 20, 22, 26, 27, 28, 30px), không có thang.
4. Menu admin là **một danh sách phẳng** tự đăng ký; đã gần 20 mục, kế hoạch hoàn thiện thêm khoảng 20 mục nữa, không dùng nổi.
5. Chưa có `error.tsx`, `loading.tsx`, tiếng Anh (`/vi/` và `lang="vi"` gắn cứng), `prefers-reduced-motion`.
6. Mẫu trang chưa thống nhất: mỗi tính năng tự dựng đầu trang, bộ lọc, bảng, phân trang.
7. LMS có hệ riêng (`@lms/ui`: `--brand --ink --line --bg-soft`, bo 8px, ô tìm bo tròn). Xem mục 9.

## 2. Nguyên tắc

1. **Token trước, component sau, màn hình cuối cùng.** Màn hình mới chỉ ghép component có sẵn; thiếu thì thêm vào `packages/ui` rồi mới dùng.
2. **Không màu viết cứng** ngoài `packages/ui`. `pnpm kiem-tra` chặn (mục 8).
3. **Trường chỉ đổi 4 thứ** (màu chính, màu nhấn, góc, kiểu chữ tiêu đề). Màu trạng thái, cỡ chữ, bố cục, trợ năng thì không.
4. **Trạng thái luôn có chữ**, không chỉ màu. Mọi trang có đủ 4 trạng thái: đang tải, rỗng, lỗi, không có quyền.
5. **Tối thiểu WCAG 2.1 AA**, đo bằng axe trong bài thử trình duyệt.
6. Chữ trên giao diện lấy từ từ điển (mục 7), không gõ cứng trong component dùng chung.

## 3. Token (`packages/ui/tokens.css`)

| Nhóm | Token | Ghi chú |
|---|---|---|
| Trường (từ CSDL) | `--primary --accent --radius --heading` | Giữ nguyên tên hiện có, không đổi tên |
| Nền, chữ | `--surface --surface-2 --surface-3 --ink --muted --line --edge` | Gom từ `--ink --muted --line --edge --paper` hiện có (`--paper` thành `--surface-2`) |
| Màu chính dùng làm chữ | `--p-text --p-soft` | `--p-text` = `--primary`; `--p-soft` là màu chính pha 8% vào nền, dùng cho hàng được chọn và nút khi rê chuột |
| Trạng thái | `--ok-* --warn-* --bad-* --info-*` mỗi loại `bg` và `fg` | Cố định, trường không đổi. Tương phản ≥ 4,5:1 |
| Focus | `--focus` | `#9a6b1f`; vòng 3px, lệch 2px |
| Chữ | `--t-xs 14, --t-sm 15, --t-md 17, --t-lg 20, --t-xl 26, --t-2xl 30-40` | Chỉ 6 cỡ; thay hết cỡ lẻ |
| Khoảng | `--s1..s7` = 4, 8, 12, 16, 24, 32, 48 | |
| Chạm | 44px mặc định, quầy 48px, trạm tự mượn 72px | |

Chữ thân: Source Sans 3, tiêu đề: Source Serif 4 hoặc Source Sans 3 theo trường (đủ dấu tiếng Việt). Không thêm phông khác.

**Không làm chế độ tối** (người dùng quyết 2026-12-28). Token vẫn đặt tên theo vai trò (`--surface`, `--ink`) để sau này thêm được mà không sửa component.

**Kiểm tra tương phản khi trường công bố nhận diện** như hiện có (docs/09 mục 9.4): màu chính đạt 4,5:1 với trắng, màu nhấn đạt 4,5:1 với chữ đậm.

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

Mỗi mục `nav` ở `features/<tên>/feature.ts` khai `group` (đúng một mã dưới đây); **bắt buộc**, thiếu là lỗi biên dịch. Nhóm chỉ hiện khi người dùng có ít nhất một mục. Mặc định mở hết, người dùng gập được (không nhớ giữa các lần). Mục có thể có `badge` (số việc chờ, lấy từ API nhẹ).

| Mã nhóm | Tên | Mục |
|---|---|---|
| `kho` | Kho tài liệu | Biên mục, Bộ sưu tập, Hộp thư yêu cầu bản sao, Nhập/xuất hàng loạt, Sửa metadata hàng loạt, Authority |
| `luu-thong` | Lưu thông | Quầy mượn trả, Đặt phòng, Kiểm kê, Trạm tự mượn, Đối soát phí |
| `bo-sung` | Bổ sung và tài nguyên | Mua bổ sung, Nhà cung cấp và hoá đơn, Tạp chí định kỳ, Liên thư viện, Hợp đồng CSDL, CSDL mua |
| `luan-van` | Luận văn và học liệu | Nộp luận văn (kể cả cờ mật, bộ đếm 30 ngày), Học liệu học phần |
| `bao-cao` | Báo cáo | Thống kê, Kiểm định, Thống kê lượt tải, Báo cáo toàn vẹn tệp, Báo cáo theo thông tư, Nhật ký thao tác |
| `quan-tri` | Quản trị | Nhận diện, Phân quyền, Token máy, Webhook, Giới hạn tốc độ, Cấu hình SUSHI, Tính năng, Yêu cầu dữ liệu cá nhân, Đồng bộ đào tạo, Tài khoản chưa khớp, Thông báo, Tài khoản nhận tiền, Quản trị hệ thống, Trạng thái hệ thống |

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
| Đang tải | `loading.tsx` + `Skeleton` **đúng bố cục trang đích**, `aria-busy`; không quay vòng tròn trơ. **Chỉ đặt ở tuyến không chuyển hướng và không trả 404/403 trước khi hiện nội dung** (tìm kiếm, danh sách, báo cáo). `loading.tsx` làm Next gửi mã 200 trước khi trang chạy, nên trang cần `redirect()` (chưa đăng nhập) hay `notFound()` (tài liệu không có, quan trọng với SEO) không được có: thử bằng `thu-cong-web.mjs` thấy ngay (307 thành 200). Với những trang đó dùng `Suspense` bên trong phần nội dung chậm |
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
- `scripts/kiem-giao-dien.mjs` (bước "Quy tắc giao diện" trong `pnpm kiem-tra`). **Lỗi:** mã màu `#rgb` trong CSS của web và admin; `loading.tsx` đặt ở tuyến có `redirect()` hay `notFound()` (làm 307 và 404 thành 200); ứng dụng thiếu `error.tsx` gốc. **Cảnh báo:** `font-size` ngoài thang (hiện 25 chỗ cũ, sửa khi chạm tới màn hình đó). Thiếu `group` ở menu thì `pnpm typecheck` báo. Khoá i18n thiếu: làm ở G1.
- Bài thử axe chạy trên các màn hình mới; ảnh chụp 4 màn hình chuẩn (duyệt kho, tài liệu, danh sách admin, quầy) để người duyệt xem lại.
- CSS tính năng cũ **không viết lại một lượt**: đổi màu cứng thành token ngay (cơ học, ít rủi ro), đổi cấu trúc khi chạm đến màn hình đó.

## 9. Kế hoạch làm

| Nhánh | Nội dung | Phụ thuộc | Cỡ |
|---|---|---|---|
| **G0 Nền** | `packages/ui` (token, component, i18n), `scripts/kiem-giao-dien.mjs`, cờ chặn mới; đổi hai `globals.css` sang token (không đổi diện mạo); thêm `group` vào `feature.ts` và menu gom nhóm; `error.tsx`, `loading.tsx`, `not-found.tsx` chung | không | ~800 dòng ×2 PR |
| **G1 Tiếng Anh** | `/en`, từ điển chung, đổi màu cứng còn sót | G0 | vừa |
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
- Cùng yêu cầu AA, cùng bốn trạng thái.
- Mở rộng nhận diện: màu chính trường dùng cho cả hai sản phẩm nếu LMS đọc cùng `/v1/brand` (chưa làm; hỏi người dùng khi tới G1).

## Quyết định cần người dùng

1. **Phạm vi ngôn ngữ:** cổng bạn đọc và trạm tự mượn có Việt và Anh, còn quản trị chỉ Việt. Đồng ý không? (Khuyến nghị: đồng ý.)
2. **LMS:** chỉ thống nhất tên token và màu trạng thái, hay đổi LMS sang cùng phong cách học thuật? (Khuyến nghị: chỉ thống nhất như mục 10.)

## Đã làm

- G0 phần 1 (nhánh `claude/project-thread-2zmwlc`): `packages/ui/tokens.css`, hai ứng dụng nạp token, `group` bắt buộc ở `feature.ts`, menu thủ thư gom 6 nhóm. `pnpm kiem-tra` đủ đạt.

- Rà giao diện hiện có và thu thập màu, cỡ chữ cứng.
- Đặc tả này và mẫu bấm được `docs/thiet-ke/mau-giao-dien.html` (11 màn hình, đổi màu trường, Việt/Anh).

- G2 (nhánh `claude/giao-dien-g2-mau-trang`): `@unilib/ui` có TypeScript (build ra `dist`): `PageHead`, `Breadcrumb`, `Tabs`, `Tag`, `Notice`, `Tile(s)`, `FilterBar`, `EmptyState`, `DescriptionList`, `Stepper`, `Pager` và bốn mẫu trang `ListPage`, `DetailPage`, `FormPage`, `ReportPage`. Lớp CSS tiền tố `ul-`. Dùng thử ở trang "Tài khoản chưa khớp". Cách dùng: `import { ListPage, Tabs } from '@unilib/ui'` ở trang máy chủ.
- G1 (nhánh `claude/giao-dien-g1-tieng-anh`, xếp trên G2): cổng bạn đọc có `/en`. `apps/web/src/i18n/` (`vi.ts`, `en.ts` cùng khoá, TypeScript bắt thiếu), `proxy.ts` đặt header `x-lang` từ tiền tố `/vi` `/en`, rồi cookie `ul-lang`; `app/[lang]/` thay `app/vi/` cho Tìm kiếm và Trang tài liệu (địa chỉ `/vi/...` giữ nguyên); `[lang]/layout.tsx` trả 404 cho ngôn ngữ lạ; `/api/lang?to=&back=` đổi ngôn ngữ (chỉ chuyển hướng cùng miền); đầu và chân trang, trang chủ, ô tìm, gợi ý, 404, lỗi, nhãn loại tài liệu, lý do không đọc được có bản Anh; `hreflang` ở trang tài liệu. Chuỗi theo khu vực ở `i18n/areas/<tên>.ts` (`defineArea(vi, en)` bắt đủ khoá): trình đọc và đọc offline (`doc`), Tài khoản và các mục con, luận văn, mượn trả, thanh toán, thông báo, ghi chú, đặt phòng, trợ lý. Trình đọc chuyển sang `app/[lang]/doc`. Thêm trang mới: đặt dưới `app/[lang]/` và lấy chuỗi từ `i18n/`.

## Chưa làm

- Nhớ trạng thái gập nhóm menu, số việc chờ (`badge`), ô lệnh nhanh `Ctrl K`.

- Mẫu "hàng loạt", "hàng chờ có hạn", "quyền cá nhân", "trạng thái hệ thống" (mục 5.2 mẫu 5 đến 8) và component cần trình duyệt: `Dialog`, `Toast`, `BulkBar`, `Facet`, bảng chọn hàng. Làm khi đợt A đến F cần.
- Bản Anh còn thiếu: trạm tự mượn (chưa có giao diện bạn đọc trong mã), lời báo từ API (`problem.message`) hiện nguyên văn, `lib/circulation.ts` (`OUTCOMES`, `vnd`) và `features/dat-phong/rooms.ts` còn bản Việt riêng trùng với `i18n/areas/muon-tra.ts`, `dat-phong-tai-khoan.ts` (nên gom một bản); trang Tài khoản và con (`/tai-khoan`, `/hoc-lieu`, `/phong`, `/tro-ly`) lấy ngôn ngữ từ cookie, chưa có tiền tố `/en`. Trang mới của đợt A đã vào `develop` nhưng còn tiếng Việt (`/vi/duyet-kho`, `/vi/bo-suu-tap`, khối yêu cầu bản sao, khối giấy phép ở trang tài liệu); menu bản Anh vẫn trỏ về `/vi/duyet-kho`. Dịch và chuyển sang `app/[lang]/` là việc kế tiếp. Ứng dụng thủ thư: chỉ tiếng Việt.
- Đo tương phản của bộ màu trường khác ngoài đỏ rượu.
- Thử trạm tự mượn trên màn hình cảm ứng thật.
- Danh sách màn hình cuối cùng chờ thread rà soát chốt (tên màn hình trong mục 5.1 lấy từ danh sách tạm của thread đó, 2026-12-28).
