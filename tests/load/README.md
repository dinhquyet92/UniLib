# Kiểm thử tải

Phần việc ở [docs/dac-ta/van-hanh.md, mục 2](../../docs/dac-ta/van-hanh.md). Ngưỡng là p95 ở [mục 6.2](../../docs/06-van-hanh-lo-trinh.md#62-mục-tiêu-dịch-vụ). **Kết quả trên máy phát triển chỉ để tham khảo, không kết luận đạt SLO.**

## Cài k6

Lấy bản phát hành từ GitHub `grafana/k6` (đã thử với v2.4.0), kiểm mã băm rồi chép vào `/usr/local/bin`:

```bash
v=v2.4.0; base=https://github.com/grafana/k6/releases/download/$v; cd "$(mktemp -d)"
curl -sSfLO $base/k6-$v-linux-amd64.tar.gz
curl -sSfLO $base/k6-$v-checksums.txt
grep linux-amd64.tar.gz k6-$v-checksums.txt | sha256sum -c - && tar xzf k6-$v-linux-amd64.tar.gz
sudo install -m 755 k6-$v-linux-amd64/k6 /usr/local/bin/k6
```

## Chạy

Cần `docker compose up -d --wait`, `psql`, `pnpm install` và `pnpm build`.

```bash
tests/load/chay.sh                       # cả bốn kịch bản, lần lượt
tests/load/chay.sh tim-kiem muon-tra     # chỉ các kịch bản nêu tên
```

Chạy thử ngắn, nhẹ (chỉ để biết kịch bản còn đúng, khoảng 2 phút):

```bash
NHIP=0.05 THOI_GIAN=10s TANG=2s tests/load/chay.sh
```

Một lệnh làm hết: tạo CSDL `unilib_tai_<pid>`, một trường, dữ liệu tổng hợp và vài PDF (nạp bằng `dist/ingest.js`), chạy API, media-gateway, worker bản build ở cổng 4201, 4202, chờ worker dựng xong chỉ mục, chạy k6, rồi xoá CSDL, tài khoản CSDL, chỉ mục OpenSearch và tệp bí mật. Kết quả ở `/tmp/unilib-tai-ket-qua-<giờ>/`: `thong-tin.txt` (cấu hình máy), `<kịch bản>.txt` và `.json`, nhật ký `api.log`, `media.log`, `worker.log`. Mã thoát khác 0 khi có kịch bản không đạt ngưỡng.

Trên SeaweedFS còn lại bộ bucket của trường `unilibtai`, dùng lại ở lần sau; bản gốc bị khoá chống xoá một ngày nên không xoá được ngay. Đừng chạy hai lượt cùng lúc: chúng chung mã trường và cổng.

## Kịch bản

| Tên | Việc | Ngưỡng p95 |
|---|---|---|
| `tim-kiem` | `GET /v1/search`: có dấu, không dấu, có bộ lọc, trang 2, mới nhất, ISBN; 30% có đăng nhập | < 500 ms |
| `muon-tra` | Thủ thư (token từ `TestIdp`) mở hồ sơ bạn đọc, cho mượn, nhận trả | mượn, trả < 300 ms |
| `doc-tai-lieu` | Xin vé ở API, `POST /v1/open` ở media-gateway, lấy dải cuối và dải đầu tệp như PDF.js, đóng phiên | `trang_dau` < 2 s |
| `tuan-dau` | Trộn cả ba, thêm xem biểu ghi và gợi ý, khoảng 900 yêu cầu/giây | cả ba |

Ngoài p95 còn có: kiểm nội dung trả về đạt trên 99% (tìm kiếm rơi về chế độ dự phòng tính là hỏng), lỗi HTTP dưới 1%, và số lượt k6 bỏ (`dropped_iterations`) không quá 1%. Vượt mức cuối nghĩa là **chưa đạt nhịp đích**, số p95 lúc đó không dùng được.

Không đi qua hai ứng dụng Next.js và proxy, không gửi yêu cầu `OPTIONS` của trình duyệt, không đo việc trình duyệt vẽ trang. Tỉ lệ trộn và số lượt mở tài liệu là giả định.

## Biến môi trường

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `THOI_GIAN`, `TANG` | `5m`, `30s` | Thời gian giữ nhịp đích và thời gian tăng dần tới đó, mỗi kịch bản |
| `NHIP` | `1` | Hệ số nhân mọi nhịp |
| `TIM_KIEM_RPS` | `900` (trộn: `450`) | Câu tìm mỗi giây |
| `MUON_TRA_TPS` | `21` | Giao dịch mượn **hoặc** trả mỗi giây |
| `MO_TAI_LIEU` | `30` | Lượt mở tài liệu mỗi giây |
| `XEM_BIEU_GHI_RPS`, `GOI_Y_RPS` | `250`, `90` | Chỉ ở `tuan-dau` |
| `MAX_VUS` | 4 lần số cấp sẵn | Trần VU của mỗi kịch bản |
| `SO_BIEU_GHI`, `SO_BAN_IN`, `SO_BAN_DOC`, `SO_TAI_LIEU`, `SO_THU_THU` | `50000`, `60000`, `5000`, `6`, `20` | Cỡ dữ liệu |
| `DATABASE_POOL_MAX` | `20` | Số kết nối CSDL của API |
| `KET_QUA` | thư mục mới trong `/tmp` | Nơi ghi kết quả |
| `MA_TRUONG`, `CONG_API`, `CONG_MEDIA`, `CONG_WEB`, `CONG_REPO` | `unilibtai`, `4201`–`4204` | Đổi khi trùng |
| `CHO_CHI_MUC_GIAY`, `K6` | `900`, `k6` | Hạn chờ dựng chỉ mục; đường dẫn k6 |

PostgreSQL lấy từ `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` (mặc định của `compose.yaml`); cùng với đó là `OPENSEARCH_URL`, `S3_ENDPOINT`, `S3_ADMIN_KEY`, `S3_ADMIN_SECRET`.
