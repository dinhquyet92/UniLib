import { cauHinh, NHIP, nhip } from './chung.js';

export { muonTra } from './viec.js';

export const options = cauHinh(['muon_tra'], { muon_tra: nhip('muonTra', NHIP.muonTra, { moiLuot: 2, thoiGianLuot: 1 }) }, NHIP.muonTra / 2);
