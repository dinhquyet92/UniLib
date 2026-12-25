import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';

/** Đủ cho một buổi duyệt. Hết giờ thì bấm "Đọc thử" lại từ ứng dụng thủ thư. */
const HOURS = 2;

/**
 * Cho một người duyệt đọc thử tài liệu của một biểu ghi chưa công bố. Chỉ gọi từ endpoint đã kiểm vai trò ở ứng dụng
 * quản trị (có bước xác thực thứ hai), vì trình đọc ở cổng bạn đọc không biết người đó đã qua bước này chưa.
 * Quyền vẫn do decide.ts quyết: giấy phép này chỉ có tác dụng khi bản nộp còn chờ duyệt và vai trò còn hiệu lực.
 */
export async function grantReview(tx: Tx, personId: string, instanceId: string): Promise<void> {
  await tx.query(sql`
    INSERT INTO access.review_grant (person_id, instance_id, expires_at)
    VALUES (${personId}, ${instanceId}, now() + make_interval(hours => ${HOURS}))
    ON CONFLICT (tenant_id, person_id, instance_id) DO UPDATE SET expires_at = EXCLUDED.expires_at`);
}
