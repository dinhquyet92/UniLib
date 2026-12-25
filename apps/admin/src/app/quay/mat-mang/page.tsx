import '../quay.css';
import type { Metadata } from 'next';
import { OfflineDesk } from '../../../lib/offline/offline-desk';

export const metadata: Metadata = { title: 'Quầy khi mất mạng' };

/**
 * Service worker giữ sẵn trang này trong máy quầy (public/sw.js), nên nó không đòi đăng nhập và không được chứa dữ liệu nào:
 * không gọi API, không đọc phiên.
 */
export default function OfflinePage() {
  return (
    <main className="offline">
      <div className="head"><h1>Quầy khi mất mạng</h1></div>
      <OfflineDesk />
    </main>
  );
}
