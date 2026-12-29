import { declareTemplate } from '../notification/public/notify.js';

export const DECIDED = 'suggestion_decided';
export const ARRIVED = 'suggestion_arrived';

/** Trang bạn đọc xem đề nghị của mình. */
const MINE = '/tai-khoan/de-nghi-mua';

const STATUS = {
  accepted: { vi: 'thư viện đã chấp nhận và chuyển sang mua', en: 'the library accepted it and will buy it' },
  declined: { vi: 'thư viện chưa thể mua', en: 'the library cannot buy it' },
  duplicate: { vi: 'thư viện đã có tài liệu này', en: 'the library already has it' },
} as const;
const word = (status: unknown, lang: 'vi' | 'en') => (status === 'accepted' || status === 'declined' || status === 'duplicate' ? STATUS[status][lang] : '');

/**
 * Thư không nêu nhan đề, không chép lời nhắn của thủ thư (có thể có tên người, ý kiến riêng); bạn đọc xem hai thứ đó ở trang
 * tài khoản (docs/dac-ta/serials-bo-sung.md, mục 3.5).
 */
export const TEMPLATES = [
  declareTemplate({
    key: DECIDED, label: 'Đề nghị mua đã có trả lời', about: 'Gửi cho bạn đọc khi thư viện chấp nhận, từ chối hay cho biết đã có tài liệu họ đề nghị mua. Không nêu nhan đề.',
    vars: { so_de_nghi: 'Số đề nghị vừa được trả lời', ket_qua: 'Kết quả của đề nghị mới nhất' },
    wording: {
      vi: { subject: 'Thư viện đã trả lời đề nghị mua của bạn', body: 'Chào bạn,\n\nThư viện đã trả lời {{so_de_nghi}} đề nghị mua của bạn. Kết quả mới nhất: {{ket_qua}}.\n\nXem chi tiết tại: {{lien_ket}}' },
      en: { subject: 'The library answered your purchase suggestion', body: 'Hello,\n\nThe library answered {{so_de_nghi}} of your purchase suggestions. Latest result: {{ket_qua}}.\n\nSee the details at: {{lien_ket}}' },
    },
    fill: (items, lang) => ({ so_de_nghi: String(items.length), ket_qua: word(items.at(-1)?.status, lang) }),
    path: () => MINE,
    sample: [{ status: 'accepted' }],
  }),
  declareTemplate({
    key: ARRIVED, label: 'Sách bạn đề nghị đã về', about: 'Gửi cho bạn đọc khi sách mua theo đề nghị của họ đã về thư viện. Không nêu nhan đề.',
    vars: { so_de_nghi: 'Số đề nghị đã có sách về' },
    wording: {
      vi: { subject: 'Sách bạn đề nghị mua đã về thư viện', body: 'Chào bạn,\n\nCó {{so_de_nghi}} tài liệu bạn đề nghị mua đã về thư viện. Thư viện sẽ biên mục và đưa lên kệ trong ít ngày tới.\n\nXem chi tiết tại: {{lien_ket}}' },
      en: { subject: 'A book you suggested has arrived', body: 'Hello,\n\n{{so_de_nghi}} of the items you suggested have arrived at the library. They will be catalogued and shelved in the next few days.\n\nSee the details at: {{lien_ket}}' },
    },
    fill: (items) => ({ so_de_nghi: String(items.length) }),
    path: () => MINE,
    sample: [{}],
  }),
];
