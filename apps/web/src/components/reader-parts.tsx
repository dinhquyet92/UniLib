'use client';

import type { TextFound } from '../lib/reading-session';
import { Marked } from './marked';

/** Phần dùng chung của hai trình đọc (PDF.js và ảnh trang). */

/** Kết quả tìm trên máy chủ, trong toàn văn của bản đang mở. */
export type InText = TextFound | 'busy' | 'failed' | 'searching';

export const ICON = {
  back: 'M15 5l-7 7 7 7', contents: 'M4 6h2M9 6h11M4 12h2M9 12h11M4 18h2M9 18h11', find: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20',
  night: 'M19 14.5A8 8 0 0 1 9.5 5 8 8 0 1 0 19 14.5z', download: 'M12 4v11M7 11l5 5 5-5M5 20h14', up: 'M5 15l7-7 7 7', down: 'M5 9l7 7 7-7',
  minus: 'M5 12h14', note: 'M5 4h14v11l-5 5H5zM14 20v-5h5M8 9h8M8 13h4', plus: 'M5 12h14M12 5v14', close: 'M6 6l12 12M18 6L6 18',
  text: 'M5 7V5h14v2M12 5v14M9 19h6',
} as const;
export const Icon = ({ name }: { name: keyof typeof ICON }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={ICON[name]} />
  </svg>
);

export function TextHits({ result, go }: { result: InText; go(page: number): void }) {
  if (result === 'searching') return <p role="status">Đang tìm.</p>;
  if (result === 'busy') return <p role="status">Bạn tìm hơi nhanh. Chờ một chút rồi bấm tìm lại.</p>;
  if (result === 'failed') return <p role="status">Chưa tìm được trong toàn văn lúc này. Ô tìm phía trên vẫn tìm trong các trang đã mở.</p>;
  if (result.total === 0) return <p role="status">Không thấy trang nào có đủ các từ này.</p>;
  return (
    <>
      <p role="status">{result.total} trang có đủ các từ{result.total > result.pages.length ? `, hiện ${result.pages.length} trang đầu` : ''}.</p>
      <ul>
        {result.pages.map(({ page, excerpt }) => (
          <li key={page}>
            <button type="button" onClick={() => go(page)}>
              <strong>Trang {page}</strong>
              <span><Marked segments={excerpt} /></span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
