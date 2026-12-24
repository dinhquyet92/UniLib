import type { Pool } from 'pg';
import { BackgroundJob } from '../jobs/background-job.js';
import { needsWorker } from './tenant-directory.js';

const WANTED = 3; // khớp platform.ensure_audit_partitions()

/** Giữ cho nhật ký kiểm toán luôn có chỗ ghi các tháng tới và gỡ các tháng đã hết hạn lưu trữ. Chỉ worker gọi. */
export class AuditPartitions {
  constructor(private readonly pool: Pool) {}

  @BackgroundJob({ name: 'Phân vùng nhật ký kiểm toán', everyMs: 6 * 3_600_000, scope: 'global' })
  async maintain(): Promise<void> {
    const problems = [await this.ensure()];
    const dropped = await this.dropExpired();
    if (typeof dropped === 'string') problems.push(dropped);
    else if (dropped > 0) console.log(`Đã gỡ ${dropped} phân vùng nhật ký quá 24 tháng`);
    const text = problems.filter((problem) => problem !== null).join('\n');
    if (text) throw new Error(text); // worker ghi lại và thử lại sớm
  }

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

  /**
   * Gỡ phân vùng đã quá hạn lưu trữ 24 tháng (docs/03, mục 3.4). Trả về số phân vùng đã gỡ, hoặc câu cảnh báo.
   * Không gỡ được thì không hỏng gì: dữ liệu chỉ nằm lâu hơn, lần sau thử lại.
   */
  async dropExpired(): Promise<number | string> {
    try {
      const { rows } = await this.pool.query<{ dropped: number }>('SELECT platform.drop_expired_audit_partitions() AS dropped').catch(needsWorker);
      return rows[0]!.dropped;
    } catch (error) {
      const busy = (error as { code?: string }).code === '55P03';
      return `Chưa gỡ được phân vùng nhật ký quá 24 tháng${busy ? ' vì bảng đang bận' : ''}, sẽ thử lại: ${(error as Error).message}`;
    }
  }

  private async ask(query: string): Promise<number> {
    const { rows } = await this.pool.query<{ ahead: number }>(query);
    return rows[0]!.ahead;
  }
}
