import { CsvError, each, parseDate, pick, readCsv } from '../course/public/sync.js';
import type { PeopleFeed, PersonFeed, PersonKind } from './public/feed.js';

/** Bằng trần thân yêu cầu của API (app.ts), để tệp tải lên và tệp trong thư mục cùng một giới hạn. */
export const LIMITS = { maxBytes: 10 * 1024 * 1024, maxRows: 60_000 };

const COLUMNS = ['ma_so', 'ho_ten', 'loai', 'khoa', 'email', 'trang_thai', 'tu_ngay', 'den_ngay'];
const KINDS: Record<string, PersonKind> = {
  dai_hoc: 'undergraduate', sinh_vien: 'undergraduate', sau_dai_hoc: 'postgraduate', cao_hoc: 'postgraduate', nghien_cuu_sinh: 'postgraduate',
  giang_vien: 'lecturer', can_bo: 'staff', nhan_vien: 'staff', cuu_sinh_vien: 'alumni',
};
const STATUSES: Record<string, PersonFeed['status']> = {
  '': 'active', hoat_dong: 'active', dang_hoc: 'active', dang_lam_viec: 'active', tam_dung: 'suspended', bao_luu: 'suspended',
  da_nghi: 'departed', tot_nghiep: 'departed', thoi_hoc: 'departed', nghi_viec: 'departed',
};

/** Tệp người học, cán bộ (docs/dac-ta/sis.md, mục 5). Sai cả tệp thì ném CsvError. */
export function readPeople(data: Buffer): PeopleFeed {
  const table = readCsv(data, COLUMNS, ['ma_so', 'ho_ten', 'loai'], LIMITS);
  if (!table.rows.length) throw new CsvError('Tệp chỉ có dòng tiêu đề'); // danh sách đầy đủ mà trống thì cả trường bị coi là vắng mặt
  const lines = each<PersonFeed>(table.rows, (cell, p) => {
    const code = p.code(p.need(cell('ma_so'), 'mã số'), 'Mã số');
    const fullName = p.need(cell('ho_ten'), 'họ tên');
    p.text(fullName, 'Họ tên', 200);
    const email = cell('email').toLowerCase() || null;
    if (email && !/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(email)) p.errors.push(`Email “${email.slice(0, 60)}” không hợp lệ`);
    const kind = pick(KINDS, p.need(cell('loai'), 'loại'));
    if (cell('loai') && !kind) p.errors.push(`Loại “${cell('loai').slice(0, 30)}” không hợp lệ: dùng dai_hoc, sau_dai_hoc, giang_vien, can_bo hoặc cuu_sinh_vien`);
    const status = pick(STATUSES, cell('trang_thai'));
    if (!status) p.errors.push(`Trạng thái “${cell('trang_thai').slice(0, 30)}” không hợp lệ: dùng hoat_dong, tam_dung hoặc da_nghi`);
    const [from, to] = [cell('tu_ngay'), cell('den_ngay')].map((raw) => (raw ? parseDate(raw) : null)) as [string | null, string | null];
    if ((cell('tu_ngay') && !from) || (cell('den_ngay') && !to)) p.errors.push('Ngày phải viết dạng 2026-09-07 hoặc 07/09/2026');
    else if (from && to && to < from) p.errors.push('Ngày kết thúc trước ngày bắt đầu');
    return { code, fullName, email, kind: kind ?? 'staff', orgUnit: p.text(cell('khoa'), 'Khoa', 100), status: status ?? 'active', from, to };
  });
  const codes = table.rows.map(({ cells }) => cells.ma_so ?? '');
  return {
    lines, ignored: table.unknown,
    codes: new Set(codes.filter(Boolean)), broken: new Set(codes.filter((code, i) => code && !lines[i]!.record)),
  };
}
