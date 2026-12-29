import { HttpException, HttpStatus } from '@nestjs/common';
import { BudgetExceeded, AssistantOff } from './public/errors.js';

export type Refused = { readonly status: 'refused'; readonly reason: 'off' | 'person_budget' | 'school_budget' | 'course_off' | 'consent' };

export const PROVIDER_TIMEOUT_MS = 60_000;

/** Đổi "chưa bật" và "hết hạn mức" thành câu trả lời bình thường để giao diện nói rõ cho người dùng. */
export async function orRefused<T>(work: () => Promise<T>): Promise<T | Refused> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AssistantOff) return { status: 'refused', reason: 'off' };
    if (error instanceof BudgetExceeded && error.limit !== 'index_budget') return { status: 'refused', reason: error.limit };
    throw error;
  }
}

const PER_MINUTE = 10;

/**
 * Giới hạn nhịp hỏi của một người, đếm trong bộ nhớ của máy chủ này. Chỉ để chặn bấm liên tục hay script; trần chi phí thật là
 * hạn mức trong CSDL (Budget).
 */
export class Throttle {
  private readonly recent = new Map<string, number[]>();

  take(key: string, now = Date.now()): void {
    const since = now - 60_000;
    const hits = (this.recent.get(key) ?? []).filter((at) => at > since);
    if (hits.length >= PER_MINUTE) {
      throw new HttpException('Bạn hỏi hơi nhanh. Đợi một phút rồi hỏi tiếp.', HttpStatus.TOO_MANY_REQUESTS);
    }
    hits.push(now);
    this.recent.set(key, hits);
    if (this.recent.size > 10_000) {
      for (const [other, times] of this.recent) if (times.every((at) => at <= since)) this.recent.delete(other);
    }
  }
}
