import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { AuditLog } from '../../features/nhat-ky/audit-log';
import { AUDITOR, type Page } from '../../features/nhat-ky/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Nhật ký thao tác' };

const DAYS = 7;

export default async function AuditPage() {
  const { user, token } = await requireRole(AUDITOR, '/nhat-ky');
  // Mặc định 7 ngày gần nhất: khoảng hẹp nên mở trang không tự ghi một dòng "xem khoảng rộng" vào nhật ký.
  const from = new Date(Date.now() - DAYS * 86_400_000).toISOString();
  const first = await callApi<Page>(await currentHost(), `/v1/audit?from=${encodeURIComponent(from)}&limit=50`, { token });
  return (
    <Shell user={user} at="/nhat-ky">
      <div className="head"><h1>Nhật ký thao tác</h1></div>
      <p className="muted lead">
        Ai đã làm gì, lúc nào, từ địa chỉ nào. Xem khoảng thời gian rộng và xuất CSV cũng được ghi lại. Quyền này không kèm quyền quản trị.
      </p>
      <AuditLog first={first} defaultFrom={from.slice(0, 10)} />
    </Shell>
  );
}
