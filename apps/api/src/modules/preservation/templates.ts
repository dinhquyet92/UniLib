import { declareTemplate } from '../notification/public/notify.js';

export const FAILED = 'preservation.fixity_failed';
export const STORAGE = 'preservation.storage_unreachable';

/**
 * Thư cho người giữ vai trò `preservation`. Không nêu nhan đề, tên tệp hay đường dẫn kho (đặc tả mục 7); ứng dụng thủ thư
 * ở tên miền khác nên thư không kèm liên kết, chỉ chỉ tên màn hình.
 */
export const TEMPLATES = [
  declareTemplate({
    key: FAILED, label: 'Có tệp hỏng khi kiểm toàn vẹn', about: 'Gửi cho người giữ vai trò Bảo quản tài liệu số khi việc kiểm xác nhận một tệp bị đổi nội dung hoặc mất.',
    vars: { so_tep: 'Số tệp mới bị báo hỏng' },
    wording: {
      vi: { subject: 'Có tệp tài liệu số bị hỏng hoặc mất', body: 'Chào bạn,\n\nViệc kiểm toàn vẹn vừa xác nhận {{so_tep}} tệp bị đổi nội dung hoặc không còn trong kho. Hãy mở ứng dụng thủ thư, mục "Báo cáo toàn vẹn tệp" để kiểm lại và xử lý.' },
      en: { subject: 'Digital files damaged or missing', body: 'Hello,\n\nThe integrity check has just confirmed {{so_tep}} file(s) that changed or are no longer in storage. Open the librarian application, section "Báo cáo toàn vẹn tệp", to recheck and handle them.' },
    },
    fill: (items) => ({ so_tep: String(items.length) }),
    path: () => '/',
    sample: [{}],
  }),
  declareTemplate({
    key: STORAGE, label: 'Kho tệp không đọc được', about: 'Gửi cho người giữ vai trò Bảo quản tài liệu số khi việc kiểm toàn vẹn đọc kho lỗi liên tiếp. Đây không phải tệp hỏng: kho hoặc mạng đang có sự cố.',
    vars: {},
    wording: {
      vi: { subject: 'Kho tệp không đọc được', body: 'Chào bạn,\n\nViệc kiểm toàn vẹn đọc kho tệp lỗi nhiều lần liên tiếp nên đã tạm dừng. Đây chưa phải tệp hỏng mà là sự cố đọc kho hoặc mạng. Hãy báo người vận hành kiểm tra kho tệp; việc kiểm sẽ tự thử lại.' },
      en: { subject: 'File storage unreachable', body: 'Hello,\n\nThe integrity check failed to read file storage several times in a row and has paused. This does not mean files are damaged; storage or the network has a problem. Please ask operations to check file storage; the check will retry by itself.' },
    },
    fill: () => ({}),
    path: () => '/',
    sample: [{}],
  }),
];
