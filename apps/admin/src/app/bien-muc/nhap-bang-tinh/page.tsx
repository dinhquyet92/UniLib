import type { Metadata } from 'next';
import type { ImportBatch } from '../../../components/marc-import';
import { SheetImport } from '../../../components/sheet-import';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost, requireCataloger, wholeSchool } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Nhập bảng tính' };

export default async function SheetImportPage() {
  const { user, token } = await requireCataloger('/bien-muc/nhap-bang-tinh');
  const recent = await callApi<ImportBatch[]>(await currentHost(), '/v1/cataloging/imports', { token });
  return (
    <Shell user={user} at="/bien-muc/nhap-bang-tinh">
      <div className="head"><h1>Nhập bảng tính</h1></div>
      <p className="muted lead">Mỗi tài liệu một dòng trong Excel hoặc CSV, kèm một tệp ZIP chứa các PDF nếu có. Xem trước để thấy lỗi từng dòng; chưa ghi gì cho tới khi bấm Nhập. Tài liệu vào ở dạng nháp, tệp PDF vào ở chế độ chưa cho ai đọc.</p>
      {wholeSchool(user)
        ? <SheetImport recent={recent.filter((batch) => batch.format === 'sheet')} />
        : <p className="alert">Nhập hàng loạt tạo tài liệu số dùng chung cả trường, nên chỉ người phụ trách biên mục toàn trường làm được.</p>}
    </Shell>
  );
}
