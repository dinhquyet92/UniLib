import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Shell } from '../../../components/shell';
import { SubmissionReview } from '../../../components/submission-review';
import { ApiError, callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';
import type { SubmissionView } from '../../../lib/submissions';

export const metadata: Metadata = { title: 'Duyệt luận văn' };

export default async function Review({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { user, token } = await requireRole('repository_manager', `/luan-van/${id}`);
  let view: SubmissionView | null = null;
  try {
    view = await callApi<SubmissionView>(await currentHost(), `/v1/repository/submissions/${id}`, { token });
  } catch (error) {
    if (error instanceof ApiError && [400, 404].includes(error.status)) notFound();
    // Đề tài hạn chế: người không có vai trò tài liệu hạn chế không thấy gì ngoài câu này.
    if (!(error instanceof ApiError) || error.status !== 403) throw error;
  }
  return (
    <Shell user={user} at="">
      <p className="back"><a href="/luan-van">Hàng chờ luận văn</a></p>
      {view ? <SubmissionReview initial={view} /> : (
        <>
          <div className="head"><h1>Đề tài hạn chế</h1></div>
          <p className="muted lead">Chỉ người có vai trò “Tài liệu hạn chế” xem và xử lý được bản nộp này.</p>
        </>
      )}
    </Shell>
  );
}
