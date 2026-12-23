import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { History } from '../../../components/history';
import { ItemList } from '../../../components/item-list';
import { OnlineDocuments } from '../../../components/online-documents';
import { RecordEditor } from '../../../components/record-editor';
import { Shell } from '../../../components/shell';
import { ApiError, callApi } from '../../../lib/api';
import { currentHost, requireCataloger } from '../../../lib/auth';
import type { CatalogRecord, HistoryEntry, Library } from '../../../lib/cataloging';
import type { OnlineSection } from '../../../lib/online';

export const metadata: Metadata = { title: 'Sửa biểu ghi' };

export default async function Edit({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { user, token } = await requireCataloger(`/bien-muc/${id}`);
  const host = await currentHost();
  const get = <T,>(path: string) => callApi<T>(host, `/v1/cataloging/${path}`, { token });
  let loaded: [CatalogRecord, Library[], HistoryEntry[], OnlineSection];
  try {
    loaded = await Promise.all([
      get<CatalogRecord>(`records/${id}`), get<Library[]>('libraries'), get<HistoryEntry[]>(`records/${id}/history`), get<OnlineSection>(`records/${id}/online`),
    ]);
  } catch (error) {
    if (error instanceof ApiError && [400, 404].includes(error.status)) notFound();
    throw error;
  }
  const [record, libraries, history, online] = loaded;
  return (
    <Shell user={user} at="">
      <p className="back"><a href="/bien-muc">Tất cả biểu ghi</a></p>
      <RecordEditor record={record} />
      <ItemList recordId={id} items={record.items} libraries={libraries} />
      <OnlineDocuments recordId={id} published={record.visibility === 'public'} section={online} />
      <section className="panel">
        <h2>MARC 21</h2>
        <p className="muted">
          {record.hasMarc ? 'Biểu ghi này có bản MARC gốc. Các trường không có trên biểu mẫu vẫn được giữ và có trong tệp xuất ra.' : 'Bản MARC được tạo từ biểu mẫu ở trên.'}
        </p>
        <p className="links">
          <a href={`/bien-muc/${id}/marc`}>Xem và sửa MARC (nâng cao)</a>
          <a href={`/api/bien-muc/records/${id}/export?format=iso2709`} download>Tải MARC (.mrc)</a>
          <a href={`/api/bien-muc/records/${id}/export?format=marcxml`} download>Tải MARCXML</a>
        </p>
      </section>
      <History entries={history} />
    </Shell>
  );
}
