import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { Clients } from '../../../features/sis/clients';
import { type Client, SIS_ADMIN } from '../../../features/sis/types';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Hỏi không nợ' };

export default async function ClientsPage() {
  const { user, token } = await requireRole(SIS_ADMIN, '/dao-tao/ket-noi');
  const { clients } = await callApi<{ clients: Client[] }>(await currentHost(), '/v1/sis/clients', { token });
  return (
    <Shell user={user} at="/dao-tao/ket-noi">
      <div className="head"><h1>Hỏi không nợ</h1></div>
      <p className="muted lead">
        Hệ thống khai ở đây hỏi được một sinh viên, cán bộ còn nợ thư viện không, còn mấy cuốn và bao nhiêu tiền. Không hỏi được tên sách
        hay lịch sử mượn.
      </p>
      <Clients clients={clients} />
    </Shell>
  );
}
