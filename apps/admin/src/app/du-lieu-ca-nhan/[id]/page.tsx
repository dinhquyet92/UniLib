import { DescriptionList, DetailPage, EmptyState, Notice, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { Actions } from '../../../features/du-lieu-ca-nhan/actions';
import styles from '../../../features/du-lieu-ca-nhan/du-lieu-ca-nhan.module.css';
import { ErasePreview } from '../../../features/du-lieu-ca-nhan/erase-preview';
import { type Detail, dmy, dueOf, EVENT, KIND, PERSON_STATUS, ROLE, STATE } from '../../../features/du-lieu-ca-nhan/types';
import { ApiError, callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';
import { when } from '../../../lib/cataloging';

export const metadata: Metadata = { title: 'Yêu cầu dữ liệu cá nhân' };

export default async function PrivacyRequest({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, token } = await requireRole(ROLE, `/du-lieu-ca-nhan/${id}`);
  const crumbs = [{ label: 'Quản trị' }, { label: 'Yêu cầu dữ liệu cá nhân', href: '/du-lieu-ca-nhan' }, { label: 'Chi tiết' }];
  let detail: Detail | null = null;
  if (/^[0-9a-f-]{36}$/i.test(id)) {
    try {
      detail = await callApi<Detail>(await currentHost(), `/v1/privacy/requests/${id}`, { token });
    } catch (error) {
      if (!(error instanceof ApiError && [400, 404].includes(error.status))) throw error;
    }
  }
  if (!detail) {
    return (
      <Shell user={user} at="/du-lieu-ca-nhan">
        <DetailPage title="Yêu cầu dữ liệu cá nhân" crumbs={crumbs}>
          <EmptyState title="Không tìm thấy yêu cầu" action={<a className="button" href="/du-lieu-ca-nhan">Về hàng chờ</a>}>
            Yêu cầu không còn, hoặc tính năng chưa bật cho trường này.
          </EmptyState>
        </DetailPage>
      </Shell>
    );
  }
  const { request, person, events, holds } = detail;
  const due = dueOf(request);
  const isErase = request.kind === 'erase';
  const waiting = isErase && request.eraseRequestedBy && !request.eraseApprovedBy && !request.closedAt;
  const name = person?.name ?? 'Người không rõ';
  return (
    <Shell user={user} at="/du-lieu-ca-nhan">
      <DetailPage
        title={`${KIND[request.kind] ?? request.kind}: ${name}`}
        crumbs={crumbs}
        status={(
          <>
            <Tag tone={request.closedAt ? 'neutral' : 'info'}>{STATE[request.state] ?? request.state}</Tag>{' '}
            <Tag tone={due.tone}>{due.text}</Tag>
            {waiting && <> <Tag tone="warn">Chờ người thứ hai duyệt xoá</Tag></>}
          </>
        )}
        aside={(
          <>
            <h2>Người gửi</h2>
            <DescriptionList items={[
              ['Họ tên', name],
              ['Mã', person?.code ?? 'Không có'],
              ['Thư điện tử', person?.email ?? 'Không có'],
              ['Hồ sơ', person ? (PERSON_STATUS[person.status] ?? person.status) : 'Không rõ'],
            ]}
            />
          </>
        )}
      >
        <section aria-labelledby="thong-tin">
          <h2 id="thong-tin">Thông tin yêu cầu</h2>
          <DescriptionList items={[
            ['Loại', KIND[request.kind] ?? request.kind],
            ['Nhận lúc', when(request.receivedAt)],
            ['Phải phản hồi trước', `${dmy(request.ackDueAt)}${request.respondedAt ? ` (đã phản hồi ${dmy(request.respondedAt)})` : ''}`],
            ['Hạn thực hiện', `${dmy(request.dueAt)}${request.extendedUntil ? `, gia hạn đến ${dmy(request.extendedUntil)}` : ''}`],
            ['Người nhận việc', request.assigneeId ? 'Đã có người nhận' : 'Chưa có người nhận'],
            ...(request.outcome ? [['Kết quả', <span key="kq" className={styles.wrap}>{request.outcome}</span>] as const] : []),
          ]}
          />
          {request.detail && (
            <>
              <h3>Người gửi nêu</h3>
              <p className={styles.wrap}>{request.detail}</p>
            </>
          )}
        </section>
        {isErase && !request.closedAt && (
          <section className={styles.panel} aria-labelledby="xem-truoc">
            <h2 id="xem-truoc">Xem trước việc xoá</h2>
            <ErasePreview detail={detail} />
          </section>
        )}
        {isErase && request.closedAt && request.eraseSummary && (
          <section aria-labelledby="ket-qua-xoa">
            <h2 id="ket-qua-xoa">Đã xoá</h2>
            <ul className={styles.holds}>
              {Object.entries(request.eraseSummary).map(([source, { deleted = 0, anonymised = 0, kept = 0 }]) => (
                <li key={source}>{source}: xoá {deleted}, bỏ liên kết {anonymised}, giữ lại {kept}</li>
              ))}
            </ul>
          </section>
        )}
        {holds.length > 0 && (
          <section aria-labelledby="nghia-vu">
            <h2 id="nghia-vu">Nghĩa vụ còn lại</h2>
            <Notice tone="warn">Những việc dưới đây chặn việc xoá toàn bộ.</Notice>
            <ul className={styles.holds}>
              {holds.map((hold) => <li key={`${hold.source}-${hold.code}`}>{hold.message.vi}</li>)}
            </ul>
          </section>
        )}
        <Actions detail={detail} />
        <section aria-labelledby="lich-su">
          <h2 id="lich-su">Dòng thời gian</h2>
          {events.length === 0 ? <p className={styles.sub}>Chưa có sự kiện nào.</p> : (
            <ol className={styles.timeline}>
              {events.map((event, index) => (
                <li key={`${event.at}-${index}`}>
                  <strong>{EVENT[event.event] ?? event.event}</strong>
                  <small>{when(event.at)}{event.actorName && ` · ${event.actorName}`}</small>
                </li>
              ))}
            </ol>
          )}
        </section>
      </DetailPage>
    </Shell>
  );
}
