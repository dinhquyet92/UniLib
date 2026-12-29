import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { SuggestionQueue } from '../../features/de-nghi-mua/queue';
import { ACQUISITIONS, type Queue } from '../../features/de-nghi-mua/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Đề nghị mua của bạn đọc' };

/** Hàng chờ đề nghị mua của bạn đọc và giảng viên (docs/dac-ta/serials-bo-sung.md, mục 4.4). */
export default async function SuggestionQueuePage() {
  const { user, token } = await requireRole(ACQUISITIONS, '/de-nghi-mua');
  const data = await callApi<Queue>(await currentHost(), '/v1/suggestion-queue', { token });
  return (
    <Shell user={user} at="/de-nghi-mua">
      <div className="head"><h1>Đề nghị mua của bạn đọc</h1></div>
      {!data.enabled && <p className="notice">Đang tắt nên chưa xử lý được. Quản trị trường bật mục Mua bổ sung ở mục Tính năng.</p>}
      <p className="hint">Đề nghị chờ trả lời, cũ trước. Chấp nhận thì đề nghị mua được tạo ở mục Bổ sung, nơi duyệt theo ngân sách khoa.</p>
      <SuggestionQueue data={data} />
    </Shell>
  );
}
