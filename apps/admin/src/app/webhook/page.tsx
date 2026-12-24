import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { type WebhooksView, WEBHOOK_ADMIN } from '../../features/webhook/types';
import { Webhooks } from '../../features/webhook/webhooks';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Webhook' };

export default async function WebhooksPage() {
  const { user, token } = await requireRole(WEBHOOK_ADMIN, '/webhook');
  const view = await callApi<WebhooksView>(await currentHost(), '/v1/webhooks', { token });
  return (
    <Shell user={user} at="/webhook">
      <div className="head"><h1>Webhook</h1></div>
      <p className="muted lead">
        Báo cho hệ thống khác của trường (LMS, Quản lý đào tạo, tài chính) khi thư viện có việc mới. Nơi nhận sẽ biết mã người mượn,
        nên chỉ khai hệ thống được phép dùng dữ liệu này. Không gửi nhan đề sách.
      </p>
      <Webhooks view={view} />
    </Shell>
  );
}
