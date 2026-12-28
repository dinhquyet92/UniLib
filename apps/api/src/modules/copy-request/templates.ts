import { declareTemplate } from '../notification/public/notify.js';

export const RECEIVED = 'copy_request.received';
export const APPROVED = 'copy_request.approved';
export const DECLINED = 'copy_request.declined';

/** Nơi bạn đọc xem yêu cầu của mình. Ứng dụng thủ thư ở tên miền khác nên thư cho thủ thư không kèm liên kết. */
const MINE = '/tai-khoan#yeu-cau-ban-sao';
const day = (iso: unknown, lang: 'vi' | 'en') =>
  typeof iso === 'string' ? new Intl.DateTimeFormat(lang === 'vi' ? 'vi' : 'en-GB', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short' }).format(new Date(iso)) : '';

/** Thư không nêu nhan đề tài liệu và không chép lý do (docs/04-tich-hop.md, mục 4.6). */
export const TEMPLATES = [
  declareTemplate({
    key: RECEIVED, label: 'Có yêu cầu bản sao mới', about: 'Gửi cho thủ thư kho số khi bạn đọc xin bản sao một tài liệu chưa mở.',
    vars: { so_yeu_cau: 'Số yêu cầu mới' },
    wording: {
      vi: { subject: 'Có yêu cầu bản sao đang chờ duyệt', body: 'Chào bạn,\n\nCó {{so_yeu_cau}} yêu cầu bản sao mới đang chờ thư viện quyết định. Hãy mở ứng dụng thủ thư, mục "Yêu cầu bản sao".' },
      en: { subject: 'A copy request is waiting', body: 'Hello,\n\n{{so_yeu_cau}} new copy request(s) are waiting for a decision. Open the librarian application, section "Yêu cầu bản sao".' },
    },
    fill: (items) => ({ so_yeu_cau: String(items.length) }),
    path: () => '/',
    sample: [{}],
  }),
  declareTemplate({
    key: APPROVED, label: 'Yêu cầu bản sao được duyệt', about: 'Gửi cho bạn đọc khi thư viện duyệt yêu cầu bản sao.',
    vars: { han: 'Ngày cuối tải được', so_lan: 'Số lần tải tối đa' },
    wording: {
      vi: { subject: 'Yêu cầu bản sao của bạn đã được duyệt', body: 'Chào bạn,\n\nThư viện đã duyệt yêu cầu bản sao của bạn. Bạn tải được tối đa {{so_lan}} lần, đến hết ngày {{han}}. Bản sao chỉ dành cho riêng bạn.\n\nTải tại: {{lien_ket}}' },
      en: { subject: 'Your copy request was approved', body: 'Hello,\n\nThe library approved your copy request. You can download it up to {{so_lan}} time(s) until {{han}}. The copy is for your own use only.\n\nDownload at: {{lien_ket}}' },
    },
    fill: (items, lang) => {
      const last = items.at(-1) ?? {};
      return { han: day(last.validUntil, lang), so_lan: String(last.downloads ?? '') };
    },
    path: () => MINE,
    sample: [{ validUntil: '2027-03-10T03:00:00.000Z', downloads: 3 }],
  }),
  declareTemplate({
    key: DECLINED, label: 'Yêu cầu bản sao bị từ chối', about: 'Gửi cho bạn đọc khi thư viện từ chối yêu cầu bản sao.',
    vars: {},
    wording: {
      vi: { subject: 'Thư viện đã trả lời yêu cầu bản sao của bạn', body: 'Chào bạn,\n\nThư viện chưa thể gửi bản sao bạn đã yêu cầu. Lý do ở trang tài khoản của bạn: {{lien_ket}}' },
      en: { subject: 'The library answered your copy request', body: 'Hello,\n\nThe library could not provide the copy you asked for. The reason is on your account page: {{lien_ket}}' },
    },
    fill: () => ({}),
    path: () => MINE,
    sample: [{}],
  }),
];
