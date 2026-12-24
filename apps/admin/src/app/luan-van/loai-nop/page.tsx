import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { SubmissionTargetsEditor, type TargetsView } from '../../../components/submission-targets';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Loại nhận nộp' };

export default async function Targets() {
  const { user, token } = await requireRole('repository_manager', '/luan-van/loai-nop');
  const view = await callApi<TargetsView>(await currentHost(), '/v1/repository/submission-targets', { token });
  return (
    <Shell user={user} at="/luan-van/loai-nop">
      <div className="head"><h1>Loại nhận nộp</h1></div>
      <p className="muted lead">Sinh viên chọn một loại khi nộp. Bản được công bố sẽ vào bộ sưu tập của loại đó. Loại không nhận nữa thì đóng, không xoá.</p>
      <SubmissionTargetsEditor initial={view} />
    </Shell>
  );
}
