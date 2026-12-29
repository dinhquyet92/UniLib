# Repository chuẩn, PR 2: Duyệt kho và Bộ sưu tập

Phần PR 2 của Đợt A trong đặc tả `repo-chuan.md` (nhánh khác đang giữ, chưa có ở `develop`) (mục 3.2, 4.1, 4.2, 5). Tệp này ghi **cái đã làm, cách đo và cái chưa làm**; thiết kế gốc ở `repo-chuan.md` (nhánh khác đang giữ, không sửa ở đây để tránh conflict). Số migration 0004, 0005 là tạm: người điều phối đánh lại khi gộp (nhánh PR 1 lấy 0003).

## 1. API công khai (module `repo-browse`)

Module riêng `apps/api/src/modules/repo-browse` (manifest riêng), truy cập danh mục qua `catalog/public/browse.ts` (không sửa `catalog/public.ts`). Mọi địa chỉ `@Access('public')`, chỉ tài liệu `visibility = 'public'`, trường suy ra từ tên miền.

| Địa chỉ | Trả |
|---|---|
| `GET /v1/browse/authors?from=&cursor=&limit=` | `{items: [{key, label, count}], nextCursor}`. `key` = `a:<authority>` hoặc `n:<name_key>` |
| `GET /v1/browse/authors/{key}/items` | `{label, items: thẻ tài liệu, nextCursor}`, mới trước; 404 khi không có tài liệu công khai |
| `GET /v1/browse/subjects`, `/subjects/{id}/items` | như trên; `items` của danh sách là `{authorityId, label, count}` |
| `GET /v1/browse/titles?from=&cursor=` | thẻ tài liệu theo `title_key` |
| `GET /v1/browse/years` | `{items: [{year, count}]}`, năm mới trước, `year: null` (không rõ năm) cuối |
| `GET /v1/browse/dates?year=&cursor=` | thẻ tài liệu; `year=2020`, `year=unknown` hoặc bỏ trống (mọi năm: năm mới trước, không rõ năm cuối) |
| `GET /v1/collections` | `{items: [{id, parentId, code, name, count, countTotal}]}`; `countTotal` gồm bộ con, mỗi tài liệu một lần |
| `GET /v1/collections/{id}?cursor=` | `{collection, ancestors, children, items, nextCursor}`; tài liệu **gồm cả bộ con** |

- `from`: `a`–`z`, `0-9` hoặc `khac`. `limit` mặc định 50, quá 100 thì cắt về 100; không phải số dương thì 400.
- Con trỏ là `[khoá sắp xếp, id]` mã hoá base64url, kiểm kỹ dạng và độ dài (sai là 400 `bad_cursor`). Không `OFFSET`, không qua OpenSearch.
- `Cache-Control: public, max-age=60`, `ETag`; `If-None-Match` khớp thì 304 không thân.
- Tác giả gộp theo `name_key` (bỏ dấu, hoa thường), hoặc theo `authority_id` khi có. Một người có authority mà `name_key` khác nhau (hai cách viết tên) hiện thành hai dòng cùng khoá `a:…` trong danh sách chữ cái; hai dòng cùng dẫn tới một trang tài liệu. Gộp thật cần authority (Đợt F).
- Thứ tự "mới trước" của danh sách tài liệu là theo `id` giảm dần (UUIDv7, tức thời điểm tạo biểu ghi), không phải `first_public_at`, để dùng chỉ mục và keyset đơn giản.

## 2. Lược đồ

`schema/21-browse.sql`: cột `catalog.contribution.name_key` (có thể NULL), trigger `name_key` (ghi bằng `catalog.title_key(display_name)`, không ghi tay lệch được), bốn chỉ mục `contribution_browse`, `instance_year`, `instance_title_browse`, `instance_subject_browse`. Kiểm tra ở `verify/21-browse.sql`. Hai migration: `0006-duyet-kho.sql` (mở rộng) và `0007-chep-name-key.sql` (`-- phase: contract`, chép `name_key` cho dòng cũ). Trong lúc chờ 0007, các dòng cũ chưa có `name_key` chưa hiện ở Duyệt theo tác giả (dòng mới đã có nhờ trigger).

