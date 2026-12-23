import type { Metadata } from 'next';
import { NewRecord } from '../../../components/new-record';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost, requireCataloger } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Thêm biểu ghi' };

export default async function New() {
  const { user, token } = await requireCataloger('/bien-muc/moi');
  const sources = await callApi<string[]>(await currentHost(), '/v1/cataloging/sources', { token });
  return (
    <Shell user={user} at="/bien-muc/moi">
      <div className="head"><h1>Thêm biểu ghi</h1></div>
      <NewRecord sources={sources} />
    </Shell>
  );
}
