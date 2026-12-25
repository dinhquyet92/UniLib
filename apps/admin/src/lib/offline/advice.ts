import { date, money, nameOf, when } from '../desk-client';
import type { Slip } from './store';

interface Returned {
  readonly returned: boolean; readonly title: string; readonly message?: string; readonly daysLate?: number; readonly fine?: number;
  readonly hold?: { readonly fullName: string; readonly code: string | null; readonly pickupUntil: string } | null;
  readonly sendTo?: { readonly library: Record<string, string> } | null;
}

/**
 * Nhận trả xong mà còn việc phải làm tay: sách đã lên kệ trong lúc mất mạng, nên phiếu "giữ cho" không được trôi qua.
 * Cho mượn xong thì không có gì để làm thêm.
 */
export function followUp({ kind, at }: Pick<Slip, 'kind' | 'at'>, data: unknown): { code: string; text: string } | null {
  if (kind === 'checkout') return null;
  const { returned, title, message, daysLate = 0, fine = 0, hold, sendTo } = data as Returned;
  if (!returned) return { code: 'not_on_loan', text: `${title}: ${message ?? 'không có ai mượn'}` };
  const notes: { code: string; text: string }[] = [];
  if (hold) notes.push({ code: 'hold', text: `Đặt riêng ra: giữ cho ${hold.code ?? hold.fullName} đến hết ${date(hold.pickupUntil)}` });
  if (sendTo) notes.push({ code: 'transfer', text: `Đặt riêng ra: gửi sang ${nameOf(sendTo.library)}, rồi bấm “Đã gửi” ở màn hình Điều chuyển` });
  if (fine > 0 && date(at) !== date(new Date().toISOString())) {
    notes.push({ code: 'late_sync', text: `Nhận trả lúc ${when(at)} nhưng máy tính trễ ${daysLate} ngày theo lúc đồng bộ, phạt ${money(fine)}` });
  }
  return notes.length ? { code: notes[0]!.code, text: `${title}. ${notes.map(({ text }) => text).join('. ')}` } : null;
}

const OVERRIDE = 'Mở hồ sơ bạn đọc ở màn hình Mượn sách để xử lý, quét lại cuốn này rồi xin duyệt ghi đè nếu cần.';
const ADVICE: Record<string, string> = {
  already_on_loan: 'Trên mạng, người khác đang mượn cuốn này, còn sách đã theo bạn đọc ở đây ra khỏi quầy. Nếu người kia thật ra đã trả thì ghi nhận trả rồi bấm Gửi lại.',
  held_for_other: 'Cuốn này đang giữ cho người đặt trước khác. Liên hệ bạn đọc để lấy lại, hoặc huỷ lượt đặt rồi bấm Gửi lại.',
  has_debt: OVERRIDE, has_overdue: OVERRIDE, limit_reached: OVERRIDE,
  patron_inactive: 'Thẻ không dùng được nhưng sách đã giao. Liên hệ bạn đọc để lấy lại sách.',
  no_affiliation: 'Thẻ đã hết hạn nhưng sách đã giao. Liên hệ bạn đọc, hoặc nhờ gia hạn thẻ rồi bấm Gửi lại.',
  unknown_patron: 'Kiểm lại mã thẻ. Sách đã giao thì mở đúng hồ sơ ở màn hình Mượn sách và quét lại cuốn này.',
  unknown_barcode: 'Kiểm lại mã vạch. Sách chưa có trong hệ thống thì quét lại ở màn hình Mượn sách để tạo nhanh.',
  not_on_loan: 'Kiểm xem có quét nhầm mã không. Đúng cuốn thì không cần làm gì thêm.',
  late_sync: 'Nếu bạn đọc trả đúng hạn thì nhờ quản lý miễn giảm khoản phạt này.',
  uncertain: 'Xem hồ sơ bạn đọc hoặc tình trạng cuốn sách trước. Chưa có thì bấm Gửi lại, có rồi thì bấm Đã xử lý.',
  broken: 'Bấm Gửi lại. Vẫn lỗi thì báo người vận hành kèm mã vạch này.',
};
export const adviceFor = (code: string | undefined) => ADVICE[code ?? ''];
