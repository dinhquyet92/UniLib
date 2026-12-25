// Phần dùng chung của các kịch bản: dữ liệu do chay.mjs chuẩn bị, nhịp đích, ngưỡng.
import { SharedArray } from 'k6/data';

const doc = () => JSON.parse(open(__ENV.DU_LIEU));
const mang = (ten) => new SharedArray(ten, () => doc()[ten]);
export const chuDe = mang('chuDe');
export const taiLieu = mang('taiLieu');
export const isbn = mang('isbn');
export const banDoc = mang('banDoc');
export const maVach = mang('maVach');
export const tokenThuThu = mang('tokenThuThu');
export const tokenBanDoc = mang('tokenBanDoc');
export const { api, goc, hosts } = (() => {
  const { api: a, goc: g, hosts: h } = doc();
  return { api: a, goc: g, hosts: h };
})();

const so = (ten, macDinh) => Number(__ENV[ten] || macDinh);
const giay = (chu) => {
  const phan = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(chu);
  if (!phan || !chu) throw new Error(`Thời gian "${chu}" phải có dạng 30s, 5m, 1m30s`);
  return (Number(phan[1]) || 0) * 3600 + (Number(phan[2]) || 0) * 60 + (Number(phan[3]) || 0);
};
export const THOI_GIAN = __ENV.THOI_GIAN || '5m';
export const TANG = __ENV.TANG || '30s';
const HE_SO = so('NHIP', 1);

/** Nhịp đích = 3 lần đỉnh giả định (docs/01 mục 1.2). NHIP nhân mọi nhịp: NHIP=0.1 là 10%. */
export const NHIP = {
  timKiem: so('TIM_KIEM_RPS', 900) * HE_SO,
  muonTra: so('MUON_TRA_TPS', 21) * HE_SO, // mỗi lượt mượn hoặc trả là một giao dịch
  moTaiLieu: so('MO_TAI_LIEU', 30) * HE_SO, // lượt mở mỗi giây; giả định, docs không cho số
  // Chỉ dùng cho kịch bản trộn: cộng với phần trên ra khoảng 900 yêu cầu/giây.
  tronTimKiem: so('TIM_KIEM_RPS', 450) * HE_SO,
  xemBieuGhi: so('XEM_BIEU_GHI_RPS', 250) * HE_SO,
  goiY: so('GOI_Y_RPS', 90) * HE_SO,
};

/**
 * Arrival-rate: nhịp gửi không phụ thuộc máy chủ trả lời nhanh hay chậm. moiLuot: mỗi lượt là mấy đơn vị của nhịp.
 * thoiGianLuot: ước lượng một lượt mất bao lâu khi quá tải nhẹ, để cấp đủ VU.
 */
export function nhip(exec, moiGiay, { moiLuot = 1, thoiGianLuot = 0.5 } = {}) {
  const donVi = 100; // để nhịp lẻ vẫn là số nguyên
  const rate = Math.max(1, Math.round((moiGiay * donVi) / moiLuot));
  const vus = Math.max(5, Math.ceil((moiGiay / moiLuot) * thoiGianLuot));
  return {
    executor: 'ramping-arrival-rate', exec, startRate: 0, timeUnit: `${donVi}s`,
    stages: [{ target: rate, duration: TANG }, { target: rate, duration: THOI_GIAN }],
    preAllocatedVUs: vus, maxVUs: so('MAX_VUS', Math.max(50, vus * 4)), gracefulStop: '30s',
  };
}

const NGUONG = {
  tim_kiem: { 'http_req_duration{loai:tim_kiem}': ['p(95)<500'] },
  muon_tra: { 'http_req_duration{loai:muon_tra}': ['p(95)<300'] },
  trang_dau: { trang_dau: ['p(95)<2000'] },
};

/** cac: mục tiêu nào áp dụng. moiGiay: tổng số lượt mỗi giây, để tính mức lượt bị bỏ chấp nhận được. */
export function cauHinh(cac, scenarios, moiGiay) {
  const tongLuot = moiGiay * (giay(THOI_GIAN) + giay(TANG) / 2);
  return {
    hosts,
    scenarios,
    thresholds: Object.assign({
      checks: ['rate>0.99'],
      http_req_failed: ['rate<0.01'],
      // Nhiều lượt bị bỏ nghĩa là chưa đạt nhịp đích (máy chủ chậm hoặc k6 thiếu VU, CPU).
      dropped_iterations: [`count<=${Math.ceil(tongLuot * 0.01)}`],
    }, ...cac.map((ten) => NGUONG[ten])),
    summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
  };
}
