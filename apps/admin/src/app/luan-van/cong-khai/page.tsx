import type { Metadata } from 'next';
import { PublicationRulesEditor } from '../../../components/publication-rules';
import { Shell } from '../../../components/shell';
import { ApiError, callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';
import type { RuleList } from '../../../lib/restrictions';

export const metadata: Metadata = { title: 'Công khai toàn văn' };

export default async function PublicationRules() {
  const { user, token } = await requireRole('repository_manager', '/luan-van/cong-khai');
  const view = await callApi<RuleList>(await currentHost(), '/v1/repository/publication-rules', { token }).catch((error) => {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  });
  return (
    <Shell user={user} at="/luan-van/cong-khai">
      <div className="head"><h1>Công khai toàn văn</h1></div>
      <p className="muted lead">
        Luận án phải công khai toàn văn liên tục bao lâu, theo bậc và ngày thông báo tuyển sinh của khoá. Chỉ tính khi khách không
        đăng nhập đọc được trọn toàn văn; mở cho riêng thành viên trường không đủ.
      </p>
      {view ? <PublicationRulesEditor initial={view} />
        : <p className="empty">Trường chưa bật tính năng tuân thủ luận văn. Quản trị trường bật ở mục Tính năng.</p>}
    </Shell>
  );
}
