import type { Kind, Role } from './input.js';

export interface SlipData {
  /** Mã ngắn để hai thư viện nhắc tới yêu cầu. */
  readonly code: string;
  readonly role: Role; readonly kind: Kind;
  readonly school: string; readonly library: string;
  readonly partner: { readonly name: string; readonly email: string | null; readonly address: string | null } | null;
  readonly title: string; readonly author: string | null; readonly isbn: string | null; readonly issn: string | null;
  readonly citation: string | null; readonly pages: string | null; readonly neededBy: string | null;
  readonly dueOn: string | null; readonly barcode: string | null; readonly callNumber: string | null; readonly fee: number | null;
}
const dmy = (day: string) => day.split('-').reverse().join('/');

/** Thư mẫu gửi đối tác. Không bao giờ nêu tên hay mã bạn đọc: thư viện ngoài không cần biết. Thủ thư tự gửi. */
export function letterOf(slip: SlipData): { readonly to: string | null; readonly subject: string; readonly body: string } {
  const copy = slip.kind === 'copy';
  const asking = slip.role === 'borrower';
  const lines = ([
    ['Nhan đề', slip.title], ['Tác giả', slip.author], ['ISBN', slip.isbn], ['ISSN', slip.issn], ['Nguồn', slip.citation], ['Trang', slip.pages],
    ['Mã vạch', asking ? null : slip.barcode],
    ['Cần trước ngày', asking && slip.neededBy ? dmy(slip.neededBy) : null],
    ['Hạn trả', !asking && slip.dueOn ? dmy(slip.dueOn) : null],
    ['Phí', !asking && slip.fee ? `${slip.fee.toLocaleString('vi')} đồng` : null],
  ] as const).flatMap(([label, value]) => (value ? [`- ${label}: ${value}`] : []));
  const from = [slip.library, slip.school].filter(Boolean).join(', ');
  const opening = asking
    ? `${from} đề nghị Quý thư viện ${copy ? 'cung cấp bản sao phần tài liệu' : 'cho mượn tài liệu'} sau:`
    : `${from} gửi Quý thư viện ${copy ? 'bản sao tài liệu' : 'tài liệu cho mượn'} theo yêu cầu:`;
  const closing = asking
    ? 'Xin Quý thư viện cho biết khả năng đáp ứng, thời hạn, cách gửi và chi phí nếu có.'
    : copy ? 'Bản sao chỉ dùng cho học tập, nghiên cứu theo quy định về quyền tác giả.' : 'Khi nhận được, xin Quý thư viện báo lại cho chúng tôi, và hoàn trả đúng hạn.';
  return {
    to: slip.partner?.email ?? null,
    subject: `${asking ? (copy ? 'Đề nghị cung cấp bản sao' : 'Đề nghị mượn liên thư viện') : (copy ? 'Gửi bản sao tài liệu' : 'Gửi tài liệu cho mượn liên thư viện')}, mã ${slip.code}`,
    body: [`Kính gửi ${slip.partner?.name ?? 'Quý thư viện'},`, opening, lines.join('\n'), closing, `Khi trả lời, xin ghi mã yêu cầu ${slip.code}.`, `Trân trọng,\n${from}`].join('\n\n'),
  };
}
