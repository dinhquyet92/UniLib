import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { Reconcile } from '../../features/thu-phi/reconcile';
import { CASHIER, type Settings, type Transfers, vnd } from '../../features/thu-phi/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Đối soát phí' };

export default async function PaymentsPage() {
  const { user, token } = await requireRole(CASHIER, '/thu-phi');
  const host = await currentHost();
  const [{ account, format }, transfers] = await Promise.all([
    callApi<Settings>(host, '/v1/payments/account', { token }),
    callApi<Transfers>(host, '/v1/payments/transactions', { token }),
  ]);
  const waiting = transfers.pending.reduce((sum, t) => sum + t.amount, 0);
  return (
    <Shell user={user} at="/thu-phi">
      <div className="head"><h1>Đối soát phí</h1></div>
      {account ? (
        <>
          <p className="muted lead">
            Tài khoản nhận: {account.bankName}, {account.accountNumber}, {account.accountName}.
            {waiting > 0 && ` Đang chờ xử lý ${vnd(waiting)}.`}
          </p>
          <Reconcile format={format} transfers={transfers} />
        </>
      ) : <p className="notice">Trường chưa khai tài khoản nhận tiền. Hãy nhờ quản trị trường khai ở mục “Tài khoản nhận tiền”.</p>}
    </Shell>
  );
}
