// Quy tắc thuần của đệm offline (docs/dac-ta/doc-offline.md mục 4, 4.1). Không chạm trình duyệt nên thử được bằng node.

export const MB = 1024 * 1024;
export const DAY_MS = 86_400_000;
/** Quá chừng này không gặp mạng thì xoá đệm, ở lần mở sau (PWA đóng thì không tự chạy). */
export const STALE_DAYS = 30;
export const DEFAULT_LIMIT_MB = 300;
export const LIMIT_CHOICES_MB = [100, 300, 1024, 2048] as const;
/** Chừa lại cho trình duyệt, đừng ăn hết chỗ trống. */
const FREE_MARGIN = 50 * MB;
/** Trần số sự kiện đọc chờ gửi. */
export const MAX_EVENTS = 500;

export interface Book {
  readonly fileId: string;
  readonly title: string;
  readonly bytes: number;
  readonly pages: number;
  readonly lastRead: number;
}

export const isStale = (lastOnline: number | undefined, now: number): boolean =>
  lastOnline !== undefined && now - lastOnline > STALE_DAYS * DAY_MS;

/** Các mức chọn được: những mức không vượt trần do máy chủ đặt (luôn còn ít nhất mức nhỏ nhất). */
export const choicesUpTo = (maxMb: number): number[] => {
  const ok = LIMIT_CHOICES_MB.filter((mb) => mb <= maxMb);
  return ok.length ? [...ok] : [LIMIT_CHOICES_MB[0]];
};

/**
 * Mức hiệu lực (byte) = min(mức bạn đọc chọn, trần của trường, chỗ trình duyệt còn cho). `estimate` chỉ là ước lượng,
 * nên số đã dùng của đệm tự đếm (`ownBytes`) mới là số tin được; chỗ trình duyệt còn cho tính cho cả phần đệm đang giữ.
 */
export function effectiveLimit(
  chosenMb: number, maxMb: number, estimate: { readonly usage?: number; readonly quota?: number } | null, ownBytes: number,
): number {
  const wanted = Math.min(chosenMb, maxMb) * MB;
  if (!estimate || estimate.quota === undefined || estimate.usage === undefined) return wanted;
  const room = Math.max(0, estimate.quota - estimate.usage - FREE_MARGIN) + ownBytes;
  return Math.min(wanted, room);
}

/**
 * Cần thêm `need` byte thì xoá cuốn nào? Xoá nguyên cuốn, cuốn lâu không đọc nhất trước, không đụng cuốn `keep` (đang mở).
 * null: xoá hết cuốn khác vẫn không đủ chỗ.
 */
export function pickEvictions(books: readonly Book[], keep: string, limit: number, need: number): string[] | null {
  let used = books.reduce((sum, { bytes }) => sum + bytes, 0);
  const out: string[] = [];
  for (const book of [...books].filter(({ fileId }) => fileId !== keep).sort((a, b) => a.lastRead - b.lastRead)) {
    if (used + need <= limit) break;
    out.push(book.fileId);
    used -= book.bytes;
  }
  return used + need <= limit ? out : null;
}

export const blockKey = (fileId: string, page: number) => `${fileId}:${page}`;
export const aad = (fileId: string, page: number, deviceId: string) => `cache:${fileId}:${page}:${deviceId}`;
