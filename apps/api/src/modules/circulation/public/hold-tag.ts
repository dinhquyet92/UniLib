import { createHash } from 'node:crypto';

/** ETag mạnh của một đặt trước, đổi khi trạng thái hay hạn lấy đổi. */
export const holdTag = (hold: { id: string; state: string; pickupUntil?: string | Date | null }): string =>
  `"${createHash('sha256').update(JSON.stringify([hold.id, hold.state, hold.pickupUntil ? new Date(hold.pickupUntil).toISOString() : null])).digest('base64url').slice(0, 27)}"`;
