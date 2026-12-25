import './quay.css';
import type { Metadata } from 'next';
import { Checkout, type Library } from '../../components/desk/checkout';
import { Shell } from '../../components/shell';
import { callApi } from '../../lib/api';
import { currentHost } from '../../lib/auth';
import { deskMode, requireDesk } from '../../lib/desk';

export const metadata: Metadata = { title: 'Mượn sách' };

export default async function Lend() {
  const { user, token, manager } = await requireDesk('/quay');
  const [libraries, mode] = await Promise.all([
    callApi<Library[]>(await currentHost(), '/v1/circulation/libraries', { token }),
    deskMode(user, token),
  ]);
  return (
    <Shell user={user} at="/quay">
      <div className="head"><h1>Mượn sách</h1></div>
      <Checkout libraries={libraries} manager={manager} mode={mode} />
    </Shell>
  );
}
