import { Inject, Injectable, Module } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';

export interface OnlineObject {
  readonly id: string;
  readonly instanceId: string;
  readonly label: string;
  /** open: ai cũng đọc được; signed_in: cần đăng nhập; restricted: còn điều kiện khác. */
  readonly access: 'open' | 'signed_in' | 'restricted';
  /** Đọc được từ ngày này (gồm) tới ngày kia (không gồm), dạng YYYY-MM-DD. null: không giới hạn. */
  readonly from: string | null;
  readonly until: string | null;
}

/** Ngày theo giờ Việt Nam. Embargo và giấy phép tính theo ngày này, không theo giờ máy chủ. */
export function today(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now);
}

/** Tài liệu số nào có thể đọc online. Chỉ để hiển thị và lọc, không thay cho bước kiểm quyền khi mở tệp. */
@Injectable()
export class OnlineAccess {
  constructor(@Inject(Database) private readonly db: Database) {}

  of(instanceIds: readonly string[]): Promise<OnlineObject[]> {
    return this.db.transaction((tx) =>
      tx.query<OnlineObject>(sql`
        SELECT digital_object_id AS id, instance_id AS "instanceId", label, access,
               lower(ready)::text AS "from", upper(ready)::text AS until
          FROM access.online_object WHERE instance_id = ANY (${instanceIds}::uuid[])
         ORDER BY array_position(ARRAY['open','signed_in','restricted'], access), digital_object_id`),
    );
  }

  async now(instanceIds: readonly string[]): Promise<OnlineObject[]> {
    const day = today();
    return (await this.of(instanceIds)).filter(
      ({ from, until }) => (from === null || from <= day) && (until === null || day < until),
    );
  }
}

@Module({ providers: [OnlineAccess], exports: [OnlineAccess] })
export class AccessModule {}
