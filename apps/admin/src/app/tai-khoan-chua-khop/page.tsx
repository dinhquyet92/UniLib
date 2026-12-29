import { ListPage, Tabs } from '@unilib/ui';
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
      <ListPage
        title="Tài khoản chưa khớp"
        crumbs={[{ label: 'Quản trị' }, { label: 'Tài khoản chưa khớp' }]}
        lead="Người đăng nhập bằng tài khoản của trường nhưng chưa nối được với hồ sơ nào, nên chỉ vào được với quyền khách. Hãy đối chiếu thẻ sinh viên hoặc giấy tờ trước khi nối."
        tabs={(
          <Tabs
            label="Xem"
            items={TABS.map(([value, label]) => ({
              label,
              href: `/tai-khoan-chua-khop${value ? `?xem=${value}` : ''}`,
              current: (value === 'da-xu-ly') === resolved,
              count: !resolved && !value ? issues.length : undefined,
            }))}
          />
        )}
      >
        <AccountIssues issues={issues} resolved={resolved} />
      </ListPage>
    </Shell>
  );
}
