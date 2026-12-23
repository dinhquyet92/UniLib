import type { Pool } from 'pg';
import { needsWorker } from './tenant-directory.js';

const WANTED = 3; // khớp platform.ensure_audit_partitions()

/** Giữ cho nhật ký kiểm toán luôn có chỗ ghi các tháng tới. Chỉ worker gọi. */
export class AuditPartitions {
  constructor(private readonly pool: Pool) {}

  /** Tạo phân vùng còn thiếu. Trả về null nếu đủ, nếu không thì là câu cảnh báo cho người vận hành. */
  async ensure(): Promise<string | null> {
    let ahead: number | null = null;
    let reason = 'không rõ nguyên nhân';
    try {
      ahead = await this.ask('SELECT platform.ensure_audit_partitions() AS ahead').catch(needsWorker);
      if (ahead >= WANTED) return null;
    } catch (error) {
      reason = (error as Error).message;
      ahead = await this.ask('SELECT platform.audit_months_ahead() AS ahead').catch(() => null);
    }
    const left =
      ahead === null ? 'Không rõ nhật ký kiểm toán còn chỗ ghi mấy tháng'
      : ahead < 0 ? 'KHẨN CẤP: nhật ký kiểm toán đã hết chỗ ghi, biên mục, nối tài khoản và nạp tệp đang lỗi'
      : ahead === 0 ? 'KHẨN CẤP: nhật ký kiểm toán chỉ còn chỗ ghi tới hết tháng này (giờ UTC)'
      : `Nhật ký kiểm toán còn chỗ ghi cho ${ahead} tháng tới (cần ${WANTED})`;
    return `${left}. Không tạo được phân vùng: ${reason}`;
  }

  private async ask(query: string): Promise<number> {
    const { rows } = await this.pool.query<{ ahead: number }>(query);
    return rows[0]!.ahead;
  }
}
