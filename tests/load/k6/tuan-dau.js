// Tuần đầu học kỳ: mọi việc cùng lúc, khoảng 900 yêu cầu/giây, trong đó 21 giao dịch mượn trả/giây.
// Tỉ lệ tìm, xem, gợi ý, mở tài liệu là giả định; thay bằng số thật khi có nhật ký của trường.
import { cauHinh, NHIP, nhip } from './chung.js';

export { goiY, moTaiLieu, muonTra, timKiem, xemBieuGhi } from './viec.js';

export const options = cauHinh(['tim_kiem', 'muon_tra', 'trang_dau'], {
  tim_kiem: nhip('timKiem', NHIP.tronTimKiem),
  xem_bieu_ghi: nhip('xemBieuGhi', NHIP.xemBieuGhi),
  goi_y: nhip('goiY', NHIP.goiY),
  muon_tra: nhip('muonTra', NHIP.muonTra, { moiLuot: 2, thoiGianLuot: 1 }),
  doc_tai_lieu: nhip('moTaiLieu', NHIP.moTaiLieu, { thoiGianLuot: 2 }),
}, NHIP.tronTimKiem + NHIP.xemBieuGhi + NHIP.goiY + NHIP.muonTra / 2 + NHIP.moTaiLieu);
