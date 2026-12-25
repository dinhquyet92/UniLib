import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Shell } from '../../../components/shell';
import { Suggest } from '../../../features/tro-ly-bien-muc/suggest';
import { ApiError, callApi } from '../../../lib/api';
import { currentHost, requireCataloger } from '../../../lib/auth';
import type { CatalogRecord } from '../../../lib/cataloging';

export const metadata: Metadata = { title: 'Gợi ý bằng AI' };

export default async function SuggestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { user, token } = await requireCataloger(`/tro-ly-bien-muc/${id}`);
  let record: CatalogRecord;
  try {
    record = await callApi<CatalogRecord>(await currentHost(), `/v1/cataloging/records/${id}`, { token });
  } catch (error) {
    if (error instanceof ApiError && [400, 404].includes(error.status)) notFound();
    throw error;
  }
  return (
    <Shell user={user} at="/tro-ly-bien-muc">
      <p className="back"><a href="/tro-ly-bien-muc">Chọn biểu ghi khác</a></p>
      <div className="head">
        <h1>{record.form.title}</h1>
        <a className="button" href={`/bien-muc/${id}`}>Mở biểu ghi</a>
      </div>
      <p className="muted lead">
        Trợ lý gợi ý đề mục, từ khoá và tóm tắt. Bạn chọn rồi mới ghi.
        {record.visibility === 'public' && ' Biểu ghi đang công bố nên bạn đọc thấy thay đổi ngay.'}
      </p>
      <Suggest record={record} />
    </Shell>
  );
}
