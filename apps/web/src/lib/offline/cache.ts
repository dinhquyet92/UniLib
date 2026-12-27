// Đệm mã hoá của một phiên đọc (docs/dac-ta/doc-offline.md mục 4). Khoá giải mã do cổng media cấp sau khi kiểm vé, thiết bị
// và quyền đọc; chỉ nằm trong RAM (CryptoKey không xuất được), tắt tab là mất. Mọi lỗi của đệm đều lặng lẽ lùi về đọc online.
import { decryptBlock } from './block';
import { sign, unb64 } from './device';
import {
  aad, type Book, choicesUpTo, effectiveLimit, isStale, MB, MAX_EVENTS, pickEvictions,
} from './policy';
import {
  addEvent, clearCache, countEvents, deleteBook, deleteEvents, delBlock, forgetDevice, getBlock, getBook, getDevice, getLastOnline,
  getSettings, listBooks, listEvents, putBlock, putBook, setDevice, touchOnline, kvSet,
} from './store';

/** Cách trình đọc gọi cổng media: kèm vé hiện tại; `ticket()` để gửi sự kiện đọc. */
export interface Gateway {
  readonly gateway: (path: string, body?: object) => Promise<Response>;
  readonly ticket: () => string;
}

export type Unlock =
  | { readonly ok: true; readonly cache: PageCache }
  | { readonly ok: false; readonly reason: string };

const FLUSH_EVERY = 20;

interface UnlockReply {
  key: string;
  keyVersion?: number;
  fileId: string;
  nextSeq: number;
  maxMb?: number;
}

/** Trạng thái cho trang quản lý: số đã dùng tự đếm theo từng cuốn, chỗ trống do trình duyệt ước lượng. */
export interface Usage {
  readonly books: Book[];
  readonly used: number;
  readonly limit: number;
  readonly free: number | null;
  readonly settings: Awaited<ReturnType<typeof getSettings>>;
}

export async function usage(): Promise<Usage> {
  const [books, settings, estimate] = await Promise.all([listBooks(), getSettings(), estimateStorage()]);
  const used = books.reduce((sum, { bytes }) => sum + bytes, 0);
  return {
    books, used, settings, limit: effectiveLimit(settings.limitMb, settings.maxMb, estimate, used),
    free: estimate?.quota !== undefined && estimate.usage !== undefined ? Math.max(0, estimate.quota - estimate.usage) : null,
  };
}

async function estimateStorage(): Promise<{ usage?: number; quota?: number } | null> {
  try {
    return (await navigator.storage?.estimate?.()) ?? null;
  } catch {
    return null;
  }
}

/** Gọi khi mở trang quản lý: quá 30 ngày không gặp mạng thì xoá. Trả true nếu vừa xoá. */
export async function purgeIfStale(now = Date.now()): Promise<boolean> {
  if (!isStale(await getLastOnline(), now)) return false;
  await clearCache();
  await touchOnline(now);
  return true;
}

export class PageCache {
  private pendingBook: Book | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private sinceFlush = 0;
  /** Hết chỗ mà không xoá được thêm: thôi lưu trong phiên này, vẫn hiển thị trang. */
  private full = false;

  private constructor(
    readonly fileId: string,
    readonly deviceId: string,
    private readonly key: CryptoKey,
    private readonly title: string,
    private readonly pages: number,
  ) {}

