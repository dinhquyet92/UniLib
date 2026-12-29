import { declareTemplate } from '../notification/public/notify.js';

export const PENDING = 'restriction.pending';
export const STOPPED = 'restriction.stopped';
export const REVIEW_DUE = 'restriction.review_due';
export const UNIT_REVIEW = 'submission.unit_review';
export const PERIOD_MET = 'submission.public_period_met';

const count = (items: readonly unknown[]) => ({ so_viec: String(items.length) });
const HOW = { so_viec: 'Số việc' };

/** Thư không nêu nhan đề, tên người hay căn cứ hạn chế. Ứng dụng thủ thư ở tên miền khác nên thư cho thủ thư không kèm liên kết. */
export const TEMPLATES = [
  declareTemplate({
    key: PENDING, label: 'Đề nghị hạn chế công bố chờ quyết định', about: 'Gửi cho người phụ trách tài liệu hạn chế khi giảng viên hướng dẫn xác nhận một đề nghị.',
    vars: HOW,
    wording: {
      vi: { subject: 'Có đề nghị hạn chế công bố đang chờ', body: 'Chào bạn,\n\nCó {{so_viec}} đề nghị hạn chế công bố đã được giảng viên hướng dẫn xác nhận và đang chờ thư viện quyết định. Hãy mở ứng dụng thủ thư, mục "Tài liệu hạn chế".' },
      en: { subject: 'A publication restriction request is waiting', body: 'Hello,\n\n{{so_viec}} publication restriction request(s) confirmed by the advisor are waiting for a decision. Open the librarian application, section "Tài liệu hạn chế".' },
    },
    fill: count, path: () => '/', sample: [{}],
  }),
  declareTemplate({
    key: STOPPED, label: 'Tài liệu vừa bị ngừng phát', about: 'Gửi cho người phụ trách tài liệu hạn chế khi có người bấm "Ngừng phát và báo người phụ trách".',
    vars: HOW,
    wording: {
      vi: { subject: 'Cần xử lý ngay: có tài liệu vừa bị ngừng phát', body: 'Chào bạn,\n\nCó {{so_viec}} tài liệu vừa bị ngừng phát và ẩn khỏi mọi nơi. Tệp vẫn còn nguyên trong kho. Hãy mở ứng dụng thủ thư, mục "Tài liệu hạn chế", để xem và quyết định.' },
      en: { subject: 'Action needed: a document was just taken offline', body: 'Hello,\n\n{{so_viec}} document(s) were just taken offline and hidden everywhere. The files are kept. Open the librarian application, section "Tài liệu hạn chế", to review and decide.' },
    },
    fill: count, path: () => '/', sample: [{}],
  }),
  declareTemplate({
    key: REVIEW_DUE, label: 'Hạn chế công bố đến ngày xét lại', about: 'Gửi cho người phụ trách tài liệu hạn chế khi một hạn chế đến hoặc quá ngày xét lại. Hệ thống không tự mở tài liệu.',
    vars: HOW,
    wording: {
      vi: { subject: 'Có hạn chế công bố đến ngày xét lại', body: 'Chào bạn,\n\nCó {{so_viec}} hạn chế công bố đã đến ngày xét lại. Tài liệu vẫn đang bị hạn chế cho tới khi có người gỡ. Hãy mở ứng dụng thủ thư, mục "Tài liệu hạn chế".' },
      en: { subject: 'A publication restriction is due for review', body: 'Hello,\n\n{{so_viec}} publication restriction(s) are due for review. The documents stay restricted until someone lifts the restriction. Open the librarian application, section "Tài liệu hạn chế".' },
    },
    fill: count, path: () => '/', sample: [{}],
  }),
  declareTemplate({
    key: UNIT_REVIEW, label: 'Luận văn chờ khoa duyệt', about: 'Gửi cho người duyệt của khoa khi giảng viên hướng dẫn đã đồng ý một bản nộp phải qua khoa.',
    vars: HOW,
    wording: {
      vi: { subject: 'Có luận văn chờ khoa duyệt', body: 'Kính gửi thầy cô,\n\nCó {{so_viec}} bản nộp luận văn đang chờ khoa duyệt. Hãy mở ứng dụng quản trị thư viện, mục "Duyệt theo khoa".' },
      en: { subject: 'Thesis submissions waiting for your faculty', body: 'Hello,\n\n{{so_viec}} thesis submission(s) are waiting for faculty approval. Open the library administration application, section "Duyệt theo khoa".' },
    },
    fill: count, path: () => '/', sample: [{}],
  }),
  declareTemplate({
    key: PERIOD_MET, label: 'Đủ thời gian công khai toàn văn', about: 'Gửi cho người nộp khi toàn văn đã công khai liên tục đủ thời gian theo quy tắc của trường.',
    vars: {},
    wording: {
      vi: { subject: 'Toàn văn của bạn đã đủ thời gian công khai', body: 'Chào bạn,\n\nToàn văn bạn nộp đã được công khai liên tục đủ thời gian theo quy tắc trường đang đặt. Đây chỉ là xác nhận của thư viện về thời gian công khai, không phải quyết định cấp bằng.\n\nXem tại: {{lien_ket}}' },
      en: { subject: 'Your full text has been public for the required time', body: 'Hello,\n\nThe full text you submitted has been publicly available for the time set by the school’s rule. This only confirms the public period; it is not a decision about your degree.\n\nView it at: {{lien_ket}}' },
    },
    fill: () => ({}), path: (items) => `/tai-khoan/luan-van/${String(items.at(-1)?.submissionId ?? '')}`,
    sample: [{ submissionId: '00000000-0000-0000-0000-000000000000' }],
  }),
];
