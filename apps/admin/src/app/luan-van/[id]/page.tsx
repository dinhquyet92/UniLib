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
  let view: SubmissionView;
  try {
    view = await callApi<SubmissionView>(await currentHost(), `/v1/repository/submissions/${id}`, { token });
  } catch (error) {
    if (error instanceof ApiError && [400, 404].includes(error.status)) notFound();
    throw error;
  }
  return (
    <Shell user={user} at="">
      <p className="back"><a href="/luan-van">Hàng chờ luận văn</a></p>
      <SubmissionReview initial={view} />
    </Shell>
  );
}
