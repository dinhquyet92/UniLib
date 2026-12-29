import type { ErmEvents } from '@unilib/contracts/events/erm';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { emitter } from '../events/public/emit.js';
import type { Features } from '../events/public/features.js';
import { FEATURE } from './eresources.js';
import { CANCEL_DAYS } from './licence.js';

const emit = emitter<ErmEvents>();
const DEFAULT_NOTICE = 60;

/**
 * Nhắc hợp đồng sắp hết hạn và thoả thuận sắp tới hạn báo huỷ. Mỗi việc một câu UPDATE ... RETURNING đánh dấu rồi mới phát,
 * nên hai worker chạy cùng lúc cũng không phát hai lần. Không đụng `warnExpiring` của kỳ đăng ký (docs/dac-ta/ill-nhan-authority.md, 3.4.2).
 */
export class Renewals {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
  ) {}

  @BackgroundJob({ name: 'Nhắc hợp đồng CSDL sắp hết hạn và hạn báo huỷ', everyMs: 6 * 3_600_000, scope: 'tenant' })
  async remind(): Promise<void> {
    if (!(await this.features.isOn(FEATURE))) return;
    await this.db.transaction(async (tx) => {
      // Báo trước theo thoả thuận đang hiệu lực có số ngày lớn nhất; không có thoả thuận thì 60 ngày.
      const licences = await tx.query<{ licenceId: string; endsOn: string; daysLeft: number }>(sql`
        UPDATE eresource.licence l SET expiry_notified_at = now()
         WHERE l.status = 'active' AND l.expiry_notified_at IS NULL AND l.ends_on IS NOT NULL
           AND l.ends_on BETWEEN (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AND (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + coalesce(
                 (SELECT max(a.notice_days) FROM eresource.agreement a WHERE (a.tenant_id, a.licence_id) = (l.tenant_id, l.id) AND a.status = 'active'), ${DEFAULT_NOTICE}::int)
        RETURNING l.id AS "licenceId", l.ends_on::text AS "endsOn", (l.ends_on - (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS "daysLeft"`);
      for (const { licenceId, endsOn, daysLeft } of licences) {
        await emit(tx, 'vn.edu.unilib.eresource.licence_expiring.v1', `licences/${licenceId}`, { licenceId, endsOn, daysLeft });
      }
      const agreements = await tx.query<{ agreementId: string; resourceId: string; cancelBy: string; daysLeft: number }>(sql`
        UPDATE eresource.agreement a SET notice_notified_at = now()
         WHERE a.status = 'active' AND a.notice_notified_at IS NULL AND a.cancel_by IS NOT NULL
           AND a.cancel_by BETWEEN (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AND (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + ${CANCEL_DAYS}::int
        RETURNING a.id AS "agreementId", a.resource_id AS "resourceId", a.cancel_by::text AS "cancelBy", (a.cancel_by - (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS "daysLeft"`);
      for (const { agreementId, resourceId, cancelBy, daysLeft } of agreements) {
        await emit(tx, 'vn.edu.unilib.eresource.cancel_by.v1', `agreements/${agreementId}`, { agreementId, resourceId, cancelBy, daysLeft });
      }
    });
  }
}
