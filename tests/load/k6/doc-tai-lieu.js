import { cauHinh, NHIP, nhip } from './chung.js';

export { moTaiLieu } from './viec.js';

export const options = cauHinh(['trang_dau'], { doc_tai_lieu: nhip('moTaiLieu', NHIP.moTaiLieu, { thoiGianLuot: 2 }) }, NHIP.moTaiLieu);
