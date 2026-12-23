const FIRST_MS = 1_000;
const MAX_MS = 30_000;

/**
 * Giãn cách lần thử lại khi máy chủ ngoài hỏng, để mỗi yêu cầu không phải chờ hết 5 giây và máy chủ
 * vừa sống lại không bị dồn dập. Hỏng một lần thì thử lại ngay, vì thường chỉ là trục trặc mạng; hỏng
 * liên tiếp thì nghỉ 1, 2, 4... tới 30 giây, trong lúc đó báo lỗi luôn.
 */
export class Backoff {
  private readonly failures = new Map<string, { count: number; until: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  async run<T>(key: string, job: () => Promise<T>): Promise<T> {
    if ((this.failures.get(key)?.until ?? 0) > this.now()) throw new Error('Máy chủ vừa hỏng, chưa tới lúc thử lại');
    try {
      const result = await job();
      this.failures.delete(key);
      return result;
    } catch (error) {
      const count = (this.failures.get(key)?.count ?? 0) + 1;
      const pause = count === 1 ? 0 : Math.min(FIRST_MS * 2 ** (count - 2), MAX_MS);
      this.failures.set(key, { count, until: this.now() + pause });
      throw error;
    }
  }
}
