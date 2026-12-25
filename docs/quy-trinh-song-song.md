# Quy trình làm song song

Đọc tệp này trước khi làm một tính năng. Mục đích: nhiều nhánh chạy cùng lúc mà hầu như không conflict. Lý do và nguồn tham khảo ở [làm song song](ke-hoach/lam-song-song.md); vùng tệp của từng thread ở [chia thread](ke-hoach/chia-thread.md).

## 1. Ba nguyên tắc

1. **Thêm tính năng là thêm tệp mới.** Không có danh sách chung nào phải sửa: module, vai trò, việc nền, menu, trang tài khoản, bảng và bài thử đều tự đăng ký (mục 2).
2. **Mỗi thread chỉ sửa vùng của mình.** Cần sửa tệp dùng chung thì báo người điều phối trước. Danh sách tệp dùng chung nằm ở một chỗ duy nhất, [`scripts/kiem-tep-dung-chung.mjs`](../scripts/kiem-tep-dung-chung.mjs); chạy nó để biết nhánh có đụng tệp nào không.
3. **Nhánh ngắn.** Sống một đến hai ngày, mỗi pull request một lát cắt chạy được, dưới khoảng 800 dòng mã không tính bài thử.

## 2. Thêm một phần thì đặt tệp ở đâu

| Cần thêm | Tạo tệp | Ghi chú |
|---|---|---|
| Module API | `apps/api/src/modules/<tên>/manifest.ts` | `export { XModule as default } from './public.js'`. Thiếu tệp này là lỗi ngay khi build |
| Vai trò | `export const roles` trong `manifest.ts` | Hiện ở màn hình phân quyền. Hai module khai trùng tên thì API không khởi động |
| Việc nền | `@BackgroundJob({ name, everyMs, scope })` trên phương thức của provider | `scope: 'tenant'` chạy lần lượt từng trường, `'global'` chạy một lần. Phải chịu được hai worker chạy cùng lúc |
| Hàm cho module khác gọi | `apps/api/src/modules/<tên>/public/<chủ đề>.ts` | Không thêm vào `public.ts` đã có. Import sâu hơn thì bài thử ranh giới báo lỗi |
| Menu, trang mở đầu của ứng dụng thủ thư | `apps/admin/src/features/<tên>/feature.ts` | `order` để cách nhau 10 cho dễ chèn. Trang vẫn đặt ở `apps/admin/src/app/<đường dẫn>/` |
| Phần trong trang tài khoản bạn đọc | `apps/web/src/features/<tên>/account-section.tsx` | Xuất `order` và một component máy chủ |
| Bảng CSDL | `docs/database/schema/NN-<tên>.sql` và `docs/database/verify/NN-<tên>.sql` | Xem mục 3 |
| Bài thử trình duyệt của ứng dụng thủ thư | `apps/admin/test/tinh-nang/<tên>.mjs` | Xuất một hàm mặc định; `tron-luong.mjs` chạy theo thứ tự tên |
| Đặc tả | `docs/dac-ta/<tên>.md` | Không đánh số. Cuối tệp ghi "Đã làm" và "Chưa làm" |

Mẫu để chép: module [`circulation`](../apps/api/src/modules/circulation/manifest.ts), menu [`quay`](../apps/admin/src/features/quay/feature.ts), trang tài khoản [`muon-tra`](../apps/web/src/features/muon-tra/account-section.tsx).

Các tệp `*.generated.ts` do `scripts/gen-registry.mjs` sinh ra mỗi lần dev, typecheck, build và test. Không sửa tay, không đưa vào git.

## 3. Bảng CSDL

- Lược đồ đã đóng băng: mỗi thay đổi ở `schema/` phải kèm một tệp [migration](database/migrations/README.md), viết theo kiểu mở rộng rồi thu gọn. `pnpm kiem-tra` báo nếu thiếu hoặc lệch.
- `NN` là **tầng**, không phải thứ tự thêm: chỉ được trỏ khoá ngoại tới bảng ở số nhỏ hơn. Số đã giữ cho từng thread ở [chia thread, mục 3](ke-hoach/chia-thread.md#3-giữ-chỗ-tên-để-không-trùng); hai tệp trùng số là lỗi ngay.
- Không viết `BEGIN`, `COMMIT`, không tự gọi `tenancy.protect` hay `GRANT` theo từng bảng: `99-bao-ve.sql` bật RLS và cấp quyền cho mọi bảng của mọi module. Bảng cần quyền hẹp hơn (chỉ thêm, dữ liệu riêng tư) thì xem cách làm ở `15-platform.sql` và `65-engagement.sql`.
- Tệp `verify` chỉ dựa vào dữ liệu của `00-nen.sql` và dữ liệu nó tự tạo, mã UUID bắt đầu bằng số của tệp, và chỉ đếm hay sửa dòng của mình. Có dữ liệu ở cả hai trường thì `99-ranh-gioi.sql` tự kiểm luôn ranh giới cho bảng mới.
- Hàm `SECURITY DEFINER` mới phải có người duyệt rồi mới thêm vào danh sách ở `verify/99-ranh-gioi.sql`.

```bash
pnpm db:verify 40
```

Lệnh trên chỉ chạy kiểm tra của tệp số 40; bỏ số thì chạy hết. CSDL tạm tự tạo và tự xoá.

## 4. Từ tách nhánh tới gộp

1. Tách nhánh từ `develop` mới nhất.
2. Viết đặc tả ở `docs/dac-ta/`. Có hợp đồng cho thread khác thì gộp phần `public/` trước.
3. Trong lúc làm, chạy `pnpm kiem-tra --nhanh`: kiểu, lược đồ, bài thử của phần đã đổi.
4. Xong thì gộp `develop` vào nhánh **một lần**, chạy `pnpm kiem-tra` đủ. Chưa đạt hết thì chưa mở pull request.
5. Hỏi người dùng, rồi mở pull request vào `develop`, điền đủ [mẫu](../.github/pull_request_template.md).
6. Người điều phối gộp lần lượt từng pull request, chạy lại `pnpm kiem-tra` trên `develop` sau mỗi lần gộp. Pull request đến sau thì gộp `develop` mới rồi chạy lại.

`README.md` và [tiến độ](12-tien-do.md) do người điều phối cập nhật khi gộp `develop` vào `main`. Nhánh tính năng không sửa hai tệp đó.

Tính năng chưa xong mà cần gộp thì giấu sau cờ theo trường (thread Sự kiện và thông báo làm phần này), không giữ nhánh mở lâu.

## 5. Khi vẫn conflict

- `pnpm-lock.yaml`: lấy bản của `develop` rồi chạy `pnpm install`, không sửa tay.
- Hai nhánh cùng cần sửa một tệp dùng chung: người điều phối cho một nhánh gộp trước, nhánh kia gộp `develop` rồi sửa tiếp.
- Cùng một loại conflict gặp lần thứ hai: báo người điều phối. Thường là còn một danh sách chung chưa tách.

## 6. Khi kiểm tra hỏng vì máy, không phải vì mã

- SeaweedFS báo "No writable volumes" hay `InternalError`: kho tệp thử đầy sau nhiều lần chạy. Xoá kho thử rồi chạy lại, dữ liệu thử trong đó sẽ mất:

```bash
docker compose rm -sfv seaweedfs && docker compose up -d --wait
```

- CI hỏng mà máy đạt: tải kho về một thư mục mới rồi chạy lại ở đó, thường do trên máy còn tệp cũ.
