import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { type UnitReviewerList, UnitReviewersEditor } from '../../../components/unit-reviewers';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Người duyệt theo khoa' };

export default async function UnitReviewers() {
  const { user, token } = await requireRole('repository_manager', '/luan-van/nguoi-duyet-khoa');
  const view = await callApi<UnitReviewerList>(await currentHost(), '/v1/repository/unit-reviewers', { token });
  return (
    <Shell user={user} at="/luan-van/nguoi-duyet-khoa">
      <div className="head"><h1>Người duyệt theo khoa</h1></div>
      <p className="muted lead">
        {view.required ? 'Có loại tài liệu nộp đang phải qua khoa. Khoa chưa có người duyệt thì học viên của khoa chưa nộp được.'
          : 'Hiện chưa loại tài liệu nộp nào phải qua khoa. Bật ở mục “Loại nhận nộp” sau khi đã khai người duyệt.'}
        {' '}Người duyệt đăng nhập ứng dụng này bằng tài khoản của trường, có bước xác thực thứ hai.
      </p>
      <UnitReviewersEditor initial={view} />
    </Shell>
  );
}
