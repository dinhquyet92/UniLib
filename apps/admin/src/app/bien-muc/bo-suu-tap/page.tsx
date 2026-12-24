import type { Metadata } from 'next';
import { CollectionsEditor } from '../../../components/collections';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost, requireCataloger, wholeSchool } from '../../../lib/auth';
import type { Collection } from '../../../lib/cataloging';

export const metadata: Metadata = { title: 'Bộ sưu tập' };

export default async function Collections() {
  const { user, token } = await requireCataloger('/bien-muc/bo-suu-tap');
  const collections = await callApi<Collection[]>(await currentHost(), '/v1/cataloging/collections', { token });
  return (
    <Shell user={user} at="/bien-muc/bo-suu-tap">
      <div className="head"><h1>Bộ sưu tập</h1></div>
      <p className="muted lead">Nhóm tài liệu theo chủ đề hay đơn vị. LMS và các nơi thu thập qua OAI-PMH lọc được theo bộ sưu tập. Xếp tài liệu vào bộ ở trang sửa biểu ghi hoặc bằng cột bo_suu_tap khi nhập bảng tính.</p>
      <CollectionsEditor initial={collections} editable={wholeSchool(user)} />
    </Shell>
  );
}
