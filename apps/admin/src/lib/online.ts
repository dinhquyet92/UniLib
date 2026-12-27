// Bản đọc online: kiểu dữ liệu và lời giải thích quyền đọc cho thủ thư. Dùng ở cả máy chủ lẫn trình duyệt.

export type Level = 'open' | 'authenticated' | 'read_online' | 'controlled_loan' | 'closed';
export interface PolicySettings {
  readonly level: Level;
  readonly licenceName: string;
  readonly basis: string;
  readonly allowDownload: boolean;
  readonly concurrentLimit: number | null;
  readonly validFrom: string;
  /** Không gồm ngày này. Trên màn hình luôn hiện ngày cuối còn đọc được. */
  readonly validUntil: string | null;
  readonly affiliations: readonly string[] | null;
  readonly onsiteOnly: boolean;
  readonly embargoUntil: string | null;
  /** Giấy phép cho đưa nội dung vào trợ lý AI. */
  readonly allowAi: boolean;
  /** Cho bạn đọc lưu đệm mã hoá trên máy để đọc lại nhanh. */
  readonly offlineAllowed: boolean;
}
export interface OnlineDocument {
  readonly id: string;
  readonly label: string;
  readonly versions: {
    readonly version: number; readonly pages: number | null; readonly size: number; readonly hasText: boolean | null; readonly createdAt: string;
    /** Làm sạch và OCR (docs/16). null: tệp vào kho khi chưa có bộ xử lý. */
    readonly processing: {
      readonly removed: Readonly<Record<string, number>>;
      readonly ocr: { readonly tried: number; readonly recognised: number; readonly skipped: number } | null;
      readonly ocrProblem: string | null;
    } | null;
  }[];
  readonly policy: { readonly version: number; readonly settings: PolicySettings | null; readonly courses: number | null; readonly status: string };
}
export interface Upload {
  readonly id: string;
  readonly objectId: string;
  readonly isNew: boolean;
  readonly label: string;
  readonly fileName: string;
  readonly size: number;
  readonly partSize: number;
  readonly received: number;
  readonly state: 'receiving' | 'queued' | 'scanning' | 'storing' | 'done' | 'rejected' | 'infected' | 'failed' | 'cancelled';
  readonly problem: string | null;
  readonly by: string | null;
  readonly mine: boolean;
  readonly cancellable: boolean;
  readonly updatedAt: string;
}
export interface OnlineSection {
  readonly editable: boolean;
  readonly today: string;
  readonly maxBytes: number;
  readonly partBytes: number;
  readonly onsiteReady: boolean;
  readonly documents: OnlineDocument[];
  readonly uploads: Upload[];
}

/** Lựa chọn trên màn hình. Chặt nhất đứng đầu và là mặc định. */
export type Choice = 'closed' | 'loan' | 'online' | 'download' | 'open';
export const CHOICES: Record<Choice, { label: string; hint: string }> = {
  closed: { label: 'Chưa cho ai đọc', hint: 'Tệp nằm trong kho, bạn đọc không thấy. Đặt quyền sau cũng được.' },
  loan: { label: 'Thành viên trường, giới hạn số người đọc cùng lúc', hint: 'Đọc trên trang, không tải về. Hết chỗ thì phải chờ người khác đọc xong.' },
  online: { label: 'Thành viên trường, chỉ đọc trên trang', hint: 'Phải đăng nhập. Không tải về được.' },
  download: { label: 'Thành viên trường, đọc và tải về', hint: 'Phải đăng nhập. Tệp đã tải về thì không thu lại được.' },
  open: { label: 'Mọi người, không cần đăng nhập', hint: 'Ai cũng đọc và tải về được, kể cả người ngoài trường.' },
};
export const BASES: Record<string, string> = {
  open_licence: 'Giấy phép mở, ví dụ Creative Commons', public_domain: 'Đã hết thời hạn bảo hộ bản quyền',
  author_grant: 'Tác giả hoặc chủ sở hữu cho phép', publisher_contract: 'Hợp đồng với nhà xuất bản',
  statutory_exception: 'Trường hợp pháp luật cho phép dùng không cần xin phép',
};
export const GROUPS: Record<string, string> = {
  undergraduate: 'Sinh viên đại học', postgraduate: 'Học viên sau đại học', lecturer: 'Giảng viên', staff: 'Cán bộ, nhân viên',
  alumni: 'Cựu sinh viên', guest: 'Khách của trường',
};
const LEVEL_NAMES: Record<Level, string> = {
  closed: 'Không cho ai đọc', controlled_loan: CHOICES.loan.label, read_online: CHOICES.online.label, authenticated: 'Thành viên trường', open: CHOICES.open.label,
};

