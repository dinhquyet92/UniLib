// Phiên đọc phía trình duyệt: giữ vé, xin từng dải tệp, gia hạn vé và dừng ngay khi mất quyền.
import type { Reading } from './reading';

const CHUNK = 2 * 1024 * 1024; // media-gateway phát tối đa 4 MB một lần
const RENEW_AFTER = 4 * 60_000; // vé sống 5 phút

export type Stop =
  | ({ readonly kind: 'refused'; readonly reason: string } & Partial<Reading>)
  | { readonly kind: 'failed'; readonly reason: 'gone' | 'changed' | 'cookie' | 'unsupported' | 'unavailable' };

type Opened = Reading & { session?: { ticket: string; mediaUrl: string; watermarkCode: string | null } };
type Renewed = { allow: boolean; reason: string; session: { ticket: string } | null };

export class Stopped extends Error {}

export interface TextFound {
  readonly total: number;
  readonly pages: { readonly page: number; readonly excerpt: { readonly text: string; readonly match: boolean }[] }[];
}

export class ReadingSession {
  mediaUrl = '';
  size = 0;
  watermarkCode: string | null = null;
  reading: Reading | null = null;
  private ticket = '';
  private ticketAt = 0;
  private renewing: Promise<void> | null = null;
  private readonly gone = new AbortController();

  constructor(
    private readonly objectId: string,
    private readonly on: { stop(stop: Stop): void; notice(text: string | null): void; renewed(): void },
  ) {}

  async open(): Promise<void> {
    const response = await this.post('open', { objectId: this.objectId });
    if (response.status === 404) return this.stop({ kind: 'failed', reason: 'gone' });
    if (response.status === 501) return this.stop({ kind: 'failed', reason: 'unsupported' });
    if (!response.ok) return this.stop({ kind: 'failed', reason: 'unavailable' });
    const opened = (await response.json()) as Opened;
    if (this.gone.signal.aborted) {
      // Bạn đọc đã rời trang trong lúc chờ: trả chỗ ngay.
      if (opened.session) beacon('close', { ticket: opened.session.ticket });
      throw new Stopped();
    }
    if (!opened.session) return this.stop({ ...opened, kind: 'refused' });
    this.reading = opened;
    this.mediaUrl = opened.session.mediaUrl;
    this.watermarkCode = opened.session.watermarkCode;
    this.accept(opened.session.ticket);

    const media = await this.retry(() =>
      fetch(`${this.mediaUrl}/v1/open`, {
        method: 'POST', credentials: 'include', signal: this.gone.signal, headers: { authorization: `Bearer ${this.ticket}` },
      }),
    );
    if (!media.ok) return this.stop({ kind: 'failed', reason: 'unavailable' });
    const { size } = (await media.json()) as { size: number };
    // Thư viện vừa thay tệp mới: không được ghép dải của hai tệp khác nhau.
    if (this.size && this.size !== size) return this.stop({ kind: 'failed', reason: 'changed' });
    this.size = size;
  }

  /** Lấy các byte [begin, end). Tự chờ khi mất mạng hoặc đọc quá nhanh. */
  async range(begin: number, end: number): Promise<Uint8Array> {
    const whole = new Uint8Array(end - begin);
    for (let at = begin; at < end; ) {
      const part = await this.part(at, Math.min(end, at + CHUNK) - 1);
      if (part.length === 0) return this.stop({ kind: 'failed', reason: 'unavailable' });
      whole.set(part, at - begin);
      at += part.length;
    }
    return whole;
  }

  private async part(from: number, to: number): Promise<Uint8Array> {
    for (let expired = 0; ; ) {
      let ticket = '';
      const { status, bytes, reason } = await this.retry(async () => {
        ticket = this.ticket;
        const response = await fetch(`${this.mediaUrl}/v1/content`, {
          credentials: 'include', cache: 'no-store', signal: this.gone.signal,
          headers: { authorization: `Bearer ${ticket}`, range: `bytes=${from}-${to}` },
        });
        if (response.status === 206) return { status: 206, headers: response.headers, bytes: new Uint8Array(await response.arrayBuffer()) };
        const { reason } = (await response.json()) as { reason: string };
        return { status: response.status, headers: response.headers, reason };
      });
      if (bytes) return bytes;
      if (reason === 'ticket_other_device') return this.stop({ kind: 'failed', reason: 'cookie' });
      if (status === 403 && reason) return this.stop({ kind: 'refused', reason });
      if (status !== 401 || ++expired > 3) return this.stop({ kind: 'failed', reason: 'unavailable' });
      if (ticket === this.ticket) await this.renew();
    }
  }

