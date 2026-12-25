import { type ApiClient, Refused, Unreachable } from './api.js';
import type { Config, Station } from './config.js';
import type { KeyBook } from './keys.js';
import { dueDate, fieldsOf, message, sipDate } from './protocol.js';

export interface StationSession {
  readonly station: string;
  readonly library: { readonly id: string; readonly code: string; readonly name: string };
  readonly school: unknown;
}
interface Patron {
  code: string;
  name: string;
  blocks: { code: string; message: string }[];
  openLoans: number;
  overdueLoans: number;
  holdsReady: number;
  holdsWaiting: number;
  balance: number;
}
interface Item {
  barcode: string;
  title: string;
  state: 'available' | 'on_loan' | 'reserved' | 'not_loanable' | 'lost';
  dueAt: string | null;
  library: { id: string; code: string; name: string };
  here: boolean;
}
interface Checkout { already: boolean; title: string; dueAt: string }
interface Checkin {
  returned: boolean;
  title: string;
  daysLate: number;
  fine: number;
  hold: { libraryId: string; pickupUntil: string; here: boolean } | null;
  transferTo?: string;
}
interface Renew { title: string; dueAt: string }

const OFFLINE = 'Không nối được máy chủ thư viện, hãy mang sách ra quầy';
const BROKEN = 'Không thực hiện được, hãy mang sách ra quầy';

const CIRCULATION = { available: '03', on_loan: '04', reserved: '08', lost: '12', not_loanable: '01' } as const;

/** Vị trí bật trong 14 ký tự trạng thái bạn đọc: 0 cấm mượn, 1 cấm gia hạn, 3 cấm đặt, 6 quá nhiều sách quá hạn, 10 nợ phí. */
const BLOCKED: Record<string, number[]> = {
  patron_inactive: [0, 1, 3], no_affiliation: [0, 1, 3], has_debt: [0, 10], has_overdue: [0, 6],
};
const status = (positions: number[]) => Array.from({ length: 14 }, (_, i) => (positions.includes(i) ? 'Y' : ' ')).join('');
const count = (n: number) => String(Math.min(Math.max(Math.trunc(n) || 0, 0), 9999)).padStart(4, '0');

/** Các lệnh sau khi trạm đã đăng nhập. */
export class Commands {
  /** false khi lần gọi API gần nhất không tới được máy chủ. */
  online = true;

  constructor(
    private readonly config: Config,
    private readonly station: Station,
    private readonly client: ApiClient,
    private readonly keys: KeyBook,
    private readonly log: (line: string) => void,
    public library: StationSession['library'] | null = null,
  ) {}

  private async api<T>(method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
    try {
      const result = await this.client.call<T>(method, `/v1/self-service/${path}`, body);
      this.online = true;
      return result;
    } catch (error) {
      this.online = !(error instanceof Unreachable);
      // Chỉ ghi đường dẫn và mã: thân trả lời có thể chứa dữ liệu bạn đọc.
      const why = error instanceof Refused ? error.code : (error as Error).message;
      this.log(`trạm ${this.station.login}: ${path} không được (${why})`);
      throw error;
    }
  }

  /** Kiểm máy đã được khai ở UniLib và biết cơ sở đặt máy. */
  async open(): Promise<void> {
    const session = await this.api<StationSession>('GET', 'session');
    if (typeof session.library?.code !== 'string') throw new Error('phiên không có cơ sở');
    this.library = session.library;
  }

  private now() {
    return sipDate(new Date(), this.config.timeZone);
  }

  private explain(error: unknown): string {
    if (error instanceof Refused) return error.message;
    return error instanceof Unreachable ? OFFLINE : BROKEN;
  }

  /** null: lệnh không hỗ trợ. */
  async run(code: string, body: string): Promise<string | null> {
    switch (code) {
      case '99':
        // Đang mất nối thì thử lại, nếu không trạm thấy offline sẽ chẳng gửi gì nữa.
        if (!this.online) await this.open().catch(() => undefined);
        return null;
      case '23': return this.patron(body, 21, false);
      case '63': return this.patron(body, 31, true);
      case '11': return this.checkout(body);
      case '09': return this.checkin(body);
      case '29': return this.renew(body);
      case '17': return this.item(body);
      case '35': {
        const f = fieldsOf(body, 18);
        return message(`36Y${this.now()}`, [['AO', this.config.institution], ['AA', f.AA ?? '']]);
      }
      default: return null;
    }
  }

  private async patron(body: string, fixed: number, full: boolean): Promise<string> {
    const code = fieldsOf(body, fixed).AA ?? '';
    const language = body.slice(2, 5).padEnd(3, '0');
    let patron: Patron | undefined;
    let notice: string | undefined;
    let valid: string | undefined = 'N';
    try {
      patron = await this.api<Patron>('POST', 'patrons/lookup', { code });
      // UniLib không giữ PIN hay mật khẩu bạn đọc, nên CQ (mật khẩu đúng) luôn là Y với bạn đọc có thật.
      valid = 'Y';
      notice = patron.blocks.map((block) => block.message).join('. ') || undefined;
    } catch (error) {
      // Mất nối thì không biết bạn đọc có hợp lệ không: bỏ BL, CQ.
      if (!(error instanceof Refused)) valid = undefined;
      notice = this.explain(error);
    }
    const flags = status(patron ? patron.blocks.flatMap((block) => BLOCKED[block.code] ?? [0]) : [0, 1, 3]);
    // Số sách: đặt trước đã sẵn, quá hạn, đang mượn, phạt (để trống), thu hồi, đang chờ.
    const counts = !full ? '' : !patron ? ' '.repeat(24)
      : count(patron.holdsReady) + count(patron.overdueLoans) + count(patron.openLoans) + '    ' + '0000' + count(patron.holdsWaiting);
    return message(`${full ? '64' : '24'}${flags}${language}${this.now()}${counts}`, [
      ['AO', this.config.institution], ['AA', code], ['AE', patron?.name ?? ''], ['BL', valid], ['CQ', valid],
      ['BH', patron && 'VND'], ['BV', patron && String(patron.balance)], ['AF', notice],
    ]);
  }