export function choiceOf(settings: PolicySettings | null): Choice {
  if (!settings || settings.level === 'closed') return 'closed';
  if (settings.level === 'open') return 'open';
  if (settings.level === 'controlled_loan') return 'loan';
  return settings.level === 'authenticated' && settings.allowDownload ? 'download' : 'online';
}

export const shiftDay = (day: string, by: number) => new Date(Date.parse(day) + by * 86_400_000).toISOString().slice(0, 10);
export const dmy = (day: string) => day.split('-').reverse().join('/');
export const sizeOf = (bytes: number) => bytes < 100_000
  ? `${Math.max(1, Math.round(bytes / 1024))} KB`
  : `${(bytes / 1024 / 1024).toLocaleString('vi', { maximumFractionDigits: 1 })} MB`;

/**
 * Nói rõ ai đọc được, cùng thứ tự kiểm với decide() của API. open: hôm nay có người đọc được.
 * Dùng cho cả danh sách lẫn phần xem trước trong biểu mẫu, nên thủ thư thấy đúng điều sẽ xảy ra.
 */
export function whoReads(settings: PolicySettings | null, at: { published: boolean; today: string; onsiteReady: boolean; courses?: number | null }): { open: boolean; text: string } {
  if (!settings || settings.level === 'closed') return { open: false, text: 'Không ai đọc được.' };
  const { validFrom, validUntil, embargoUntil } = settings;
  if (validUntil && at.today >= validUntil) {
    return { open: false, text: `Không ai đọc được nữa: giấy phép đã hết hạn sau ngày ${dmy(shiftDay(validUntil, -1))}.` };
  }
  const who = readers(settings, at.courses ?? null);
  if (settings.affiliations?.length === 0) return { open: false, text: 'Chưa chọn nhóm nào được đọc.' };
  const until = validUntil ? ` Hết ngày ${dmy(shiftDay(validUntil, -1))} thì tự ngừng.` : '';
  const start = embargoUntil && embargoUntil > validFrom ? embargoUntil : validFrom;
  const later = at.today < start;
  const unpublished = !at.published;
  if (settings.onsiteOnly && !at.onsiteReady) {
    return { open: false, text: 'Chưa ai đọc được: trường chưa khai báo mạng của thư viện nên không nhận ra ai đang ở tại chỗ. Hãy nhờ kỹ thuật khai báo trước.' };
  }
  if (unpublished || later) {
    const when = [unpublished && 'khi biểu ghi được công bố', later && `từ ngày ${dmy(start)}`].filter(Boolean).join(' và ');
    return { open: false, text: `Hiện chưa ai đọc được. Chỉ ${when}: ${who}${until}` };
  }
  return { open: true, text: who + until };
}