## 3. Giao diện (`apps/web`)

Render phía máy chủ, liên kết HTML thuần, chạy không cần JavaScript.

- `/vi/duyet-kho`: năm lối vào (Bộ sưu tập, Tác giả, Nhan đề, Ngày xuất bản, Chủ đề).
- `/vi/duyet-kho/tac-gia` (`?bat-dau=`), `/tac-gia/{key}`; `/nhan-de`; `/ngay` (`?nam=2020|khong-ro`); `/chu-de`, `/chu-de/{id}`. Dải chữ cái, "Trang trước/Trang sau" theo con trỏ trong địa chỉ (`trang=`, các trang đã qua ở `lui=`), "Về đầu danh sách".
- `/vi/bo-suu-tap`: cây mở/đóng bằng `<details>`, kèm tổng số tài liệu gồm bộ con. `/vi/bo-suu-tap/{id}/{slug}`: đường dẫn tổ tiên, bộ con, tài liệu (mới trước, con trỏ); slug sai thì chuyển hướng 308, id lạ 404.
- Trạng thái: rỗng "Chưa có tài liệu công khai trong mục này." (bộ sưu tập: "Chưa có tài liệu"); con trỏ hỏng quay về đầu danh sách kèm một dòng thông báo; API lỗi "Duyệt kho tạm gián đoạn, thử lại sau."
- Mã nằm ở `apps/web/src/features/duyet-kho/` (trang chung, kiểu dữ liệu, CSS) và hai thư mục trang. Chỉ dùng lớp CSS có sẵn của `apps/web` (`band`, `wide`, `result-list`, `notice`, `pages`, `button`) và biến màu của trường; chưa có `packages/ui`, không thêm chế độ tối. Thêm một liên kết "Duyệt kho" vào đầu trang chung ở `app/layout.tsx` (tệp chung, ghi vào pull request).

## 4. Đo 100.000 tài liệu

Máy phát triển, PostgreSQL 18 trong Docker, một CSDL riêng (không phải CI). Dữ liệu: `tests/load/du-lieu.mjs` (100.000 tài liệu công khai, 133.333 dòng đóng góp với 3.000 authority tác giả, 24 chủ đề, mỗi tài liệu một chủ đề) cộng 155 bộ sưu tập (5 gốc × 6 con × 4 cháu, mỗi tài liệu vào một bộ cháu, 100.000 dòng gán); dựng bằng `tests/load/duyet-kho/nap.mjs`, đo bằng `tests/load/duyet-kho/do.sh` qua API thật (năm lần mỗi địa chỉ, giây, gồm cả thời gian dựng thẻ tài liệu). Kết quả cuối cùng sau khi sửa (lần đầu / bốn lần sau):

| Địa chỉ | Lần đầu | Các lần sau |
|---|---|---|
| `browse/years` | 0,036 | 0,015 đến 0,020 |
| `browse/authors` (50 mục đầu) | 0,126 | 0,025 đến 0,032 |
| `browse/authors?from=khac` | 0,129 | 0,108 đến 0,141 |
| `browse/subjects` | 0,174 | 0,110 đến 0,151 |
| `browse/titles`, `titles?from=g` | 0,017; 0,012 | 0,007 đến 0,015 |
| `browse/dates`, `dates?year=2020` | 0,012; 0,007 | 0,007 đến 0,026 |
| `authors/{key}/items`, `subjects/{id}/items` | 0,028; 0,018 | 0,008 đến 0,029 |
| `collections` (đếm gồm bộ con) | **0,82** | 0,002 đến 0,007 (giữ 30 giây trong bộ nhớ) |
| `collections/{id}` (gốc, 20.003 tài liệu) | 0,015 | 0,009 đến 0,011 |

Trang sâu (con trỏ ở giữa hoặc cuối danh sách): nhan đề 0,009 đến 0,013; năm 0,015 đến 0,017; tác giả 0,09 đến 0,13; chủ đề 0,34 đến 0,40; bộ sưu tập 0,006 đến 0,007.

