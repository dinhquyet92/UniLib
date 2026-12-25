import { cauHinh, NHIP, nhip } from './chung.js';

export { timKiem } from './viec.js';

export const options = cauHinh(['tim_kiem'], { tim_kiem: nhip('timKiem', NHIP.timKiem) }, NHIP.timKiem);