  /** Gọi định kỳ khi trang đang hiện; vé còn mới thì không làm gì. */
  async keepAlive(): Promise<void> {
    if (this.ticket && Date.now() - this.ticketAt > RENEW_AFTER) await this.renew();
  }

  /** Vé mới tinh để gửi kèm biểu mẫu tải về. */
  async freshTicket(): Promise<string> {
    await this.renew();
    return this.ticket;
  }

  /**
   * Tìm trong toàn văn của bản đang mở, trên máy chủ (docs/13). Không phải tải cả tệp như ô tìm của
   * PDF.js. 'busy': tìm quá nhanh; null: lúc này không tìm được.
   */
  async findText(q: string): Promise<TextFound | 'busy' | null> {
    const send = () => fetch('/api/doc/search', { method: 'POST', signal: this.gone.signal, body: JSON.stringify({ ticket: this.ticket, q }) });
    try {
      let response = await send();
      if (response.status === 404 && this.ticket) {
        await this.renew(); // vé vừa hết hạn
        response = await send();
      }
      if (response.status === 429) return 'busy';
      return response.ok ? ((await response.json()) as TextFound) : null;
    } catch {
      return null;
    }
  }

  close(): void {
    if (this.gone.signal.aborted) return;
    this.gone.abort();
    if (this.ticket) beacon('close', { ticket: this.ticket });
  }

  private renew(): Promise<void> {
    this.renewing ??= this.renewNow().finally(() => (this.renewing = null));
    return this.renewing;
  }

  private async renewNow(): Promise<void> {
    const response = await this.post('renew', { ticket: this.ticket });
    if (response.status === 404) {
      await this.open(); // phiên cũ không còn, hoặc vừa đăng nhập, đăng xuất ở thẻ khác
      return this.on.renewed();
    }
    if (!response.ok) return this.stop({ kind: 'failed', reason: 'unavailable' });
    const renewed = (await response.json()) as Renewed;
    if (!renewed.session) return this.stop({ kind: 'refused', reason: renewed.reason });
    this.accept(renewed.session.ticket);
    this.on.renewed();
  }

  private accept(ticket: string): void {
    this.ticket = ticket;
    this.ticketAt = Date.now();
  }

  private post(action: string, body: object): Promise<Response> {
    return this.retry(() => fetch(`/api/doc/${action}`, { method: 'POST', signal: this.gone.signal, body: JSON.stringify(body) }));
  }

  /** Mạng chập chờn, máy chủ bận hay đọc quá nhanh đều là chuyện chờ rồi thử lại. */
  private async retry<T extends { status: number; headers: Headers }>(send: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let wait = Math.min(1_000 * 2 ** attempt, 15_000);
      try {
        const response = await send();
        if (response.status === 429) {
          wait = Number(response.headers.get('retry-after') ?? 60) * 1_000;
          this.on.notice(`Bạn đang mở quá nhiều trang trong một giờ. Trang tiếp theo sẽ hiện sau khoảng ${Math.ceil(wait / 60_000)} phút.`);
        } else if (response.status === 502 || response.status === 503 || response.status === 504) {
          this.on.notice('Máy chủ đang bận, trình đọc đang thử lại.');
        } else {
          this.on.notice(null);
          return response;
        }
      } catch {
        if (this.gone.signal.aborted) throw new Stopped();
        this.on.notice('Mất kết nối, trình đọc đang thử lại.');
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (this.gone.signal.aborted) throw new Stopped();
    }
  }

  private stop(stop: Stop): never {
    if (!this.gone.signal.aborted) {
      this.close();
      this.on.stop(stop);
    }
    throw new Stopped();
  }
}

export function beacon(action: 'close' | 'position', body: object): void {
  navigator.sendBeacon(`/api/doc/${action}`, JSON.stringify(body));
}
