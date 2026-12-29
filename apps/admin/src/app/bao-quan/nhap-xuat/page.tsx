import { ListPage, Notice, Tabs } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { ExportPanel } from '../../../features/nhap-xuat/export-panel';
import { ImportPanel } from '../../../features/nhap-xuat/import-panel';
import type { CollectionOption, Job, Status } from '../../../features/nhap-xuat/types';
import { callApi } from '../../../lib/api';
import { currentHost, requireCataloger, wholeSchool } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Nhập/xuất hàng loạt' };

/** Nhập/xuất hàng loạt kiểu UniLib SAF (docs/dac-ta/bao-quan-thong-ke.md, mục 4). */
export default async function BulkTransferPage({ searchParams }: { searchParams: Promise<{ xem?: string }> }) {
  const importing = (await searchParams).xem === 'nhap';
  const { user, token } = await requireCataloger(`/bao-quan/nhap-xuat${importing ? '?xem=nhap' : ''}`);
  const host = await currentHost();
  const allowed = wholeSchool(user);
  let data: { status: Status; exports: Job[]; imports: Job[]; collections: CollectionOption[] } | null = null;
  if (allowed) {
    try {
      const [status, exports, imports, collections] = await Promise.all([
        callApi<Status>(host, '/v1/bulk-transfer/status', { token }),
        callApi<Job[]>(host, '/v1/bulk-transfer/exports', { token }),
        callApi<Job[]>(host, '/v1/bulk-transfer/imports', { token }),
        callApi<CollectionOption[]>(host, '/v1/cataloging/collections', { token }),
      ]);
      data = { status, exports, imports, collections };
    } catch {
      data = null;
    }
  }
  return (
    <Shell user={user} at="/bao-quan/nhap-xuat">
      <ListPage
        title="Nhập/xuất hàng loạt"
        crumbs={[{ label: 'Kho tài liệu' }, { label: 'Nhập/xuất hàng loạt' }]}
        lead="Xuất một bộ sưu tập thành gói UniLib SAF (bọc BagIt, có SHA-256 từng tệp) hoặc chỉ metadata; nhập gói về dạng bản nháp. Định dạng dựa trên Simple Archive Format của DSpace nhưng chưa thử nhập vào DSpace thật."
        tabs={(
          <Tabs label="Xuất hay nhập" items={[
            { label: 'Xuất', href: '/bao-quan/nhap-xuat', current: !importing },
            { label: 'Nhập', href: '/bao-quan/nhap-xuat?xem=nhap', current: importing },
          ]} />
        )}
      >
        {!allowed && <Notice tone="warn">Nhập/xuất hàng loạt chạm cả trường, nên chỉ người phụ trách biên mục toàn trường làm được. Hãy nhờ người giữ vai trò đó.</Notice>}
        {allowed && !data && (
          <Notice tone="bad">Chưa tải được dữ liệu từ máy chủ. <a href={`/bao-quan/nhap-xuat${importing ? '?xem=nhap' : ''}`}>Thử lại</a></Notice>
        )}
        {allowed && data && (importing
          ? <ImportPanel status={data.status} recent={data.imports} />
          : <ExportPanel status={data.status} jobs={data.exports} collections={data.collections} />)}
      </ListPage>
    </Shell>
  );
}
