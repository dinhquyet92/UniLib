/** Loại yêu cầu và hạn thực hiện, tính bằng ngày lịch (Nghị định 356/2025 Điều 5; docs/dac-ta/phap-ly-vn.md, mục 3.1). */
export const KINDS = ['access', 'export', 'rectify', 'erase', 'restrict', 'object', 'withdraw'] as const;
export type Kind = (typeof KINDS)[number];

/** Hạn khi không có bên xử lý hay bên thứ ba; trường nào có thì pháp chế đổi theo cột trong ngoặc của đặc tả. Chỉ được rút ngắn. */
export const DAYS: Readonly<Record<Kind, number>> = { access: 10, export: 10, rectify: 10, erase: 20, restrict: 15, object: 15, withdraw: 15 };
/** Phải phản hồi trong chừng này ngày làm việc. */
export const ACK_WORKING_DAYS = 2;

const DAY = 86_400_000;
const VN_OFFSET = 7 * 3_600_000;

/** Cộng ngày làm việc (bỏ thứ bảy, chủ nhật theo giờ Việt Nam). Không trừ ngày lễ nên chỉ có thể nhắc sớm hơn hạn thật. */
export function addWorkingDays(from: Date, days: number): Date {
  let at = from.getTime();
  for (let left = days; left > 0;) {
    at += DAY;
    const weekday = new Date(at + VN_OFFSET).getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return new Date(at);
}

export const addDays = (from: Date, days: number): Date => new Date(from.getTime() + days * DAY);
