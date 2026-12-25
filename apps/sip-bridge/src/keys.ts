import { createHash, randomUUID } from 'node:crypto';

const REUSE_MS = 10 * 60_000;

/**
 * Khoá idempotency theo cuốn sách. Gửi lại đúng tin (cùng trạm, cùng nội dung) trong 10 phút thì dùng lại khoá cũ; thao tác
 * khác trên cuốn đó thay khoá, nên không bao giờ nhận lại kết quả cũ, kể cả khi đồng hồ thiết bị đứng yên.
 */
export class KeyBook {
  private readonly books = new Map<string, { fingerprint: string; key: string; at: number }>();

  constructor(private readonly max = 10_000, private readonly now: () => number = Date.now) {}

  keyFor(barcode: string, login: string, body: string): string {
    const fingerprint = createHash('sha256').update(JSON.stringify([login, body])).digest('hex');
    const old = this.books.get(barcode);
    if (old && old.fingerprint === fingerprint && this.now() - old.at < REUSE_MS) return old.key;
    const key = randomUUID();
    this.books.delete(barcode);
    this.books.set(barcode, { fingerprint, key, at: this.now() });
    if (this.books.size > this.max) this.books.delete(this.books.keys().next().value!);
    return key;
  }
}
