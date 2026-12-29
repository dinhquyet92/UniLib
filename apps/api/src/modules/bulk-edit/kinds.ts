import { kindFits } from '../catalog/public/bulk-edit.js';
import type { InstanceKind } from '../catalog/public.js';

/**
 * Các loại đổi hàng loạt được: chỉ cặp mà MARC không phân biệt (giáo trình cũng là sách, học liệu điện tử cũng là tệp máy
 * tính; marc/mapping.ts, kindFits), nên đổi không phải sửa MARC. Luận văn, tạp chí, tư liệu nghe nhìn... đổi từng biểu ghi.
 */
export const KIND_MOVES: Partial<Record<InstanceKind, readonly InstanceKind[]>> = {
  book: ['textbook', 'other'],
  textbook: ['book'],
  other: ['book'],
  learning_object: ['learning_resource'],
  learning_resource: ['learning_object'],
};

/** Đổi `from` sang `to` có khớp với loại mà MARC của biểu ghi cho thấy không. */
export const kindMoves = (from: InstanceKind, to: InstanceKind, derived: InstanceKind): boolean =>
  (KIND_MOVES[from]?.includes(to) ?? false) && kindFits(to, derived);
