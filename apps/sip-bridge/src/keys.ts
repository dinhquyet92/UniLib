import { createHash } from 'node:crypto';

/**
 * Dấu vân tay của một tin SIP2 để máy chủ dựng khoá idempotency: SHA-256 của (tên trạm, nội dung tin đã bỏ số thứ tự AY và
 * checksum AZ). Cầu nối không giữ sổ nào, nên khởi động lại giữa hai lần gửi vẫn ra cùng dấu vân tay; máy chủ nhớ khoá
 * (`circulation.kiosk_operation`) và quyết định dùng lại hay đổi (docs/dac-ta/api-cong-khai.md, mục 3.7).
 */
export const fingerprintOf = (login: string, body: string): string => createHash('sha256').update(JSON.stringify([login, body])).digest('hex');