  /**
   * Mở khoá đệm cho một tài liệu. `gateway(path, body)` gọi cổng media bằng vé hiện tại. Không bao giờ ném: không mở khoá được
   * thì trả lý do và trình đọc đọc online như thường. Cổng từ chối rõ ràng (thu hồi, bản chép) thì xoá đệm.
   */
  static async unlock(fileId: string, title: string, pages: number, io: Gateway): Promise<Unlock> {
    const { gateway } = io;
    try {
      const settings = await getSettings();
      if (!settings.enabled) return { ok: false, reason: 'disabled' };
      const device = await getDevice();
      if (!device) return { ok: false, reason: 'no_device' };
      if (isStale(await getLastOnline(), Date.now())) await clearCache(); // quá 30 ngày: xoá, rồi vẫn mở khoá được vì đang có mạng
      const challenge = await gateway('/v1/cache/challenge');
      if (!challenge.ok) return { ok: false, reason: 'unavailable' };
      const { nonce } = (await challenge.json()) as { nonce: string };
      const sig = await sign(`unlock|${nonce}|${device.seq}`);
      if (!sig) return { ok: false, reason: 'no_device' };
      const reply = await gateway('/v1/cache/unlock', { deviceId: device.id, nonce, seq: device.seq, sig });
      if (!reply.ok) {
        const { reason } = (await reply.json().catch(() => ({}))) as { reason?: string };
        // Máy chủ nói rõ máy này không còn hợp lệ: không giữ dữ liệu của máy đó nữa.
        if (reply.status === 409 || (reply.status === 403 && (reason === 'device_unknown' || reason === 'device_revoked' || reason === 'fork_detected'))) {
          await forgetDevice();
        } else if (reply.status === 403 && (reason === 'offline_off' || reason === 'not_allowed')) {
          await deleteBook(fileId);
        }
        return { ok: false, reason: reason ?? String(reply.status) };
      }
      const got = (await reply.json()) as UnlockReply;
      if (got.fileId !== fileId) return { ok: false, reason: 'changed' };
      const raw = unb64(got.key);
      const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
      raw.fill(0);
      await setDevice({ ...device, seq: got.nextSeq });
      await touchOnline();
      if (typeof got.maxMb === 'number') {
        const { maxMb, limitMb } = await getSettings();
        if (maxMb !== got.maxMb) await kvSet('settings', { ...settings, maxMb: got.maxMb, limitMb: Math.min(limitMb, got.maxMb) });
      }
      const cache = new PageCache(fileId, device.id, key, title, pages);
      await cache.flushEvents(io.ticket()).catch(() => {});
      return { ok: true, cache };
    } catch {
      return { ok: false, reason: 'error' };
    }
  }

  /** Trang đã lưu, giải mã sẵn. null: chưa có, hỏng (coi như chưa có và xoá), hay lỗi bất kỳ. */
  async get(page: number): Promise<Blob | null> {
    try {
      const block = await getBlock(this.fileId, page);
      if (!block) return null;
      const plain = await this.decrypt(block, page);
      if (!plain) {
        await delBlock(this.fileId, page).catch(() => {});
        return null;
      }
      this.touch();
      await addEventSafe({ fileId: this.fileId, page, at: Date.now(), key: crypto.randomUUID() });
      this.sinceFlush++;
      return new Blob([plain], { type: 'image/webp' });
    } catch {
      return null;
    }
  }

  /** Bản mã vừa tải về → ảnh. null nếu hỏng. */
  async open(block: ArrayBuffer, page: number): Promise<Blob | null> {
    const plain = await this.decrypt(block, page);
    return plain ? new Blob([plain], { type: 'image/webp' }) : null;
  }

  /** Lưu bản mã. Lỗi hay hết chỗ chỉ khiến trang không được lưu; không bao giờ ném. */
  async put(page: number, block: ArrayBuffer): Promise<boolean> {
    if (this.full) return false;
    try {
      if (!(await this.makeRoom(block.byteLength))) return (this.full = true), false;
      try {
        await putBlock(this.fileId, page, block);
      } catch (error) {
        if (!isQuota(error)) throw error;
        // Trình duyệt hết chỗ trước mức đã chọn: xoá cuốn lâu không đọc nhất rồi thử lại một lần.
        if (!(await this.evictOldest())) return (this.full = true), false;
        await putBlock(this.fileId, page, block);
      }
      await this.addBytes(block.byteLength);
      return true;
    } catch {
      this.full = true;
      return false;
    }
  }

