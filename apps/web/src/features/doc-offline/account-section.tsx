import type { AccountSectionProps } from '../../lib/account-section';
import { callApi } from '../../lib/api';
import { accessToken, currentHost } from '../../lib/auth';
import { OfflinePanel } from './offline-panel';
import './doc-offline.css';

export const order = 700;

/**
 * Thiết bị đọc offline và dung lượng đã lưu (docs/dac-ta/doc-offline.md). Trường chưa bật cờ `offline_reading` thì ẩn hẳn.
 * Phần còn lại chạy ở trình duyệt vì khoá của máy và đệm nằm ở đó.
 */
export default async function OfflineReading(_: AccountSectionProps) {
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
      <h2 id="doc-offline-ten">Đọc offline</h2>
      <p className="muted">
        Máy bạn đăng ký sẽ lưu lại, ở dạng mã hoá, những trang đã đọc để lần sau không phải tải lại. Mỗi lần mở trình đọc vẫn cần mạng:
        thư viện kiểm tra quyền đọc rồi mới cho giải mã. Hết quyền đọc thì phần đã lưu không còn đọc được và tự bị xoá.
      </p>
      <OfflinePanel />
    </section>
  );
}
