import { DescriptionList, DetailPage, Notice, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Shell } from '../../../components/shell';
import { Actions, Fee, Letter, PrintSlip } from '../../../features/lien-thu-vien/actions';
import '../../../features/lien-thu-vien/lien-thu-vien.css';
import {
  dayOf, type Detail, dmy, ILL_LIBRARIAN, KINDS, nameOf, type Partner, PATH, ROLES, type Slip, STATES,
} from '../../../features/lien-thu-vien/types';
import { ApiError, callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';
import { when } from '../../../lib/cataloging';

export const metadata: Metadata = { title: 'Yêu cầu liên thư viện' };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default async function IllRequest({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { user, token } = await requireRole(ILL_LIBRARIAN, `${PATH}/${id}`);
  const host = await currentHost();
  const found = await Promise.all([
    callApi<Detail>(host, `/v1/ill/requests/${id}`, { token }), callApi<Slip>(host, `/v1/ill/requests/${id}/slip`, { token }),
    callApi<{ partners: Partner[] }>(host, '/v1/ill/partners', { token }),
  ]).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  });
  if (!found) notFound();
  const [request, slip, { partners }] = found;
  const [label, tone] = STATES[request.state];
  const about: [string, string | null][] = [
    ['Tác giả', request.author], ['ISBN', request.isbn], ['ISSN', request.issn], ['Nguồn trích', request.citation], ['Trang', request.pages],
    ['Cần trước ngày', request.neededBy && dmy(request.neededBy)], ['Mã vạch', request.barcode], ['Số gọi', request.callNumber],
  ];
  const shown = about.flatMap(([term, value]) => (value ? [[term, value] as const] : []));
  return (
    <Shell user={user} at={PATH}>
      <DetailPage
        title={request.title}
        crumbs={[{ label: 'Bổ sung và tài nguyên' }, { label: 'Liên thư viện', href: `${PATH}?role=${request.role}` }, { label: `Mã ${slip.code}` }]}
        status={<><Tag tone={tone}>{label}</Tag> {request.overdue && <Tag tone="bad">Quá hạn</Tag>} {ROLES[request.role]} · {KINDS[request.kind]}</>}
        actions={request.state !== 'cancelled' && <PrintSlip />}
        aside={(
          <>
            <DescriptionList
              items={[
                ...(request.role === 'borrower' ? [['Bạn đọc', request.anonymized ? 'Đã gỡ tên theo hạn lưu' : `${request.personName ?? ''}${request.personCode ? ` (${request.personCode})` : ''}`] as const] : []),
                ['Đối tác', request.partner ?? 'Chưa chọn'],
                ['Cơ sở', nameOf(request.library) || 'Chưa cơ sở nào nhận'],
                ...(request.kind === 'loan' ? [['Hạn trả', request.dueAt ? dayOf(request.dueAt) : 'Chưa ghi'] as const] : []),
              ]}
            />
            {!request.anonymized && <Fee request={request} />}
          </>
        )}
      >
        {request.reason && <Notice tone="info"><span className="ill-text">Lý do huỷ: {request.reason}</span></Notice>}
        <Actions key={request.state} request={request} partners={partners} />
        {shown.length > 0 && <DescriptionList items={shown} />}
        {request.note && <p className="ill-text">Ghi chú: {request.note}</p>}
        {request.partnerId && request.state !== 'cancelled' && <Letter letter={slip.letter} />}
        <section aria-labelledby="ill-dong-thoi-gian">
          <h2 id="ill-dong-thoi-gian">Diễn biến</h2>
          <ol className="history">
            {request.events.map((event) => (
              <li key={event.state}>
                <p><strong>{event.state === 'requested' ? 'Tạo yêu cầu' : STATES[event.state][0]}</strong></p>
                <p className="muted">{when(event.at)}, {event.actorKind === 'reader' ? 'bạn đọc' : event.by ?? 'thủ thư'}</p>
              </li>
            ))}
          </ol>
        </section>
      </DetailPage>
      <article className="ill-slip" aria-hidden="true">
        <h1>Phiếu liên thư viện {slip.code}</h1>
        <DescriptionList
          items={[
            [request.role === 'lender' ? 'Bên cho mượn' : 'Bên mượn', `${slip.library}, ${slip.school}`],
            [request.role === 'lender' ? 'Bên mượn' : 'Bên cho mượn', slip.partner ? [slip.partner.name, slip.partner.address, slip.partner.email].filter(Boolean).join(', ') : ''],
            ['Loại', KINDS[request.kind]], ['Nhan đề', request.title], ...shown,
            ...(slip.dueOn ? [['Hạn trả', dmy(slip.dueOn)] as const] : []),
          ]}
        />
      </article>
    </Shell>
  );
}
