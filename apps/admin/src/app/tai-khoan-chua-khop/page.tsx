import type { Metadata } from 'next';
import { AccountIssues } from '../../components/account-issues';
import { Shell } from '../../components/shell';
import { type Issue, ROLE } from '../../lib/account-issues';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Tài khoản chưa khớp' };

const TABS: [string, string][] = [['', 'Đang chờ'], ['da-xu-ly', 'Đã xử lý']];

export default async function Mismatches({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const resolved = (await searchParams).xem === 'da-xu-ly';
  const at = `/tai-khoan-chua-khop${resolved ? '?xem=da-xu-ly' : ''}`;
  const { user, token } = await requireRole(ROLE, at);
  const { issues } = await callApi<{ issues: Issue[] }>(await currentHost(), `/v1/account-issues?state=${resolved ? 'resolved' : 'open'}`, { token });
  return (
    <Shell user={user} at="/tai-khoan-chua-khop">
      <div className="head"><h1>Tài khoản chưa khớp</h1></div>
      <p className="muted">
        Người đăng nhập bằng tài khoản của trường nhưng chưa nối được với hồ sơ nào, nên chỉ vào được với quyền khách.
        Hãy đối chiếu thẻ sinh viên hoặc giấy tờ trước khi nối.
      </p>
      <ul className="filters" aria-label="Xem">
        {TABS.map(([value, label]) => (
          <li key={value}>
            <a href={`/tai-khoan-chua-khop${value ? `?xem=${value}` : ''}`} aria-current={(value === 'da-xu-ly') === resolved ? 'true' : undefined}>
              {label}{!resolved && !value && issues.length > 0 && ` (${issues.length})`}
            </a>
          </li>
        ))}
      </ul>
      <AccountIssues issues={issues} resolved={resolved} />
    </Shell>
  );
}