  /** Gửi các sự kiện đọc từ đệm của cuốn này; thất bại thì để lần sau. */
  async flushEvents(ticket: string): Promise<void> {
    if (!ticket) return;
    const mine = (await listEvents()).filter(({ event }) => event.fileId === this.fileId).slice(0, 200);
    if (mine.length === 0) return;
    const sent = await sendEvents(ticket, mine.map(({ event }) => ({ page: event.page, at: event.at, key: event.key })));
    if (sent) await deleteEvents(mine.map(({ id }) => id));
  }

  /** Đóng phiên: chờ ghi nốt lần đọc cuối của cuốn. */
  async close(ticket: string): Promise<void> {
    clearTimeout(this.flushTimer);
    await this.saveBook().catch(() => {});
    await this.flushEvents(ticket).catch(() => {});
  }

  private decrypt(block: ArrayBuffer, page: number): Promise<ArrayBuffer | null> {
    return decryptBlock(this.key, block, aad(this.fileId, page, this.deviceId)); // null cả khi khoá chính đệm đã xoay
  }

  private async book(): Promise<Book> {
    return this.pendingBook ?? (await getBook(this.fileId)) ?? { fileId: this.fileId, title: this.title, bytes: 0, pages: this.pages, lastRead: Date.now() };
  }

  private async addBytes(bytes: number): Promise<void> {
    const book = await this.book();
    this.pendingBook = { ...book, title: this.title, bytes: book.bytes + bytes, lastRead: Date.now() };
    await this.saveBook();
  }

  private touch(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.book().then((book) => {
        this.pendingBook = { ...book, lastRead: Date.now() };
        return this.saveBook();
      }).catch(() => {});
    }, 2_000);
  }

  private async saveBook(): Promise<void> {
    if (!this.pendingBook) return;
    const book = this.pendingBook;
    this.pendingBook = null;
    await putBook(book);
  }

  /** Bảo đảm thêm `need` byte vẫn nằm trong mức hiệu lực; không đủ thì xoá nguyên cuốn lâu không đọc nhất. */
  private async makeRoom(need: number): Promise<boolean> {
    const [books, settings, estimate] = await Promise.all([listBooks(), getSettings(), estimateStorage()]);
    const used = books.reduce((sum, { bytes }) => sum + bytes, 0);
    const limit = effectiveLimit(settings.limitMb, settings.maxMb, estimate, used);
    const drop = pickEvictions(books, this.fileId, limit, need);
    if (drop === null) return false;
    for (const id of drop) await deleteBook(id);
    return true;
  }

  private async evictOldest(): Promise<boolean> {
    const others = (await listBooks()).filter(({ fileId }) => fileId !== this.fileId).sort((a, b) => a.lastRead - b.lastRead);
    if (others.length === 0) return false;
    await deleteBook((others[0] as Book).fileId);
    return true;
  }

  /** Sắp tới ngưỡng thì báo cho `flush` biết (trình đọc gọi sau mỗi trang). */
  get wantsFlush(): boolean {
    return this.sinceFlush >= FLUSH_EVERY;
  }
  resetFlush(): void {
    this.sinceFlush = 0;
  }
}

async function addEventSafe(event: Parameters<typeof addEvent>[0]): Promise<void> {
  try {
    if ((await countEvents()) < MAX_EVENTS) await addEvent(event);
  } catch {
    // Thống kê là phụ: không được làm hỏng việc đọc.
  }
}

async function sendEvents(ticket: string, events: { page: number; at: number; key: string }[]): Promise<boolean> {
  try {
    const response = await fetch('/api/thiet-bi/events', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket, events }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Dùng cho trang quản lý. */
export const limitChoices = (maxMb: number) => choicesUpTo(maxMb);
export const mb = (bytes: number) => bytes / MB;
function isQuota(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'QuotaExceededError' || error.code === 22);
}