  private async checkout(body: string): Promise<string> {
    // Cờ "no block" (mượn ngoại tuyến) không được hỗ trợ: vẫn xét như một lượt mượn thường.
    const { AA = '', AB = '' } = fieldsOf(body, 38);
    const key = this.keys.keyFor(AB, this.station.login, body);
    let result: Checkout | undefined;
    let notice: string | undefined;
    try {
      result = await this.api<Checkout>('POST', 'checkout', { patron: AA, barcode: AB, key });
      if (result.already) notice = 'Bạn đang mượn cuốn này rồi';
    } catch (error) {
      notice = this.explain(error);
    }
    // ok, gia hạn, băng từ (không biết), khử từ.
    return message(`12${result ? '1' : '0'}${result?.already ? 'Y' : 'N'}U${result ? 'Y' : 'N'}${this.now()}`, [
      ['AO', this.config.institution], ['AA', AA], ['AB', AB], ['AJ', result?.title ?? ''],
      ['AH', dueDate(result?.dueAt ?? null, this.config.timeZone)], ['AF', notice],
    ]);
  }

  private async renew(body: string): Promise<string> {
    const { AA = '', AB = '' } = fieldsOf(body, 38);
    const key = this.keys.keyFor(AB, this.station.login, body);
    let result: Renew | undefined;
    let notice: string | undefined;
    try {
      result = await this.api<Renew>('POST', 'renew', { patron: AA, barcode: AB, key });
    } catch (error) {
      notice = this.explain(error);
    }
    const ok = result ? '1Y' : '0N';
    return message(`30${ok}UN${this.now()}`, [
      ['AO', this.config.institution], ['AA', AA], ['AB', AB], ['AJ', result?.title ?? ''],
      ['AH', dueDate(result?.dueAt ?? null, this.config.timeZone)], ['AF', notice],
    ]);
  }

  private async checkin(body: string): Promise<string> {
    const { AB = '' } = fieldsOf(body, 37);
    const key = this.keys.keyFor(AB, this.station.login, body);
    let result: Checkin | undefined;
    const notes: string[] = [];
    try {
      result = await this.api<Checkin>('POST', 'checkin', { barcode: AB, key });
      if (!result.returned) notes.push('Cuốn này không có ai mượn');
      if (result.fine > 0) notes.push(`Trả trễ ${result.daysLate} ngày, tiền phạt ${result.fine.toLocaleString('vi-VN')} đ`);
      if (result.hold) notes.push(result.hold.here ? 'Để riêng cho người đặt trước' : 'Người đặt trước nhận ở cơ sở khác');
      if (result.transferTo) notes.push(`Chuyển sách tới cơ sở ${result.transferTo}`);
    } catch (error) {
      notes.push(this.explain(error));
    }
    // CV: 01 giữ tại đây, 02 giữ cho cơ sở khác, 04 chuyển cơ sở, 99 khác. Trả không được thì cũng không xếp lên kệ.
    const alert = !result ? '99' : result.hold ? (result.hold.here ? '01' : '02') : result.transferTo ? '04' : undefined;
    // ok, nhiễm từ lại, băng từ (không biết), báo động. Không gửi AA: trạm trả sách không được biết ai mượn.
    return message(`10${result ? '1Y' : '0N'}U${alert ? 'Y' : 'N'}${this.now()}`, [
      ['AO', this.config.institution], ['AB', AB], ['AQ', this.library?.code ?? ''], ['AJ', result?.title],
      ['CL', result?.transferTo], ['CV', alert], ['AF', notes.join('. ') || undefined],
    ]);
  }

  private async item(body: string): Promise<string> {
    const { AB = '' } = fieldsOf(body, 18);
    let item: Item | undefined;
    let notice: string | undefined;
    try {
      item = await this.api<Item>('POST', 'items/lookup', { barcode: AB });
      if (!item.here && item.library) notice = `Sách của ${item.library.name}`;
    } catch (error) {
      notice = this.explain(error);
    }
    // Tình trạng, dải an ninh (02: 3M Tattle-Tape), loại phí (01: khác).
    return message(`18${item ? (CIRCULATION[item.state] ?? '01') : '01'}0201${this.now()}`, [
      ['AB', AB], ['AJ', item?.title ?? ''], ['AH', item?.state === 'on_loan' ? dueDate(item.dueAt, this.config.timeZone) : undefined],
      ['AQ', item?.library?.code], ['AF', notice],
    ]);
  }
}
