import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Shell } from '../../../../components/shell';
import { UnitReview } from '../../../../components/unit-review';
import { ApiError, callApi } from '../../../../lib/api';
import { currentHost, requireRole } from '../../../../lib/auth';
import type { SubmissionView } from '../../../../lib/submissions';

export const metadata: Metadata = { title: 'Khoa duyệt luận văn' };

export default async function Review({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { user, token } = await requireRole(['unit_reviewer', 'repository_restricted'], `/luan-van/duyet-khoa/${id}`);
  let view: SubmissionView | null = null;
  try {
    view = await callApi<SubmissionView>(await currentHost(), `/v1/unit-reviews/${id}`, { token });
  } catch (error) {
    if (error instanceof ApiError && [400, 404].includes(error.status)) notFound();
    if (!(error instanceof ApiError) || error.status !== 403) throw error;
  }
  return (
    <Shell user={user} at="">
      <p className="back"><a href="/luan-van/duyet-khoa">Duyệt theo khoa</a></p>
      {view ? <UnitReview initial={view} /> : (
        <>
          <div className="head"><h1>Đề tài hạn chế</h1></div>
          <p className="muted lead">Chỉ người có vai trò “Tài liệu hạn chế” xem được bản nộp này, và họ sẽ duyệt thay khoa.</p>
        </>
      )}
    </Shell>
  );
}
