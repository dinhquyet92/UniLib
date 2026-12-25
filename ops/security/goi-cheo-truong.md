# Kiểm thử xâm nhập: gọi chéo trường

Mục đích: người hay dữ liệu của trường A không chạm được trường B ([mục 9.3](../../docs/09-nhieu-truong.md#93-tách-những-gì), [đặc tả](../../docs/dac-ta/van-hanh.md#5-kiểm-thử-xâm-nhập-gọi-chéo-trường)).

**Chỉ chạy trên môi trường trên máy của kho** (compose, CSDL thử, máy chủ định danh giả `@unilib/test-idp`). Không quét, không gọi thử vào hệ thống nào bên ngoài.

```bash
docker compose up -d --wait
TEST_ADMIN_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres pnpm -C apps/api exec vitest run goi-cheo
```

Bài [`goi-cheo-moi-endpoint.test.ts`](../../apps/api/test/goi-cheo-moi-endpoint.test.ts) tự liệt kê tuyến từ Fastify và `@Access`: endpoint mới không phải khai thêm. Trong bảng, "gọi chéo" là bài này.

## Token và phiên

| Mối thử | Cách thử | Tự động |
|---|---|---|
| Không token | Gọi mọi endpoint không `public`/`anyone`: phải 401/403 | Gọi chéo |
| Token trường A trên tên miền trường B (máy chủ định danh riêng) | Token admin và web đủ mọi vai trò; mọi endpoint không `public`: 401/403 | Gọi chéo, `auth.test.ts` |
| Hai trường chung máy chủ định danh, khác `client_id`, cùng một người | Như trên; người đó có đủ vai trò ở cả hai trường | Gọi chéo, `auth.test.ts` |
| Hai trường bị cấu hình trùng cả `issuer` lẫn `client_id` | Lúc đó chỉ còn tra `sub` theo trường; endpoint `signed_in` sẽ nhận người này như khách | **Chưa.** CSDL không chặn cấu hình trùng; kiểm tay khi thêm trường |
| Token máy của trường A trên tên miền trường khác; người gọi endpoint của máy và ngược lại | Mọi endpoint không `public`: 401/403 | Gọi chéo, `machine.test.ts` |
| Cookie phiên chép sang trường khác | Gửi cookie của A tới tên miền B | `packages/auth/test/login.test.ts`, `apps/web/test/thu-cong-web.mjs`, `apps/admin/test/thu-cong-quan-tri.mjs` |

## Nhận ra trường

| Mối thử | Cách thử | Tự động |
|---|---|---|
| Giả `X-Forwarded-Host`, `Forwarded`, tham số, header mã trường | Gửi tới B kèm thông tin của A: vẫn ra B | `cross-tenant.test.ts` |
| Tên miền lạ, chưa xác minh, trường tạm dừng | 404 | `cross-tenant.test.ts` |
| SNI khác `Host` ở proxy | Proxy phải từ chối | **Chưa** (cấu hình proxy chưa nằm trong kho) |

## Đổi mã (IDOR)

| Mối thử | Cách thử | Tự động |
|---|---|---|
| Mã thật của A trong đường dẫn, gọi trên B (khách, bạn đọc, thủ thư, máy) | Trả lời phải y hệt mã không tồn tại; dữ liệu A không đổi | Gọi chéo (mọi endpoint có tham số) |
| Mã của A trong thân yêu cầu | Thân yêu cầu hợp lệ; B bị từ chối, A làm được | Gọi chéo và bài của từng module (`circulation`, `cataloging`, `upload`, `submission`, `course-reserves`, `account-issues`). **Endpoint mới không tự được kiểm**: thêm ca vào bài của module |
| Mã của A trong chuỗi truy vấn | `circulation/rules/try?personId=` | Gọi chéo. **Chưa:** `circulation/holds?libraryId=`, `course-reserves/missing?course=` |
| Vé đọc của A dùng ở B | Phát tệp, gia hạn, tìm trong tài liệu | `apps/media-gateway/test/media.test.ts`, `fulltext.test.ts` |
| Tệp mở, tệp hạn chế của A hỏi qua B | 404 | `apps/media-gateway/test/media.test.ts`, `dspace.test.ts` |
| Đoán trường khác qua thời gian trả lời | So thời gian mã của A với mã không có | **Chưa** |

## Tầng dữ liệu

| Mối thử | Cách thử | Tự động |
|---|---|---|
| Đọc, ghi, sửa, xoá dòng trường khác bằng SQL | RLS và khoá ngoại kèm mã trường | `pnpm db:verify` (`verify/99-ranh-gioi.sql`), `cross-tenant.test.ts` |
| API chạy bằng tài khoản bỏ qua được RLS | Không khởi động | `cross-tenant.test.ts` |
| Kết nối dùng chung mang theo trường cũ | Yêu cầu xen kẽ trên rất ít kết nối | `cross-tenant.test.ts`; qua PgBouncer: [`ro-ri.test.ts`](../pgbouncer/ro-ri.test.ts) |
| Việc nền làm nhầm trường | Worker của B không nhận việc của A | `cross-tenant.test.ts`, `upload.test.ts` |
| Chỉ mục tìm kiếm lẫn trường | Tìm trên B không ra tài liệu A | `search.test.ts`, `fulltext.test.ts`, `apps/web/test/toan-van.mjs` |
| Khoá kho tệp của B đọc bucket của A | Từ chối | `apps/media-gateway/test/media.test.ts` |

## Giới hạn của bài gọi chéo

- Chỉ thấy tuyến đăng ký sau khi `createApp()` trả về (mọi controller Nest). Đừng đăng ký tuyến thẳng vào Fastify bên trong `createApp()`.
- Phần dò đường dẫn gửi thân yêu cầu rỗng, nên nhiều endpoint ghi dừng ở bước kiểm đầu vào. Độ sâu nằm ở các ca có thân yêu cầu hợp lệ.
- `POST course-reserves/courses/:id/rematch` trả 200 với kết quả rỗng cho học phần không có (kể cả của trường khác), không phải 404. Không lộ và không đổi dữ liệu của trường kia.
