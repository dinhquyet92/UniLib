import type { Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';

export const PURPOSES = ['history', 'optional_mail', 'personalisation', 'ai'] as const;
export type Purpose = (typeof PURPOSES)[number];
export type Channel = 'web' | 'counter' | 'import' | 'legacy';
/** Phiên bản lời văn xin đồng ý hiện hành. Đổi nghĩa lời văn thì tăng số này và hỏi lại (docs/dac-ta/phap-ly-vn.md, mục 3.2). */
export const CONSENT_VERSION = 'v1';

/** Ghi một lần đổi đồng ý, cùng giao dịch với thay đổi mà nó cho phép. Chỉ thêm, không sửa dòng cũ. */
export async function recordConsent(tx: Tx, personId: string, purpose: Purpose, granted: boolean, channel: Channel = 'web'): Promise<void> {
  await tx.query(sql`
    INSERT INTO privacy.consent_event (person_id, purpose, granted, version, channel)
    VALUES (${personId}, ${purpose}, ${granted}, ${CONSENT_VERSION}, ${channel})`);
}

export interface ConsentState {
  readonly purpose: Purpose;
  readonly granted: boolean;
  readonly version: string | null;
  readonly at: string | null;
}

/**
 * Hiệu lực hiện tại của từng mục đích: dòng mới nhất. Không có dòng là không đồng ý, trừ `history` đã bật từ trước khi có
 * sổ đồng ý (iam.person.keep_history): coi là đồng ý theo phiên bản 'cu'.
 */
export async function consentStates(tx: Tx, personId: string): Promise<ConsentState[]> {
  const rows = await tx.query<{ purpose: Purpose; granted: boolean; version: string; at: Date }>(sql`
    SELECT DISTINCT ON (purpose) purpose, granted, version, at
      FROM privacy.consent_event WHERE person_id = ${personId} ORDER BY purpose, at DESC, id DESC`);
  const [person] = await tx.query<{ keep: boolean }>(sql`SELECT keep_history AS keep FROM iam.person WHERE id = ${personId}`);
  return PURPOSES.map((purpose) => {
    const row = rows.find((r) => r.purpose === purpose);
    if (row) return { purpose, granted: row.granted, version: row.version, at: row.at.toISOString() };
    if (purpose === 'history' && person?.keep) return { purpose, granted: true, version: 'cu', at: null };
    return { purpose, granted: false, version: null, at: null };
  });
}

/** Người này đang đồng ý mục đích đó không. Gọi ngay trước khi làm việc cần đồng ý. */
export async function hasConsent(tx: Tx, personId: string, purpose: Purpose): Promise<boolean> {
  return (await consentStates(tx, personId)).find((s) => s.purpose === purpose)!.granted;
}

/**
 * Trợ lý AI gửi câu hỏi cho nhà cung cấp bên ngoài, nên cần đồng ý `ai`. Chỉ áp khi trường đã bật cờ `privacy_requests`
 * (chưa bật thì chưa có chỗ để bạn đọc đồng ý, và trường chưa qua duyệt pháp chế).
 */
export async function aiAllowed(tx: Tx, personId: string): Promise<boolean> {
  const [flag] = await tx.query<{ enabled: boolean }>(sql`SELECT enabled FROM platform.feature WHERE key = 'privacy_requests'`);
  return !flag?.enabled || hasConsent(tx, personId, 'ai');
}