Điều đo được và đã sửa: bản đầu của `collections` đếm bằng truy vấn con cho từng bộ (155 lần quét) mất **2,5 đến 10 giây, có lần quá hạn 10 giây trả 500**. Viết lại thành một lượt quét bảng gán (CTE đệ quy + đếm gộp) còn 0,6 đến 1,0 giây, vẫn sát ngưỡng "1 giây p95" của `repo-chuan.md` mục 10; nguyên nhân còn lại là phải quét 100.000 dòng gán rồi `count(DISTINCT)` trên 300.000 dòng. Vì vậy cây bộ sưu tập đã đếm được giữ 30 giây trong bộ nhớ mỗi trường (một truy vấn nặng mỗi 30 giây mỗi trường mỗi tiến trình API, số đếm có thể cũ tối đa 30 giây ngoài 60 giây của `Cache-Control`). Chưa làm bảng tổng hợp bằng việc nền (mục 5). Các câu khác không cần bảng tổng hợp.

Chỉ đo truy vấn PostgreSQL qua API, một người dùng; chưa đo đồng thời, chưa đo CSDL lớn hơn, chưa đo thời gian dựng chỉ mục trên bảng đang có tải.

## 5. Kiểm thử

`apps/api/test/browse.test.ts` (16 bài, PostgreSQL thật): con trỏ không lặp không sót (kể cả chèn thêm tài liệu giữa hai trang), thứ tự khoá, gộp tên khác dấu và hoa thường, authority, chữ đầu `0-9`/`khac`, chỉ tài liệu công khai (nháp và đã gỡ không lọt vào danh sách hay số đếm), tổ tiên, bộ con, tài liệu gồm bộ con, năm "không rõ" cuối cùng, hai trường không lẫn nhau, mã bộ sưu tập của trường khác 404, tham số và con trỏ sai 400, ETag 304.

## Đã làm

- `schema/21-browse.sql`, `verify/21-browse.sql`, migration 0004 (mở rộng) và 0005 (thu gọn); `migrate.mjs check` khớp.
- API `/v1/browse/*`, `/v1/collections*` như mục 1; module `repo-browse`, `catalog/public/browse.ts`.
- Trang `vi/duyet-kho/**` và `vi/bo-suu-tap/**`; liên kết "Duyệt kho" ở đầu trang.
- Bài thử API; đo 100.000 tài liệu (mục 4); công cụ dựng dữ liệu đo ở `tests/load/duyet-kho/`.

## Chưa làm

- Liên kết RSS và Atom ở trang bộ sưu tập (mục 4.2 của `repo-chuan.md`): feed là PR 3. Trang bộ sưu tập chưa có `<link rel="alternate">`.
- Bảng tổng hợp số đếm bộ sưu tập bằng việc nền (chỉ làm nếu đo thật vượt ngưỡng; hiện dùng bộ nhớ đệm 30 giây).
- Facets Tác giả, Chủ đề, Bộ sưu tập ở trang Tìm kiếm, và "Xem thêm" dẫn sang Duyệt kho (PR khác của Đợt A; cần tăng `INDEX_SCHEMA`).
- Số tài liệu ở từng lối vào của `/vi/duyet-kho` mới có cho Nhan đề (tổng) và Ngày (số năm), Bộ sưu tập (số bộ gốc); Tác giả và Chủ đề không có tổng riêng.
- Ô lọc nhanh và nhãn tiếng Anh; chế độ tối (không làm theo yêu cầu); `loading.tsx`, `error.tsx` riêng (chờ giao diện thống nhất).
- Bài thử trình duyệt và axe cho trang duyệt (`apps/web/test/`, `scripts/thu-chay.sh`): chưa viết; trang đã thử tay bằng `curl` trên máy chủ thật với dữ liệu 100.000 tài liệu (200, chuyển hướng slug, 404, con trỏ hỏng).
- Gộp tác giả viết khác nhau (cần authority thật, Đợt F); kiểm khoá tên với tên có chữ không phải Latin (khoá giữ nguyên chữ, vào mục "Khác").
- Đo đồng thời và đo thời gian tạo chỉ mục trên bảng `contribution` rất lớn đang có tải (migration 0004 tạo chỉ mục thường, chặn ghi trong lúc tạo).
