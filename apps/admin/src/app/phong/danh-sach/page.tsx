import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { RoomForm } from '../../../features/phong/room-form';
import { type Day, nameOf, SPACE_MANAGER } from '../../../features/phong/types';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Khai phòng' };

export default async function RoomListPage() {
  const { user, token } = await requireRole(SPACE_MANAGER, '/phong/danh-sach');
  const { libraries, rooms } = await callApi<Day>(await currentHost(), '/v1/rooms/manage', { token });
  const library = new Map(libraries.map((l) => [l.id, nameOf(l.name)]));
  return (
    <Shell user={user} at="/phong/danh-sach">
      <div className="head"><h1>Khai phòng</h1></div>
      <p className="muted lead">Phòng học nhóm và chỗ ngồi bạn đọc đặt được. Bật phần đặt phòng cho bạn đọc ở mục Tính năng.</p>
      {rooms.length === 0 && <p className="muted">Chưa có phòng nào.</p>}
      {rooms.map((room) => (
        <details key={room.id} className="panel">
          <summary>{room.name}, {library.get(room.libraryId)}{!room.active && ' (ngừng cho đặt)'}</summary>
          <RoomForm room={room} libraries={libraries} />
        </details>
      ))}
      <section className="panel" aria-labelledby="them">
        <h2 id="them">Thêm phòng</h2>
        <RoomForm room={null} libraries={libraries} />
      </section>
    </Shell>
  );
}
