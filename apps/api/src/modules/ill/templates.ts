import { declareTemplate } from '../notification/public/notify.js';

export const RECEIVED = 'ill_received';
export const DUE_SOON = 'ill_due_soon';
export const OVERDUE = 'ill_overdue';

const MINE = '/tai-khoan#lien-thu-vien';
const day = (iso: unknown, lang: 'vi' | 'en') =>
  typeof iso === 'string' ? new Intl.DateTimeFormat(lang === 'vi' ? 'vi' : 'en-GB', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short' }).format(new Date(iso)) : '';
/** Hạn gần nhất trong các thông báo gộp chung một thư. */
const soonest = (items: readonly Readonly<Record<string, unknown>>[]) => items.map(({ dueAt }) => dueAt).filter((at) => typeof at === 'string').sort()[0];
const COUNT = { so_tai_lieu: 'Số tài liệu' };
const DUE = { ...COUNT, han: 'Hạn trả gần nhất' };

/** Thư không nêu nhan đề (docs/04-tich-hop.md, mục 4.6). */
export const TEMPLATES = [
  declareTemplate({
    key: RECEIVED, label: 'Tài liệu liên thư viện đã về', about: 'Gửi cho bạn đọc khi tài liệu mượn của thư viện ngoài tới quầy.',
    vars: COUNT,
    wording: {
      vi: { subject: 'Tài liệu bạn nhờ mượn đã về', body: 'Chào bạn,\n\n{{so_tai_lieu}} tài liệu bạn nhờ thư viện mượn ở nơi khác đã về. Mời bạn đến quầy thư viện để nhận.\n\nChi tiết: {{lien_ket}}' },
      en: { subject: 'Your interlibrary request has arrived', body: 'Hello,\n\n{{so_tai_lieu}} item(s) you asked us to borrow from another library have arrived. Please collect them at the library desk.\n\nDetails: {{lien_ket}}' },
    },
    fill: (items) => ({ so_tai_lieu: String(items.length) }),
    path: () => MINE,
    sample: [{}],
  }),
  declareTemplate({
    key: DUE_SOON, label: 'Tài liệu liên thư viện sắp đến hạn', about: 'Gửi cho bạn đọc 2 ngày trước hạn trả tài liệu của thư viện ngoài.',
    vars: DUE,
    wording: {
      vi: { subject: 'Tài liệu liên thư viện sắp đến hạn trả', body: 'Chào bạn,\n\n{{so_tai_lieu}} tài liệu của thư viện khác mà bạn đang giữ sắp đến hạn, hạn gần nhất là {{han}}. Hãy mang trả tại quầy đúng hạn để thư viện gửi lại nơi cho mượn.\n\nChi tiết: {{lien_ket}}' },
      en: { subject: 'Interlibrary item due soon', body: 'Hello,\n\n{{so_tai_lieu}} item(s) you hold from another library are due soon, the earliest on {{han}}. Please return them to the library desk on time.\n\nDetails: {{lien_ket}}' },
    },
    fill: (items, lang) => ({ so_tai_lieu: String(items.length), han: day(soonest(items), lang) }),
    path: () => MINE,
    sample: [{ dueAt: '2027-03-10T03:00:00.000Z' }],
  }),
  declareTemplate({
    key: OVERDUE, label: 'Tài liệu liên thư viện quá hạn', about: 'Gửi cho bạn đọc khi quá hạn trả tài liệu của thư viện ngoài.',
    vars: DUE,
    wording: {
      vi: { subject: 'Tài liệu liên thư viện đã quá hạn trả', body: 'Chào bạn,\n\n{{so_tai_lieu}} tài liệu của thư viện khác mà bạn đang giữ đã quá hạn, từ ngày {{han}}. Hãy mang trả tại quầy ngay để thư viện gửi lại nơi cho mượn.\n\nChi tiết: {{lien_ket}}' },
      en: { subject: 'Interlibrary item overdue', body: 'Hello,\n\n{{so_tai_lieu}} item(s) you hold from another library are overdue since {{han}}. Please return them to the library desk now.\n\nDetails: {{lien_ket}}' },
    },
    fill: (items, lang) => ({ so_tai_lieu: String(items.length), han: day(soonest(items), lang) }),
    path: () => MINE,
    sample: [{ dueAt: '2027-03-10T03:00:00.000Z' }],
  }),
];
