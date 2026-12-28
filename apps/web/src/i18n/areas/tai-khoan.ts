import { defineArea } from '../index';

/** Trang Tài khoản và các dòng dẫn tới mục con (luận văn, học liệu, trợ lý, đọc offline). */
export const taiKhoan = defineArea(
  {
    guestTitle: 'Bạn đang dùng với tư cách khách',
    guestBody: 'Tài khoản này chưa khớp với hồ sơ sinh viên hay cán bộ nào của trường, nên chưa mượn và đọc tài liệu giới hạn được. Hãy mang thẻ tới quầy thư viện để được nối tài khoản.',
    title: 'Tài khoản của bạn',
    thesesLink: 'Luận văn: nộp luận văn của tôi, hoặc duyệt luận văn tôi hướng dẫn',
    readingsLink: 'Học liệu của tôi',
    readingsAfter: ': tài liệu của các lớp bạn đang học, xếp theo tuần.',
    assistantLink: 'Trợ lý AI',
    assistantAfter: ': hỏi trên học liệu của môn, tìm tài liệu bằng câu hỏi.',
    offlineTitle: 'Đọc offline',
    offlineBody: 'Máy bạn đăng ký sẽ lưu lại, ở dạng mã hoá, những trang đã đọc để lần sau không phải tải lại. Mỗi lần mở trình đọc vẫn cần mạng: thư viện kiểm tra quyền đọc rồi mới cho giải mã. Hết quyền đọc thì phần đã lưu không còn đọc được và tự bị xoá.',
  },
  {
    guestTitle: 'You are using the portal as a guest',
    guestBody: 'This account does not match any student or staff record at your university, so you cannot borrow or read restricted material yet. Bring your card to the library desk to have your account linked.',
    title: 'Your account',
    thesesLink: 'Theses: submit my thesis, or review theses I advise',
    readingsLink: 'My course readings',
    readingsAfter: ': materials for the classes you are taking, arranged by week.',
    assistantLink: 'AI assistant',
    assistantAfter: ': ask questions over your course materials and find documents by asking.',
    offlineTitle: 'Offline reading',
    offlineBody: 'The devices you register keep an encrypted copy of the pages you have read, so they need not be downloaded again. You still need a connection each time you open the reader: the library checks your right to read before allowing decryption. When the right to read ends, the saved copy can no longer be opened and is deleted automatically.',
  },
);
