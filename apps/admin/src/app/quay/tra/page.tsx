import '../quay.css';
import type { Metadata } from 'next';
import { Checkin } from '../../../components/desk/checkin';
import { Shell } from '../../../components/shell';
import { deskMode, requireDesk } from '../../../lib/desk';

export const metadata: Metadata = { title: 'Trả sách' };

export default async function GiveBack() {
  const { user, token } = await requireDesk('/quay/tra');
  return (
    <Shell user={user} at="/quay/tra">
      <div className="head"><h1>Trả sách</h1></div>
      <p className="muted">Nhận trả mọi cuốn của trường, ở bất kỳ cơ sở nào. Quá hạn thì phạt tự ghi vào sổ phí; có người đặt trước thì máy báo giữ cho ai.</p>
      <Checkin mode={await deskMode(user, token)} />
    </Shell>
  );
}
