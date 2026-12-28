# Repository chuẩn, PR 4: facets Tác giả, Chủ đề, Bộ sưu tập ở Tìm kiếm

Thiết kế gốc: [repo-chuan.md](repo-chuan.md) mục 3.3 và 4.3. Tệp này ghi phần đã làm ở PR 4.

## Hành vi

- API `GET /v1/search` nhận thêm `author`, `subject`, `collection`, mỗi tham số lặp tối đa 10 lần.
  - `author`: khoá của trang Duyệt kho, `a:<mã authority>` hoặc `n:<name_key>` (người chưa có authority gộp theo khoá tên).
  - `subject`: mã authority của chủ đề. `collection`: mã bộ sưu tập, **gồm cả bộ con**.
  - Cùng nhóm thì hợp (chọn hai tác giả ra tài liệu của một trong hai), khác nhóm thì giao.
  - Khoá sai dạng: 400. Khoá đúng dạng nhưng không có tài liệu công khai: kết quả rỗng, không lộ tên.
- Phản hồi `facets` thêm `authors`, `subjects`, `collections`, mỗi mục `{ key, label, count }`:
  - 20 mục đầu theo số lượng (`FACET_SIZE`). Số đếm theo các bộ lọc KHÁC (như `kinds`, `units`): chọn trong nhóm không làm mất mục khác của chính nhóm.
  - Mục đang chọn luôn có mặt, đứng đầu, kể cả số 0 hay nằm ngoài 20 mục đầu (một phép đếm riêng cho mục đã chọn).
  - Nhãn đọc lại từ PostgreSQL (`CatalogReader.facetLabels`). Tác giả và chủ đề chỉ có nhãn khi còn tài liệu công khai; khoá không có nhãn thì bỏ.
- Chỉ mục: ba trường keyword mới `authorKeys`, `subjectKeys`, `collectionPath` (bộ sưu tập gán và mọi tổ tiên). `INDEX_SCHEMA` 3 lên 4, worker tự dựng lại từng trường.
  Trường `collections` cũ **giữ nguyên nghĩa** (chỉ bộ sưu tập gán thẳng): `scope` của LMS dựa vào nó.
- Giao diện `/vi/tim-kiem`: ba nhóm lọc mới cạnh Khoa, Năm, Ngôn ngữ; nhóm đủ 20 mục có liên kết "Xem thêm" sang `/vi/duyet-kho/tac-gia`, `/vi/duyet-kho/chu-de`, `/vi/bo-suu-tap`.
  Chế độ `simple` (OpenSearch hỏng): ẩn mọi bộ lọc, thông báo nói rõ bộ lọc tạm ẩn và chưa áp dụng.

## Trong lúc dựng lại chỉ mục

Chỉ mục bản 3 vẫn phục vụ đến khi bản 4 dựng xong (alias chuyển một lần). Trong thời gian đó tìm thường và `scope` của LMS chạy như cũ; lọc theo ba trường mới trả rỗng và nhóm lọc mới rỗng, không lỗi.
Khi chỉ mục mất hẳn hoặc OpenSearch hỏng thì tìm rơi về chế độ `simple` (PostgreSQL), LMS vẫn thấy kết quả. Bài thử `apps/api/test/search-facets.test.ts` kiểm cả ba tình huống.

## Đã làm

- `catalog-reader.ts`: `indexable` thêm ba trường (tổ tiên bằng CTE đệ quy), `facetLabels`.
- `discovery/instance-index.ts` (`INDEX_SCHEMA` 4), `query.ts` (bộ lọc, ba `aggs`, `FACET_SIZE`), `search.service.ts`, `search.controller.ts`.
- Web: `lib/catalog.ts`, `app/vi/tim-kiem/page.tsx`, một dòng CSS `.facet-more` ở `globals.css`.
- Bài thử `apps/api/test/search-facets.test.ts`: đếm, khoá dẫn được sang trang duyệt, số bên cạnh khớp số kết quả, đếm theo bộ lọc khác, mục chọn số 0 và ngoài 20 mục đầu, không lộ tên của tài liệu không công khai, hai trường không lẫn, tham số sai, `scope` LMS không gồm bộ con, OpenSearch hỏng, chỉ mục bản 3 rồi dựng lại.
- Bài `dspace.test.ts`, `integration.test.ts`, `hop-dong-lms.test.ts`, `search.test.ts` giữ nguyên, vẫn đạt.

## Chưa làm

- Đổi cha của một bộ sưu tập (hoặc gỡ bộ sưu tập) chưa kéo theo lập lại chỉ mục các tài liệu bên dưới, nên `collectionPath` của chúng cũ cho đến khi tài liệu được sửa hoặc chỉ mục dựng lại. Cần trigger trong `docs/database/schema/75-discovery.sql` kèm migration (lược đồ đã đóng băng), để PR riêng.
- Chưa có bài thử trình duyệt cho nhóm lọc mới (`apps/web/test/repo-chuan.mjs` thuộc phần sau, chỉ thêm vào `scripts/thu-chay.sh` khi người điều phối đồng ý).
- Chưa đo thời gian ba `aggs` mới trên kho 100.000 tài liệu.
- "Xem thêm" mở danh sách chung của trang Duyệt kho, chưa mang theo bộ lọc đang chọn.
- Nhãn mục theo tiếng Anh của bộ sưu tập (`name.en`) chưa dùng: giao diện chỉ tiếng Việt.
