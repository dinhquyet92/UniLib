import '../quay.css';
import type { Metadata } from 'next';
import { type Override, Overrides } from '../../../components/desk/overrides';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost } from '../../../lib/auth';
import { requireDesk } from '../../../lib/desk';

export const metadata: Metadata = { title: 'Duyệt ghi đè' };

export default async function Approvals() {
  const { user, token, manager } = await requireDesk('/quay/duyet');
  const rows = await callApi<Override[]>(await currentHost(), '/v1/circulation/overrides', { token });
  return (
    <Shell user={user} at="/quay/duyet">
      <div className="head"><h1>Duyệt ghi đè</h1></div>
      <Overrides rows={rows} manager={manager} />
    </Shell>
  );
}
