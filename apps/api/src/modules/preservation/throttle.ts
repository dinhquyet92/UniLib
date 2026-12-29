import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Đọc luồng với trần tốc độ: sau mỗi khối, nếu đã đọc nhanh hơn trần thì nghỉ cho đủ. Không đọc tiếp lúc nghỉ nên kết
 * nối tới kho tự chậm theo (backpressure), và bộ nhớ chỉ giữ một khối. Dừng ngay khi `signal` bị huỷ.
 */
export class Throttle {
  private readonly started = performance.now();
  private bytes = 0;

  constructor(
    private readonly bytesPerSecond: number,
    private readonly signal: AbortSignal,
  ) {}

  /** Gọi sau mỗi khối đã đọc. */
  async took(length: number): Promise<void> {
    this.signal.throwIfAborted();
    this.bytes += length;
    const ahead = (this.bytes / this.bytesPerSecond) * 1000 - (performance.now() - this.started);
    // Nghỉ từng đoạn ≥ 20 ms thay vì từng khối, để không gọi hẹn giờ liên tục.
    if (ahead >= 20) await sleep(ahead, undefined, { signal: this.signal });
  }
}
