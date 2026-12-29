import type { Data, Lang, TemplateInfo } from './public/notify.js';

const LOCALE: Record<Lang, string> = { vi: 'vi-VN', en: 'en-GB' };
const day = (value: unknown, lang: Lang) =>
  new Intl.DateTimeFormat(LOCALE[lang], { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(String(value)));
const earliest = (items: readonly Data[], key: string, lang: Lang) => day(items.map((item) => String(item[key])).sort()[0], lang);

const STATES: Record<string, Record<Lang, string>> = {
  unit_review: { vi: 'giảng viên hướng dẫn đã đồng ý, đang chờ khoa duyệt', en: 'approved by your advisor, waiting for your faculty' },
  library_review: { vi: 'đang chờ thư viện duyệt', en: 'waiting for the library' },
  changes_requested: { vi: 'cần sửa lại', en: 'returned for changes' },
  approved: { vi: 'thư viện đã duyệt', en: 'approved by the library' },
  published: { vi: 'đã công bố', en: 'published' },
  rejected: { vi: 'không được nhận', en: 'rejected' },
};
/** Trạng thái luận văn có báo cho người nộp. */
export const TOLD_STATES = Object.keys(STATES);
const last = (items: readonly Data[], key: string) => String(items.at(-1)?.[key] ?? '');

const COUNT = 'Số cuốn trong thư này';

export const TEMPLATES: readonly TemplateInfo[] = [
  {
    key: 'loan_due_soon', label: 'Sách sắp đến hạn trả', about: 'Gửi trước hạn trả, theo số ngày nhắc trong luật mượn.',
    vars: { so_cuon: COUNT, ngay: 'Hạn trả sớm nhất' },
    wording: {
      vi: { subject: 'Sách sắp đến hạn trả ngày {{ngay}}', body: 'Chào bạn,\n\nBạn có {{so_cuon}} cuốn sách sắp đến hạn trả, sớm nhất là ngày {{ngay}}.\n\nXem sách đang mượn và gia hạn tại: {{lien_ket}}' },
      en: { subject: 'Library loan due on {{ngay}}', body: 'Hello,\n\nLoans due soon: {{so_cuon}}. The earliest is due on {{ngay}}.\n\nSee your loans and renew them at: {{lien_ket}}' },
    },
    fill: (items, lang) => ({ so_cuon: String(items.length), ngay: earliest(items, 'dueAt', lang) }),
    path: () => '/tai-khoan#dang-muon',
    sample: [{ dueAt: '2026-10-05T16:59:59Z' }, { dueAt: '2026-10-06T16:59:59Z' }],
  },
  {
    key: 'loan_overdue', label: 'Sách quá hạn', about: 'Gửi khi sách quá hạn mà chưa trả.',
    vars: { so_cuon: COUNT, ngay: 'Hạn trả sớm nhất' },
    wording: {
      vi: { subject: 'Sách đã quá hạn trả', body: 'Chào bạn,\n\nBạn có {{so_cuon}} cuốn sách đã quá hạn trả, hạn sớm nhất là ngày {{ngay}}. Tiền phạt có thể tính theo ngày, nên hãy trả sớm.\n\nXem chi tiết tại: {{lien_ket}}' },
      en: { subject: 'Overdue library loan', body: 'Hello,\n\nOverdue loans: {{so_cuon}}. The earliest was due on {{ngay}}. Fines may be charged per day, so please return them soon.\n\nSee the details at: {{lien_ket}}' },
    },
    fill: (items, lang) => ({ so_cuon: String(items.length), ngay: earliest(items, 'dueAt', lang) }),
    path: () => '/tai-khoan#dang-muon',
    sample: [{ dueAt: '2026-10-01T16:59:59Z' }],
  },
  {
    key: 'hold_ready', label: 'Sách đặt trước đã về', about: 'Gửi khi sách bạn đọc đặt trước đang được giữ ở quầy.',
    vars: { so_cuon: COUNT, ngay: 'Ngày cuối cùng giữ sách' },
    wording: {
      vi: { subject: 'Sách bạn đặt trước đã về', body: 'Chào bạn,\n\nThư viện đang giữ {{so_cuon}} cuốn sách bạn đã đặt trước. Hãy đến lấy trước hết ngày {{ngay}}, sau đó sách được chuyển cho người kế tiếp.\n\nXem nơi nhận tại: {{lien_ket}}' },
      en: { subject: 'Your reserved book is ready', body: 'Hello,\n\nReserved books waiting for you: {{so_cuon}}. Please collect them by {{ngay}}; after that they go to the next reader.\n\nSee where to collect them at: {{lien_ket}}' },
    },
    fill: (items, lang) => ({ so_cuon: String(items.length), ngay: earliest(items, 'pickupUntil', lang) }),
    path: () => '/tai-khoan#dat-truoc',
    sample: [{ pickupUntil: '2026-10-08T16:59:59Z' }],
  },
  {
    key: 'submission_state', label: 'Luận văn đổi trạng thái', about: 'Gửi cho người nộp khi giảng viên hoặc thư viện xử lý bản nộp.',
    vars: { trang_thai: 'Trạng thái mới của bản nộp' },
    wording: {
      vi: { subject: 'Luận văn của bạn: {{trang_thai}}', body: 'Chào bạn,\n\nBản nộp luận văn của bạn có trạng thái mới: {{trang_thai}}.\n\nXem ghi chú và việc cần làm tại: {{lien_ket}}' },
      en: { subject: 'Your thesis submission: {{trang_thai}}', body: 'Hello,\n\nYour thesis submission has a new status: {{trang_thai}}.\n\nSee the notes and next steps at: {{lien_ket}}' },
    },
    fill: (items, lang) => ({ trang_thai: STATES[last(items, 'state')]?.[lang] ?? last(items, 'state') }),
    path: (items) => (items.length === 1 ? `/tai-khoan/luan-van/${last(items, 'submissionId')}` : '/tai-khoan/luan-van'),
    sample: [{ submissionId: '00000000-0000-0000-0000-000000000000', state: 'changes_requested' }],
  },
  {
    key: 'submission_review', label: 'Luận văn chờ giảng viên duyệt', about: 'Gửi cho giảng viên hướng dẫn khi có bản nộp cần duyệt.',
    vars: { so_ban: 'Số bản nộp trong thư này' },
    wording: {
      vi: { subject: 'Có luận văn chờ thầy cô duyệt', body: 'Kính gửi thầy cô,\n\nCó {{so_ban}} bản nộp luận văn đang chờ thầy cô xem và cho ý kiến.\n\nMở tại: {{lien_ket}}' },
      en: { subject: 'Thesis submission waiting for your review', body: 'Hello,\n\nThesis submissions waiting for your review: {{so_ban}}.\n\nOpen them at: {{lien_ket}}' },
    },
    fill: (items) => ({ so_ban: String(items.length) }),
    path: (items) => (items.length === 1 ? `/tai-khoan/luan-van/${last(items, 'submissionId')}` : '/tai-khoan/luan-van'),
    sample: [{ submissionId: '00000000-0000-0000-0000-000000000000' }],
  },
];
