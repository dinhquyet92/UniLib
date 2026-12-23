# 7. Lưu trữ tệp với SeaweedFS

Toàn bộ tệp (bản gốc, bản đọc, ảnh trang, audio, video) nằm ở SeaweedFS. PostgreSQL chỉ giữ siêu dữ liệu và `storage_key`.

Ứng dụng nói chuyện **chỉ qua S3 API**, trong một adapter duy nhất `ObjectStorage`. Không gọi filer API trực tiếp, để vẫn đổi được kho sau này.

## 7.1. Bucket

Mỗi trường có một bộ bucket và danh tính riêng. Các tên `unilib-*` dưới đây là tên mẫu; khi chạy, `unilib` được thay bằng mã trường ([mục 9.3](09-nhieu-truong.md#93-tách-những-gì)).

| Bucket | Nội dung | Ai được dùng | Chính sách |
|---|---|---|---|
| `unilib-quarantine` | Tệp vừa nộp, chưa quét | `upload`: chỉ ghi. `worker`: đọc, xoá | Tự xoá sau 7 ngày |
| `unilib-originals` | Bản gốc để bảo quản | `worker`: đọc, ghi | Object Lock COMPLIANCE 30 ngày, có phiên bản |
| `unilib-serving` | Bản đọc, ảnh trang, HLS, ảnh bìa | `media`: chỉ đọc. `worker`: đọc, ghi | Dựng lại được từ bản gốc |

Object Lock **phải bật khi tạo bucket**, không thêm sau được. Bật nó cũng tự bật phiên bản hoá.

Khoá tệp trong kho có dạng `{digital_object_id}/{version}/{role}`, không chứa tên người, mã sinh viên hay nhan đề. Tên tệp gốc lưu trong CSDL.

```mermaid
flowchart LR
  u[Trình duyệt] -- từng phần 8 MB --> a[API] --> q[(unilib-quarantine)]
  q --> w[Worker + bộ xử lý cách ly]
  w -- bản gốc sạch --> o[(unilib-originals)]
  w -- bản đọc, ảnh trang --> s[(unilib-serving)]
  s --> m[Media Gateway] --> r[Bạn đọc]
  o -- filer.backup --> b[(Địa điểm khác)]
  s -.-> b
```

## 7.2. Cụm và dung lượng

| Thành phần | Số lượng | Ghi chú |
|---|---|---|
| Volume server | **4** máy | Mỗi máy 3 × 4 TB HDD; chỉ mục trên SSD |
| Master | 3 | Chạy chung trên 3 trong 4 máy; cần số lẻ để bầu chọn |
| Filer + S3 gateway | 2 | Sau proxy nội bộ; không giữ trạng thái khi siêu dữ liệu nằm ở PostgreSQL |
| Siêu dữ liệu filer | PostgreSQL (`postgres2`) | CSDL `seaweedfs` riêng, tài khoản riêng, không chung CSDL với `unilib` |

**Vì sao 4 máy, không phải 2 hay 3.** Tôi đã thử cụm 2 máy với nhân bản `001`: tắt một máy thì **đọc vẫn đủ, nhưng không ghi được nữa** vì không còn chỗ đặt bản thứ hai.
Mã xoá 10+4 cũng cần từ 4 máy: 14 mảnh chia thành 4-4-3-3, mất một máy là mất tối đa 4 mảnh, vẫn đọc được. Với 3 máy là 5-5-4, mất một máy có thể mất dữ liệu.

| Dữ liệu | Cách bảo vệ | Hệ số | Dung lượng thô |
|---|---|---|---|
| Bản đọc, 5 TB | Nhân bản `001` (2 bản, khác máy) | 2,0 | 10 TB |
| Bản gốc, 10 TB | `001` lúc mới ghi, chuyển mã xoá 10+4 khi volume đầy và nguội | 1,4 | 14 TB |
| **Tổng** | | | **24 TB** trên 48 TB thô |

Còn trống một nửa là chủ ý: đủ chỗ cho tăng trưởng, cho dữ liệu chưa kịp chuyển mã xoá, và cho việc dựng lại khi mất một máy (36 TB còn lại).

## 7.3. Kết nối từ NestJS

```ts
import { S3Client } from '@aws-sdk/client-s3';

export const s3 = new S3Client({
  endpoint: config.storage.endpoint,      // https://s3.internal...
  region: 'us-east-1',                    // SeaweedFS không dùng, SDK bắt buộc có
  forcePathStyle: true,
  requestChecksumCalculation: 'WHEN_REQUIRED',
  credentials: config.storage.credentials,
});
```

Dòng `requestChecksumCalculation` là bắt buộc nếu sau này dùng URL ký sẵn. Mặc định AWS SDK v3 tính checksum của thân **rỗng** lúc ký rồi đưa vào URL, nên khi trình duyệt tải tệp thật lên sẽ nhận
`400 BadDigest`. Toàn vẹn vẫn được bảo đảm: worker tính SHA-256 và ghi vào `repository.file`.

Tải lên từ trình duyệt đi qua API, không đi thẳng vào kho, nên SeaweedFS không cần tên miền công khai và UniLib không dùng URL ký sẵn. Mỗi phần 8 MB là một tệp `{upload_id}/{n}` ở `unilib-quarantine`; đứt mạng chỉ phải gửi lại một phần. Tổng cỡ tệp khai lúc mở lượt tải, tối đa 200 MB, bằng giới hạn của máy quét virus. Worker nối các phần theo thứ tự khi đọc.

Adapter này là `packages/storage`. `scripts/tao-kho-tep.mjs <mã trường>` tạo ba bucket, các chính sách ở mục 7.1 và ba danh tính `upload`, `worker`, `media` của trường, chạy lại được. SeaweedFS mặc định khoá API tạo danh tính, cần `-s3.iam.readOnly=false`; chỉ khoá `admin` gọi được.

## 7.4. Bảo mật

> **Cấu hình mặc định không an toàn.** Quyền S3 chỉ có hiệu lực ở cổng S3. Khi thử với cấu hình mặc định, cổng filer cho phép ghi tệp, và **xoá cả bản gốc đang bị Object Lock**, mà không cần
> khoá nào. Object Lock là luật của tầng S3, không phải của ổ đĩa.

Bắt buộc trước khi có dữ liệu thật:

1. **JWT nội bộ** trong `security.toml` trên mọi thành phần: `jwt.signing`, `jwt.signing.read`, `jwt.filer_signing`, `jwt.filer_signing.read`. Sau khi bật, các yêu cầu trên trả 401.
2. **mTLS cho gRPC.** JWT không che cổng gRPC: khi thử, `weed shell` không có khoá vẫn liệt kê được bucket. Cấu hình phần `[grpc]` với chứng thư nội bộ.
3. **Tường lửa.** Chỉ proxy, `worker` và `media-gateway` chạm được cổng S3. Cổng master, volume, filer chỉ mở giữa các máy SeaweedFS.
4. **Bốn danh tính S3 riêng**: `upload`, `media`, `worker`, `admin`. Khoá `admin` không nằm trong bất kỳ ứng dụng nào.
5. **Mã hoá lưu trữ.** SSE-S3 **tắt** nếu chưa đặt khoá ở `[s3.sse]`. Khoá này nằm trong Vault và có bản sao ngoại tuyến: mất khoá là mất dữ liệu.
6. Khoá không để trong ảnh container hay kho mã nguồn; xoay hằng năm.

## 7.5. Sao lưu

Nhân bản và mã xoá chống hỏng ổ, **không chống** xoá nhầm, mã độc tống tiền hay cháy phòng máy.

| Đối tượng | Cách làm |
|---|---|
| Nội dung tệp | `weed filer.backup` chạy liên tục sang địa điểm khác. Không bật `-doDeleteFiles`, để lệnh xoá không lan sang bản sao |
| Bản sao | Tài khoản và quản trị viên tách khỏi cụm chính, có khoá chống xoá riêng của nơi lưu |
| Siêu dữ liệu filer | Theo bản sao lưu PostgreSQL; thêm `fs.meta.save` hằng ngày |

Ba điều dễ quên:

- **Phụ thuộc vòng.** Siêu dữ liệu của SeaweedFS nằm trong PostgreSQL, nên **không được để bản sao lưu PostgreSQL duy nhất trong chính SeaweedFS**. Mất PostgreSQL sẽ mất luôn đường tới bản sao lưu của nó.
- **Khôi phục về quá khứ** làm siêu dữ liệu lệch với tệp. Tạm dừng dọn rác trước khi khôi phục, sau đó chạy `volume.fsck` để tìm tệp mồ côi và tệp thiếu.
- **Đối chiếu hằng tháng**: lấy mẫu trong `repository.file`, tải về từ bản sao và so SHA-256.

## 7.6. Vận hành định kỳ

Bản cộng đồng tự giới thiệu rằng tính năng tự phục hồi thuộc bản Enterprise, nên các việc sau phải được đặt lịch và giám sát:

| Việc | Lệnh trong `weed shell` | Tần suất |
|---|---|---|
| Bù bản sao thiếu | `volume.fix.replication` | Mỗi giờ |
| Dựng lại mảnh mã xoá thiếu | `ec.rebuild` | Hằng ngày |
| Phát hiện dữ liệu hỏng ngầm | `volume.scrub`, `ec.scrub` | Hằng tuần, ngoài giờ |
| Chuyển volume nguội sang mã xoá | `ec.encode` | Hằng tuần |
| Dọn phần tải lên dở | `s3.clean.uploads` | Hằng ngày |
| Tìm tệp mồ côi | `volume.fsck` | Hằng tháng, chỉ báo cáo |

Cảnh báo khi: volume thiếu bản sao quá 1 giờ, dung lượng trên 70%, `filer.backup` trễ quá 1 giờ, master mất leader.

Nâng cấp: thử trên `staging` với bộ kiểm tra S3 trước, nâng từng máy, không nhảy nhiều phiên bản. SeaweedFS phát hành dày, nên cố định phiên bản và nâng theo quý trừ bản vá bảo mật.

## 7.7. Những gì đã kiểm chứng

Thử ngày 22/12/2026 với SeaweedFS 4.59, build từ mã nguồn (commit `b99511b`), 1 master, 2 volume server, 1 filer trên cùng một máy, siêu dữ liệu LevelDB.

| Kiểm tra | Kết quả |
|---|---|
| 16 kiểm tra S3: URL ký sẵn (hết hạn, bị sửa đều bị chặn), tải nhiều phần, đọc theo dải byte, sao chép giữa bucket, phiên bản, quyền của từng danh tính, SSE-S3 | 16/16 đạt với cấu hình ở trên |
| Quản trị viên xoá bản đang khoá qua S3 | Bị chặn |
| Xoá bản đang khoá qua cổng filer | Xoá được khi chưa bật JWT; 401 sau khi bật |
| Tắt 1 trong 2 volume server | Đọc đủ 3/3 tệp; không ghi được |

Thử thêm ngày 23/12/2026 với ảnh phát hành 4.59 của `compose.yaml`, qua chính mã của UniLib: danh tính `media` của một trường chỉ đọc được tệp trong bucket phục vụ của trường đó; liệt kê, ghi, đọc bản gốc, đọc bucket trường khác và gọi không khoá đều bị chặn.

**Chưa thử:** cụm 4 máy thật, siêu dữ liệu trên PostgreSQL, mã xoá, `filer.backup`, mTLS, tự xoá theo hạn ở bucket cách ly, hiệu năng dưới tải. Đây là danh sách việc của giai đoạn 0. Dùng phiên bản phát hành chính thức, không dùng bản build từ commit.
