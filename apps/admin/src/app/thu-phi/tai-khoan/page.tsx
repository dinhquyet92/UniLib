import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { AccountForm } from '../../../features/thu-phi/account-form';
import type { Settings } from '../../../features/thu-phi/types';
import { callApi } from '../../../lib/api';
import { currentHost, requireTenantAdmin } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Tài khoản nhận tiền' };

export default async function ReceivingAccountPage() {
  const { user, token } = await requireTenantAdmin('/thu-phi/tai-khoan');
  const { account } = await callApi<Settings>(await currentHost(), '/v1/payments/account', { token });
  return (
    <Shell user={user} at="/thu-phi/tai-khoan">
      <div className="head"><h1>Tài khoản nhận tiền</h1></div>
      <p className="muted lead">
        Mã VietQR của bạn đọc chuyển tiền vào tài khoản này. Người đối soát sao kê là vai trò “Thu ngân đối soát”.
        Bật phần nộp phí cho bạn đọc ở mục Tính năng.
      </p>
      <AccountForm account={account} />
    </Shell>
  );
}
