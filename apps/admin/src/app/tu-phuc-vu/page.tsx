import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { StationList } from '../../features/tu-phuc-vu/stations';
import { CIRCULATION_MANAGER, type Stations } from '../../features/tu-phuc-vu/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Trạm tự mượn' };

export default async function StationsPage() {
  const { user, token } = await requireRole(CIRCULATION_MANAGER, '/tu-phuc-vu');
  const { enabled, stations, libraries, commands } = await callApi<Stations>(await currentHost(), '/v1/self-service/stations', { token });
  return (
    <Shell user={user} at="/tu-phuc-vu">
      <div className="head"><h1>Trạm tự mượn</h1></div>
      <p className="muted lead">Trạm tự mượn và tủ trả sách nối vào qua cầu nối SIP2 đặt trong mạng của trường. Bạn đọc quét thẻ rồi quét sách, không có mã PIN.</p>
      {!enabled && <p className="notice">Tính năng “Tự phục vụ (SIP2)” đang tắt, trạm chưa dùng được. Quản trị trường bật ở mục Tính năng.</p>}
      <StationList stations={stations} libraries={libraries} commands={commands} />
    </Shell>
  );
}
