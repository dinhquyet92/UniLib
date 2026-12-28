import type { AccountSectionProps } from '../../lib/account-section';
import { callApi } from '../../lib/api';
import { area } from '../../i18n';
import { taiKhoan } from '../../i18n/areas/tai-khoan';
import { accessToken, currentHost } from '../../lib/auth';
import { OfflinePanel } from './offline-panel';
import './doc-offline.css';

export const order = 700;

/**
 * Thiết bị đọc offline và dung lượng đã lưu (docs/dac-ta/doc-offline.md). Trường chưa bật cờ `offline_reading` thì ẩn hẳn.
 * Phần còn lại chạy ở trình duyệt vì khoá của máy và đệm nằm ở đó.
 */
export default async function OfflineReading({ lang }: AccountSectionProps) {
  const t = area(lang, taiKhoan);
  const token = await accessToken();
  if (!token) return null;
  try {
    const view = await callApi<{ enabled?: boolean }>(await currentHost(), '/v1/devices', { token });
    if (!view.enabled) return null;
  } catch {
    return null; // API chưa có đường này hoặc đang lỗi: không hiện, các phần khác của trang vẫn dùng được
  }
  return (
    <section id="doc-offline" aria-labelledby="doc-offline-ten">
      <h2 id="doc-offline-ten">{t.offlineTitle}</h2>
      <p className="muted">{t.offlineBody}</p>
      <OfflinePanel />
    </section>
  );
}
