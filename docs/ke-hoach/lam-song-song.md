# Làm song song không conflict: nguyên nhân, cách làm, đặc tả phần nền

Viết ngày 24/12/2026. Áp dụng cho giai đoạn 2, 3, 4 ([kế hoạch](giai-doan-2-4.md), [chia thread](chia-thread.md)). Phần nền ở đây phải xong **trước** khi các thread tính năng chạy cùng lúc.

## 1. Nguyên nhân conflict ở PR 11 đến 16

Sáu nhánh (#11 đến #16) cùng tách từ một `develop`, làm cùng lúc, mỗi nhánh sửa 31 đến 61 tệp. Kết quả: **12 commit "gộp develop vào nhánh"**, và phải đổi số tài liệu ở bốn nhánh để khỏi trùng. Số đo từ lịch sử git (số nhánh, trong sáu, cùng sửa một tệp):

| Tệp | Nhánh cùng sửa | Vì sao ai cũng phải sửa |
|---|---|---|
| `docs/database/schema.sql`, `verify.sql` | 6/6 | Một tệp 1.500 và 730 dòng chứa mọi module; AGENTS.md dặn "thêm cuối tệp" nên mọi nhánh cùng chèn vào cuối |
| `README.md`, `docs/12-tien-do.md` | 6/6 | AGENTS.md bắt cập nhật tiến độ "trong cùng commit" |
| `apps/api/src/app.ts` | 5/6 | Một dòng `imports: [...]` dài, mỗi module thêm tên vào đúng dòng đó |
| `apps/admin/src/components/shell.tsx` | 5/6 | Mảng `PLACES` (menu) tập trung |
| `docs/02-chuc-nang.md` | 4/6 | Ghi "phần đã làm" của mọi tính năng |
| `apps/admin/src/app/page.tsx` | 4/6 | Trang chủ thủ thư liệt kê mọi tính năng |
| `apps/web/src/app/tai-khoan/page.tsx`, `apps/api/src/worker.ts`, `catalog/public.ts` | 3/6 | Danh sách tập trung (mục tài khoản, việc nền, export) |
| `apps/admin/test/tron-luong.mjs`, `docs/03-du-lieu.md` | 3/6 | Bài thử chung, mô tả dữ liệu chung |

Ba nguyên nhân gốc, không phải do các thread làm ẩu:

1. **Danh sách tập trung.** Muốn thêm một module phải sửa một dòng/một mảng dùng chung. Hai nhánh thêm vào cùng chỗ thì git không tự gộp được.
2. **Tệp nguyên khối.** `schema.sql` và `verify.sql` chứa mọi module; quy ước "thêm cuối tệp" làm cả sáu nhánh chèn vào cùng một vị trí.
3. **Quy trình bắt sửa tài liệu chung** trong mọi commit, và nhánh sống lâu (cả ngày) nên phải gộp develop nhiều lần.

Phần lớn là chỗ **đăng ký** (menu, module, mục), không phải logic nghiệp vụ: các module nghiệp vụ gần như không đụng nhau. Nên sửa ở chỗ đăng ký, không cần thiết kế lại kiến trúc lõi.

## 2. Cách các nơi khác xử lý, và cái nào hợp với UniLib

| Nguồn | Cách làm | Hợp với UniLib? |
|---|---|---|
| DORA, trunk-based development [1] | Nhánh sống tối đa vài giờ, gộp vào trunk ít nhất một lần mỗi ngày; nhánh dài làm merge phức tạp và nhiều conflict | **Có**: nhánh việc ≤ 1 đến 2 ngày, cắt tính năng lớn thành lát cắt nhỏ gộp dần |
| GitLab, [Solving GitLab's CHANGELOG conflict crisis](https://about.gitlab.com/blog/solving-gitlabs-changelog-conflict-crisis/) [2] | Mỗi thay đổi một tệp YAML riêng trong `CHANGELOG/unreleased`, công cụ gom lại khi phát hành, thay cho một tệp ai cũng sửa | **Có**: cùng bệnh với `docs/12-tien-do.md` và README. Mỗi tính năng ghi trạng thái trong **tài liệu của nó**; tệp tiến độ chung chỉ do một người cập nhật |
| Spring Boot, [`AutoConfiguration.imports`](https://docs.spring.io/spring-boot/reference/features/developing-auto-configuration.html) [3] | Mỗi module tự công bố mình bằng một tệp trong chính module; ứng dụng không phải liệt kê | **Có**: mỗi module/tính năng có một tệp manifest, trình sinh mã tự gom |
| Backstage, [feature discovery](https://backstage.io/docs/frontend-system/building-apps/installing-plugins) [4] | Cài plugin = thêm vào package; app tự phát hiện, không sửa mã app | **Có**: cùng ý với Spring. Dùng cho menu và mục trang chủ |
| Shopify, modular monolith + Packwerk [5] | Ranh giới module do công cụ kiểm; mỗi module có API công khai | **Đã có** (`public.ts`). Thêm: export mới vào tệp con để `public.ts` không thành điểm nóng |
| GitHub merge queue [6] | Kiểm PR trên đầu nhánh mới nhất trước khi gộp, chặn conflict "ngầm" | **Không dùng được**: chỉ có cho kho của tổ chức; kho cá nhân (`dinhquyet92`) không hỗ trợ. Thay bằng: gộp tuần tự, sau mỗi lần gộp chạy lại kiểm tra đầy đủ trên `develop` (bước 3 trong AGENTS.md đã có) |

Không chọn: chuyển sang microservices hoặc nhiều kho (đã loại ở [tài liệu 1](../01-kien-truc.md)); Bazel/monorepo tool; stacked PR chuyên dụng (Sapling, Graphite): thêm công cụ cho nhóm nhỏ, chưa cần. Cái chưa chắc: số liệu "bao nhiêu nhánh cùng lúc là vừa" của DORA là từ khảo sát 2016 và 2017, lấy làm hướng chứ không phải ngưỡng cứng.

## 3. Quy tắc làm việc (áp dụng ngay, không cần mã)

1. **Mỗi thread sở hữu một vùng tệp** (cột "Sở hữu" ở [chia thread](chia-thread.md)). Sửa ngoài vùng của mình chỉ khi có trong cột "Được chạm" và theo đúng cách đã ghi.
2. **Tệp đóng băng** (chỉ thread Nền được sửa, đến khi hết giai đoạn): `apps/api/src/app.ts`, `worker.ts`, `apps/admin/src/components/shell.tsx`, `apps/admin/src/app/page.tsx`, `apps/web/src/app/tai-khoan/page.tsx`, `docs/12-tien-do.md`, `README.md`, tệp `00` và `99` của lược đồ. Danh sách đủ, và là nơi duy nhất cần sửa khi đổi, ở `scripts/kiem-tep-dung-chung.mjs`. Cần thêm gì vào đó thì dùng cơ chế đăng ký ở mục 4.
3. **Tài liệu**: tính năng mới viết `docs/dac-ta/<tên-module>.md`, **không đánh số** (đã phải đổi số ở bốn nhánh). Trạng thái "đã làm/chưa làm" nằm ở cuối chính tệp đó. Không sửa `docs/02-chuc-nang.md`, `docs/03-du-lieu.md` từ nhánh tính năng; chỉ tài liệu của mình. Người điều phối cập nhật `docs/12-tien-do.md` và README khi gộp `develop` vào `main`.
4. **Nhánh ngắn.** Tách từ `develop` mới nhất; mỗi PR một lát cắt chạy được (dưới khoảng 800 dòng mã, không tính bài thử); gộp `develop` vào nhánh một lần ngay trước khi mở PR, không gộp liên tục. Tính năng chưa xong thì giấu sau cờ theo trường (mục 4.4), không giữ nhánh mở lâu.
5. **Thứ tự gộp** do người điều phối: lần lượt từng PR vào `develop`, sau mỗi lần gộp chạy lại toàn bộ kiểm tra (`pnpm kiem-tra`). PR sau gộp `develop` mới, chạy lại phần đụng tới, rồi mới tới lượt.
6. **Tệp dùng chung ghi trong mô tả PR**: mục "Tệp dùng chung đã sửa" (thường là "không"). Có script kiểm (mục 4.3).

## 4. Đặc tả kỹ thuật phần nền

Làm theo bốn việc, **theo thứ tự**. N1 đến N3 chung một PR, mỗi việc commit riêng; N4 PR riêng. N1 đến N3 do một thread (thread Nền), N4 do thread Sự kiện. Khi N1 và N2 chưa gộp thì chưa mở các thread tính năng sửa module (xem [kế hoạch](giai-doan-2-4.md#4-thứ-tự-và-cổng-gộp)).

### 4.1. N1: đăng ký tự động, không sửa tệp dùng chung

**Mục tiêu:** thêm một module/tính năng chỉ bằng cách **thêm tệp mới**, không sửa tệp nào đã có.

**API (NestJS).**
- Mỗi module có `apps/api/src/modules/<tên>/manifest.ts` xuất module Nest (`default`) và vai trò của nó (`roles`).
- `scripts/gen-registry.mjs` quét `modules/*/manifest.ts` (sắp theo tên) và ghi `apps/api/src/modules.generated.ts`. Tệp sinh **không commit**. Thư mục thiếu `manifest.ts` thì báo lỗi ngay, không âm thầm bỏ qua.
- `app.ts` nạp module lõi (`tenancy`, `auth`) viết tay cùng mọi module trong danh sách sinh ra.
- **Việc nền**: `@BackgroundJob({ name, everyMs, scope: 'tenant' | 'global', drain? })` đặt trên **phương thức** của provider. Worker dùng `DiscoveryService` của Nest để tìm, mỗi việc một vòng riêng nên việc chậm không bắt việc khác chờ. Giữ nhịp cũ và lệnh `--reindex`.
- **Vai trò**: `RoleRegistry` dựng từ `roles` của các manifest; khai trùng tên thì API không khởi động.
- **Export công khai**: giữ `public.ts` cũ nguyên. Export mới đặt ở `modules/<tên>/public/<chủ-đề>.ts`; `boundaries.test.ts` chấp nhận cả hai, vẫn cấm import sâu hơn.

**Giao diện.**
- Admin: mỗi tính năng có `apps/admin/src/features/<tên>/feature.ts` xuất `nav` (mục menu) và tuỳ chọn `home` (trang mở đầu theo vai trò). `shell.tsx` và `app/page.tsx` đọc từ `features.generated.ts`. Tuyến vẫn theo quy ước thư mục của Next.js.
- Web: `apps/web/src/features/<tên>/account-section.tsx` (component máy chủ, kèm `order`) cho trang tài khoản.
- Bài thử trình duyệt: `apps/admin/test/tinh-nang/<tên>.mjs`, `tron-luong.mjs` tự chạy hết.
- `pnpm gen` nằm trong `dev`, `typecheck`, `build` của từng ứng dụng, và đầu lệnh `pnpm packages` ở gốc để có đủ tệp trước khi các gói chạy song song; `vitest` tự sinh lúc bắt đầu. Không ai phải nhớ chạy tay.

**Kiểm nhận.** `pnpm typecheck`, `pnpm build`, `pnpm test`, `verify.sql`, `thu-chay.sh` cho kết quả như trước (develop hiện: typecheck đạt, `verify.sql` 149 OK, api 239 bài đạt, chưa tính ba tệp thử cần file-processor và SeaweedFS mà máy kiểm không dựng được); menu, trang chủ, tài khoản, việc nền giống hệt; thêm một module giả trong bài thử (thư mục tạm) và thấy nó tự được nạp mà không sửa tệp nào.

### 4.2. N2: tách lược đồ và kiểm tra theo module

**Mục tiêu:** hai nhánh thêm bảng cho hai module khác nhau không bao giờ sửa cùng một tệp.

- `docs/database/schema/NN-<module>.sql` và `docs/database/verify/NN-<module>.sql`. Số `NN` là **tầng phụ thuộc**, không phải thứ tự thêm: `00` tenancy, `10` iam, `15` platform, `20` catalog, `30` repository, `35` access, `40` circulation, `50` course, `60` space, `65` engagement, `75` discovery, `99` bảo vệ; module mới chọn số trống trong tầng của nó (vd. `45-acquisition`, `55-notification`). Module chỉ tham chiếu bảng ở tầng thấp hơn; nạp sai thứ tự, trùng số hay thiếu tệp `verify` cùng số là lỗi ngay.
- Phần cắt ngang (`tenancy.protect_all()`, cấp quyền, vai trò, `purge_tenant`) ở `99-bao-ve.sql`, nạp sau cùng và áp cho mọi schema nghiệp vụ tìm thấy, nên module mới không phải sửa tệp này.
- `scripts/db.mjs`: `pnpm db:schema` in tệp nối theo thứ tự tên, `pnpm db:apply <tên CSDL>` nạp, `pnpm db:verify [số]` chạy kiểm tra trên CSDL tạm. `verify/00-nen.sql` (hàm `must_be`, `must_fail`, hai trường mẫu) luôn chạy trước; mã UUID của dữ liệu thử bắt đầu bằng số của tệp để không đụng nhau. `verify/99-ranh-gioi.sql` đếm ranh giới ở mọi bảng, kể cả bảng thêm sau.
- `docs/database/schema.sql` và `verify.sql` **bỏ khỏi kho** (nếu giữ bản nối thì lại thành tệp ai cũng sửa).
- Chưa làm migration: AGENTS.md ghi lược đồ là bản cài mới vì chưa cài ở đâu. **Ngay trước lần cài đầu tiên** (cổng giai đoạn 1) đóng băng lược đồ làm bản gốc và chuyển sang migration mở rộng rồi thu gọn như [mục 6.1](../06-van-hanh-lo-trinh.md#61-triển-khai); việc này nằm ở thread Vận hành.

**Kiểm nhận (quan trọng, vì là cắt tệp cơ học).** Trên CSDL trống, `pg_dump --schema-only` của bản tách **giống hệt** bản nguyên khối trước khi cắt (so sau khi sắp xếp, không còn khác biệt); `verify` chạy cùng số kiểm tra OK (149) và không FAIL; `pnpm test` như trước. Chạy `psql -f` từng tệp theo thứ tự trên CSDL trống không lỗi.

### 4.3. N3: quy trình và rào chắn

- `docs/quy-trinh-song-song.md`: nội dung mục 3 rút gọn cho thread tính năng đọc đầu tiên; AGENTS.md bỏ câu "cập nhật docs/12-tien-do.md trong cùng commit" và trỏ sang đây.
- `.github/pull_request_template.md`: mục "Tệp dùng chung đã sửa", "Đã chạy" (liệt kê từng lệnh và kết quả), "Chưa kiểm tra được".
- `pnpm kiem-tra`: một lệnh chạy đúng chuỗi trong mục "Kiểm tra trước khi đẩy" của AGENTS.md, vì CI GitHub hay không chạy được. Có cờ `--nhanh` (typecheck, `verify`, bài thử của phần đã đổi).
- `scripts/kiem-tep-dung-chung.mjs`: so với `develop`, báo nếu nhánh sửa tệp trong danh sách đóng băng. Chạy trong `pnpm kiem-tra`. Chỉ là cảnh báo cho người, không thay cho review.
- Trong cùng PR: gộp quy tắc tài liệu (mục 3, điểm 3) vào AGENTS.md; `docs/12-tien-do.md` chuyển thành bảng tóm tắt theo giai đoạn, trỏ tới tài liệu từng tính năng.

### 4.4. N4: nền sự kiện, cờ tính năng theo trường (thread Sự kiện)

Giai đoạn 2, 3, 4 đều cần thứ [mục 4.6](../04-tich-hop.md) đã hứa nhưng mã chưa có: bảng `platform.outbox` có và `circulation`, `repository` đã ghi vào đó, nhưng **chưa có ai đọc ra**.

- **Relay**: việc nền toàn cục lấy lô `published_at IS NULL` theo từng trường (`FOR UPDATE SKIP LOCKED`), gọi các consumer đã đăng ký, đánh dấu đã phát. Consumer đăng ký bằng `@EventConsumer({ name, types: ['vn.edu.unilib.loan.*.v1'] })` trên provider (cùng cơ chế khám phá của N1). Giao **ít nhất một lần**; khử trùng bằng `platform.inbox` (có sẵn) theo `(consumer, event_id)` trong cùng giao dịch xử lý. Bắt đầu bằng thực thi trong tiến trình worker; chưa cần BullMQ/Valkey cho việc này (thêm khi có consumer chậm), giữ tên giao diện để thay sau.
- **Danh mục sự kiện** ở `packages/contracts` (kiểu TypeScript cho từng `type`, đánh phiên bản `.v1`): thread nào phát sự kiện thì thêm kiểu của mình vào **tệp riêng** `packages/contracts/src/events/<module>.ts`; tệp `index.ts` sinh tự động như N1.
- **Webhook gửi ra** theo [mục 4.6](../04-tich-hop.md) (ký HMAC, thử lại, hàng đợi lỗi): làm trong cùng thread, sau relay.
- **Cờ tính năng theo trường**: bảng `platform.feature (tenant_id, key, enabled, config jsonb)`, đọc qua `Features.isOn('assistant')`; mặc định tắt, bật ở màn hình quản trị trường. Dùng cho trợ lý AI, đặt phòng, tính năng thử nghiệm: thay cho nhánh mở lâu.
- **Nhật ký tìm kiếm ẩn danh** (`discovery.search_log`: truy vấn đã chuẩn hoá, số kết quả, thời điểm, nhóm bạn đọc; **không có `person_id`**; gộp thống kê và xoá chi tiết sau 90 ngày theo [mục 3.4](../03-du-lieu.md#34-vòng-đời-dữ-liệu-cá-nhân)). Phải bắt đầu ghi sớm vì dữ liệu cho phân tích giai đoạn 3 không dựng lại được.

**Kiểm nhận.** Sự kiện `loan.created` do `circulation` ghi ra được một consumer thử nhận đúng một lần dù relay chạy hai bản và dù consumer lỗi giữa chừng rồi chạy lại; sự kiện của trường A không bao giờ vào ngữ cảnh trường B; bài thử mới trong `verify` và `apps/api/test`.

### 4.5. Đã làm N1 đến N3, khác bản đặc tả đầu ở đâu

Bốn mục trên đã sửa theo mã thật. Những chỗ khác với bản viết đầu tiên và lý do:

| Bản đầu | Đã làm | Vì sao |
|---|---|---|
| Ba PR cho N1, N2, N3 | Một PR, commit riêng từng việc | Ba phần cùng sửa `ci.yml`, `AGENTS.md`; hạn chế số nhánh |
| Hook `pre*` để sinh mã | `pnpm gen &&` trong từng lệnh | Đọc `package.json` là thấy ngay, không phụ thuộc cấu hình pnpm; cùng kiểu với `chep-pdfjs` đang có |
| `RoleRegistry.register()` trong `onModuleInit` | Khai `roles` trong manifest | Không phụ thuộc thứ tự khởi động, kiểm trùng được ngay |
| `home` là thẻ ở trang chủ | `home` là trang mở đầu theo vai trò | Trang chủ thủ thư thật ra là lệnh chuyển trang, không có thẻ |
| Tầng `70` cho platform | `15` | Module khác gọi hàm của `platform` nên nó phải nạp trước |
| Tầng `90` cho phần bảo vệ | `99` | Số 95 đã giữ cho T14, phần bảo vệ phải nạp sau cùng |
| Không nhắc danh sách cấp quyền | Cấp quyền theo mọi schema nghiệp vụ | Bản cũ liệt kê tên schema, module nào thêm cũng phải sửa |
| `00-helpers.sql` và `00-fixture.sql` | Một tệp `00-nen.sql` | Hai phần luôn đi cùng nhau, và mỗi số chỉ một tệp |

`pg_dump --schema-only` trước và sau khi tách giống hệt nhau; sau đó sửa có chủ ý một hàm (`tenancy.protect`: bảng đã có policy riêng thì giữ policy đó, thay cho danh sách tên bảng viết cứng). `verify` vẫn 149 kiểm tra đạt.

## 5. Rủi ro của chính phần nền

| Rủi ro | Cách giảm |
|---|---|
| Cắt `schema.sql` sai làm mất ràng buộc | So sánh `pg_dump --schema-only` trước và sau; `verify` phải ra đúng 149 OK |
| Tệp sinh bị quên chạy, build ở máy khác lỗi | `pnpm gen` nằm sẵn trong `dev`, `typecheck`, `build`, `test`; CI và `pnpm kiem-tra` thất bại rõ ràng nếu thiếu |
| Trong lúc thread Nền làm, thread khác gộp vào tệp đang bị chuyển | **Đóng băng**: trong thời gian N1 đến N3 chỉ thread Nền được gộp vào `develop` các tệp ở danh sách đóng băng; các thread khác chờ (dự kiến khoảng một ngày) |
| Cơ chế khám phá che mất lỗi (module thiếu `manifest.ts` thì không được nạp) | Bài thử đếm: số thư mục trong `modules/` phải bằng số module được nạp |

## Nguồn

1. [DORA: Trunk-based development](https://dora.dev/capabilities/trunk-based-development/)
2. [GitLab: Solving GitLab's CHANGELOG conflict crisis](https://about.gitlab.com/blog/solving-gitlabs-changelog-conflict-crisis/)
3. [Spring Boot: Creating your own auto-configuration](https://docs.spring.io/spring-boot/reference/features/developing-auto-configuration.html)
4. [Backstage: Installing plugins (frontend system)](https://backstage.io/docs/frontend-system/building-apps/installing-plugins)
5. [Shopify Engineering: Packwerk](https://shopify.engineering/a-packwerk-retrospective), đã dẫn ở [tài liệu 1](../01-kien-truc.md)
6. [GitHub Docs: Merging a pull request with a merge queue](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue) (chỉ kho của tổ chức, không phải kho cá nhân)
