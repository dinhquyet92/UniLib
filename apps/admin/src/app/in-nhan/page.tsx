import { ListPage } from '@unilib/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Shell } from '../../components/shell';
import { PrintScreen, type Option } from '../../features/in-nhan/print-screen';
import { callApi } from '../../lib/api';
import { accessToken, currentHost, me } from '../../lib/auth';
import { brand } from '../../lib/brand';
import { holds } from '../../lib/feature';

export const metadata: Metadata = { title: 'In nhãn và thẻ' };

const ITEM_ROLES = ['cataloger', 'circulation_desk', 'circulation_manager'];
const CARD_ROLES = ['circulation_desk', 'circulation_manager'];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type Query = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? '';

export default async function PrintLabels({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams;
  const [user, token] = await Promise.all([me(), accessToken()]);
  if (!user || !token) redirect('/api/auth/login?ve=%2Fin-nhan');
  const canItem = holds(user, ITEM_ROLES);
  const canCard = holds(user, CARD_ROLES);
  if (!canItem && !canCard) redirect('/');
  const host = await currentHost();
  const ids = one(query.ids).split(',').filter((id) => UUID.test(id)).slice(0, 500);
  const sessionId = UUID.test(one(query.dot)) ? one(query.dot) : null;
  const kind = (canCard && (one(query.loai) === 'the' || !canItem)) ? 'card' : 'item';

  const libraries = canItem
    ? (await callApi<{ id: string; code: string; name: Record<string, string> }[]>(host, '/v1/labels/libraries', { token })).map<Option>(({ id, code, name }) => ({ id, label: name.vi ?? code }))
    : [];
  // Đợt kiểm kê chỉ người có vai trò kiểm kê xem được; người khác vẫn vào được bằng đường dẫn có ?dot= từ màn hình kiểm kê.
  const sessions = holds(user, ['inventory_clerk'])
    ? (await callApi<{ sessions: { id: string; name: string; library: Record<string, string> }[] }>(host, '/v1/inventory/sessions', { token })).sessions.map<Option>(({ id, name, library }) => ({ id, label: `${name} (${library.vi ?? ''})` }))
    : [];
  const { libraryName } = await brand();

  return (
    <Shell user={user} at="/in-nhan">
      <ListPage
        title="In nhãn và thẻ"
        crumbs={[{ label: 'Kho tài liệu' }, { label: 'In nhãn và thẻ' }]}
        lead="Chọn bản in hoặc bạn đọc, chọn mẫu giấy rồi in từ trình duyệt. Mỗi lần lấy danh sách được ghi vào nhật ký (số lượng, không ghi danh sách)."
      >
        <PrintScreen kind={kind} canItem={canItem} canCard={canCard} libraries={libraries} sessions={sessions} school={libraryName.vi ?? ''} ids={ids} sessionId={sessionId} />
      </ListPage>
    </Shell>
  );
}
