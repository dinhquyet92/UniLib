import type { CirculationEvents } from '@unilib/contracts/events/circulation';
import { emitter } from '../events/public/emit.js';

/** Ghi sự kiện mượn trả cùng giao dịch với thay đổi; kiểu ở packages/contracts. */
export const emit = emitter<CirculationEvents>();