function readers({ level, allowDownload, affiliations, concurrentLimit, onsiteOnly }: PolicySettings, courses: number | null): string {
  const anyone = level === 'open' && !affiliations && courses === null;
  const who = anyone ? 'mọi người' : `${affiliations ? affiliations.map((group) => (GROUPS[group] ?? group).toLowerCase()).join('; ') : 'mọi thành viên trường'} (phải đăng nhập)`;
  const how = level === 'open' || (level === 'authenticated' && allowDownload) ? 'đọc và tải về được' : 'đọc được trên trang, không tải về được';
  const limit = level === 'controlled_loan' ? `, cùng lúc tối đa ${concurrentLimit ?? '…'} người` : '';
  const course = courses === null ? '' : ` Chỉ người thuộc ${courses} học phần đã chọn (mục này do kỹ thuật đặt).`;
  const text = `${who} ${how}${limit}${anyone ? ', không cần đăng nhập' : ''}.${course}${onsiteOnly ? ' Chỉ đọc khi đang dùng mạng của thư viện.' : ''}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const ONLINE_FIELDS: Record<string, string> = {
  label: 'Tên hiển thị', level: 'Ai được đọc', licenceName: 'Tên giấy phép', basis: 'Căn cứ bản quyền', allowDownload: 'Cho tải về',
  concurrentLimit: 'Số người đọc cùng lúc', validFrom: 'Có hiệu lực từ ngày', validUntil: 'Đọc được đến hết ngày', affiliations: 'Nhóm được đọc',
  onsiteOnly: 'Chỉ đọc tại thư viện', embargoUntil: 'Chưa cho đọc trước ngày',
  allowAi: 'Cho trợ lý AI dùng nội dung', offlineAllowed: 'Cho bạn đọc lưu đệm để đọc offline',
};
/** Giá trị trong lịch sử; undefined nếu không phải mục của quyền đọc. */
export function showOnline(field: string, value: unknown): string | undefined {
  switch (field) {
    case 'level': return LEVEL_NAMES[(value ?? 'closed') as Level] ?? String(value);
    case 'basis': return value ? BASES[value as string] ?? String(value) : undefined;
    case 'allowDownload': case 'onsiteOnly': case 'allowAi': case 'offlineAllowed': return value ? 'Có' : 'Không';
    case 'concurrentLimit': return value ? String(value) : 'Không giới hạn';
    case 'validFrom': case 'embargoUntil': return value ? dmy(value as string) : 'Không đặt';
    case 'validUntil': return value ? dmy(shiftDay(value as string, -1)) : 'Không thời hạn';
    case 'affiliations': return value ? (value as string[]).map((group) => GROUPS[group] ?? group).join('; ') : 'Mọi nhóm';
    default: return undefined;
  }
}

const REMOVED: Record<string, string> = {
  javascript: 'mã JavaScript', attachments: 'tệp đính kèm', actions: 'hành động tự chạy', forms: 'biểu mẫu XFA', media: 'âm thanh, video nhúng',
};

/** Câu cho thủ thư về việc làm sạch và OCR của một phiên bản. */
export function processingNotes(processing: OnlineDocument['versions'][number]['processing']): { info: string[]; warning: string | null } {
  if (!processing) return { info: [], warning: null };
  const info: string[] = [];
  const removed = Object.keys(processing.removed).map((kind) => REMOVED[kind] ?? kind);
  if (removed.length) info.push(`Bản đọc đã gỡ ${removed.join(', ')}. Bản gốc giữ nguyên trong kho lưu trữ.`);
  const { ocr } = processing;
  if (ocr) {
    const missed = ocr.tried - ocr.recognised;
    info.push(`Đã nhận dạng chữ (OCR) ${ocr.recognised} trang ảnh${missed ? `, ${missed} trang không đọc ra chữ` : ''}. Bạn đọc tìm được trong nội dung.`);
  }
  const warning = processing.ocrProblem
    ? 'Chưa nhận dạng được chữ vì bản quét quá nặng hoặc quá lâu. Bản đọc vẫn mở được nhưng chưa tìm trong nội dung được; có thể tách nhỏ tệp rồi tải phiên bản mới.'
    : ocr?.skipped
      ? `Còn ${ocr.skipped} trang chưa nhận dạng vì tệp vượt giới hạn số trang được OCR. Có thể tách tệp rồi tải lại.`
      : null;
  return { info, warning };
}
