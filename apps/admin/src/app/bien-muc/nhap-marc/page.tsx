import type { Metadata } from 'next';
import { type ImportBatch, MarcImport } from '../../../components/marc-import';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost, requireCataloger } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Nhập tệp MARC' };

export default async function Import() {
  const { user, token } = await requireCataloger('/bien-muc/nhap-marc');
  const recent = await callApi<ImportBatch[]>(await currentHost(), '/v1/cataloging/imports', { token });
  return (
    <Shell user={user} at="/bien-muc/nhap-marc">
      <div className="head"><h1>Nhập tệp MARC</h1></div>
      <MarcImport recent={recent} />
    </Shell>
  );
}
