import type { InstanceKind } from './catalog-reader.js';
import { derive, merge } from './marc/mapping.js';
import type { StoredRecord } from './cataloging.service.js';

export { kindFits } from './marc/mapping.js';

/** Loại mà MARC của biểu ghi cho thấy (sau khi ghép phần biểu mẫu đã sửa). Dùng cho sửa metadata hàng loạt. */
export const derivedKind = ({ id, createdAt, form, marc }: StoredRecord): InstanceKind =>
  derive(merge(marc, form, { id, at: createdAt })).form.kind;
