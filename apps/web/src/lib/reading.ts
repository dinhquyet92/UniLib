// Dùng chung cho máy chủ và trình duyệt: không đặt gì bí mật ở đây.

export interface Reading {
  readonly id: string;
  readonly label: string;
  readonly allow: boolean;
  readonly reason: string;
  readonly availableFrom: string | null;
  readonly download: boolean;
  readonly watermark: boolean;
  readonly copies: { readonly limit: number; readonly inUse: number } | null;
}

export interface Refusal {
  /** Nhãn ngắn ở trang tài liệu. */
  readonly tag: string;
  readonly title: string;
  /** Cách tiếp cận tài liệu. */
  readonly help: string;
  readonly login?: boolean;
  readonly retry?: boolean;
}

const day = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');
const ASK = 'Nếu cần gấp, bạn hỏi thủ thư để được hướng dẫn.';

export const usage = (copies: NonNullable<Reading['copies']>, lang: 'vi' | 'en' = 'vi') =>
  lang === 'en' ? `${copies.inUse}/${copies.limit} readers now` : `Đang có ${copies.inUse}/${copies.limit} người đọc`;

/** Nói cho bạn đọc biết vì sao chưa đọc được và làm gì tiếp. */
export function refusal(reading: Pick<Reading, 'reason'> & Partial<Reading>, lang: 'vi' | 'en' = 'vi'): Refusal {
  return lang === 'en' ? refusalEn(reading) : refusalVi(reading);
}

function refusalVi({ reason, availableFrom, copies }: Pick<Reading, 'reason'> & Partial<Reading>): Refusal {
  switch (reason) {
    case 'sign_in':
      return { tag: 'Cần đăng nhập', title: 'Bạn cần đăng nhập để đọc', help: 'Đăng nhập bằng tài khoản nhà trường cấp.', login: true };
    case 'not_member':
      return {
        tag: 'Dành cho bạn đọc của trường', title: 'Tài khoản này chưa phải bạn đọc của thư viện',
        help: 'Bạn liên hệ quầy thư viện để nối tài khoản với hồ sơ bạn đọc.',
      };
    case 'affiliation':
      return { tag: 'Dành cho nhóm bạn đọc khác', title: 'Tài liệu này dành cho nhóm bạn đọc khác', help: `Giấy phép chỉ mở cho một số nhóm trong trường. ${ASK}` };
    case 'course':
      return { tag: 'Dành cho lớp học phần', title: 'Tài liệu này dành cho người học học phần', help: 'Nếu bạn đang học học phần này mà vẫn thấy thông báo, bạn báo giảng viên hoặc thư viện.' };
    case 'offsite':
      return { tag: 'Đọc tại thư viện', title: 'Tài liệu này chỉ đọc được tại thư viện', help: 'Bạn đến thư viện và mở lại trang này khi đang dùng mạng của thư viện.' };
    case 'no_copies':
      return {
        tag: copies ? usage(copies) : 'Đã đủ người đọc', title: 'Đã đủ người đọc cùng lúc',
        help: `${copies ? `${usage(copies)}. ` : ''}Khi có người đọc xong, chỗ trống sẽ mở lại. Bạn thử lại sau ít phút.`, retry: true,
      };
    case 'embargo':
    case 'licence_not_started': {
      const from = availableFrom ? ` từ ngày ${day(availableFrom)}` : ' sau';
      return { tag: `Mở${from}`, title: `Tài liệu này sẽ mở${from}`, help: `Tác giả hoặc đơn vị giữ bản quyền chưa cho đọc toàn văn trước ngày đó. ${ASK}` };
    }
    case 'licence_expired':
      return { tag: 'Đã hết giấy phép', title: 'Giấy phép của bản đọc online đã hết hạn', help: `Bạn xem trang tài liệu để biết còn bản in hay không. ${ASK}` };
    case 'withdrawn':
    case 'closed':
      return { tag: 'Đã gỡ', title: 'Bản đọc online này đã được gỡ', help: `Bạn xem trang tài liệu để biết còn cách đọc nào khác. ${ASK}` };
    default:
      return { tag: 'Chưa đọc được', title: 'Bạn chưa đọc được bản này', help: ASK };
  }
}

const ASK_EN = 'If it is urgent, ask a librarian for help.';

function refusalEn({ reason, availableFrom, copies }: Pick<Reading, 'reason'> & Partial<Reading>): Refusal {
  switch (reason) {
    case 'sign_in':
      return { tag: 'Sign-in needed', title: 'You need to sign in to read this', help: 'Sign in with the account your university gave you.', login: true };
    case 'not_member':
      return { tag: 'For library members', title: 'This account is not yet a library member', help: 'Contact the library desk to link your account to your member record.' };
    case 'affiliation':
      return { tag: 'For other reader groups', title: 'This document is for another reader group', help: `The licence is open to some groups only. ${ASK_EN}` };
    case 'course':
      return { tag: 'For a course', title: 'This document is for students of a course', help: 'If you are in this course and still see this message, tell your lecturer or the library.' };
    case 'offsite':
      return { tag: 'Read in the library', title: 'This document can only be read in the library', help: 'Come to the library and open this page again on the library network.' };
    case 'no_copies':
      return {
        tag: copies ? usage(copies, 'en') : 'All seats taken', title: 'All reading seats are taken',
        help: `${copies ? `${usage(copies, 'en')}. ` : ''}A seat opens when someone finishes. Try again in a few minutes.`, retry: true,
      };
    case 'embargo':
    case 'licence_not_started': {
      const from = availableFrom ? ` from ${day(availableFrom)}` : ' later';
      return { tag: `Opens${from}`, title: `This document opens${from}`, help: `The author or rights holder has not allowed full-text reading before then. ${ASK_EN}` };
    }
    case 'licence_expired':
      return { tag: 'Licence expired', title: 'The licence for this online edition has expired', help: `See the document page to check for a print copy. ${ASK_EN}` };
    case 'withdrawn':
    case 'closed':
      return { tag: 'Withdrawn', title: 'This online edition has been withdrawn', help: `See the document page for other ways to read. ${ASK_EN}` };
    default:
      return { tag: 'Not readable', title: 'You cannot read this edition', help: ASK_EN };
  }
}
