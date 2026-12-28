import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { Decide, Revoke } from '../../features/yeu-cau-ban-sao/decide';
import { type CopyRequest, type Inbox, type Tab, TABS } from '../../features/yeu-cau-ban-sao/types';
import styles from '../../features/yeu-cau-ban-sao/yeu-cau-ban-sao.module.css';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';
import { when } from '../../lib/cataloging';

export const metadata: Metadata = { title: 'Yêu cầu bản sao' };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PATH = '/yeu-cau-ban-sao';
const dmy = (day: string) => day.slice(0, 10).split('-').reverse().join('/');
const link = (tab: Tab, after?: string) => {
  const query = new URLSearchParams({ ...(tab !== 'pending' && { state: tab }), ...(after && { after }) }).toString();
  return query ? `${PATH}?${query}` : PATH;
};

export default async function CopyRequestInbox({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const tab: Tab = typeof raw.state === 'string' && Object.hasOwn(TABS, raw.state) ? (raw.state as Tab) : 'pending';
  const after = typeof raw.after === 'string' && UUID.test(raw.after) ? raw.after : undefined;
  const { user, token } = await requireRole('repository_manager', link(tab, after));
  const inbox = await callApi<Inbox>(await currentHost(), `/v1/admin/copy-requests?state=${tab}${after ? `&after=${after}` : ''}`, { token });
  return (
    <Shell user={user} at={PATH}>
      <div className="head"><h1>Yêu cầu bản sao</h1></div>
      {!inbox.enabled && (
        <p className="notice">Trường chưa bật tính năng này nên bạn đọc không gửi hay tải bản sao được. Quản trị trường bật ở mục Tính năng.</p>
      )}
      <ul className="filters" aria-label="Lọc theo trạng thái">
        {(Object.keys(TABS) as Tab[]).map((value) => (
          <li key={value}><a href={link(value)} aria-current={value === tab ? 'true' : undefined}>{TABS[value][0]} ({inbox.counts[value]})</a></li>
        ))}
      </ul>
      {inbox.requests.length === 0 ? <p className="empty">{after ? 'Không còn yêu cầu nào ở trang này.' : TABS[tab][1]}</p> : (
        <ul className="records">
          {inbox.requests.map((request) => (
            <li key={request.id}>
              <div>
                <h2>{request.title}</h2>
                <p>{request.label}</p>
                <p>Người xin: {request.person.name}{request.person.code && ` (${request.person.code})`}</p>
                <p className={styles.reason}>Lý do: {request.reason ?? 'đã xoá theo hạn lưu'}</p>
                {request.declineReason && <p className={styles.reason}>Trả lời: {request.declineReason}</p>}
              </div>
              <Side request={request} />
              {request.state === 'pending' && <Decide request={request} defaults={inbox.defaults} />}
              {request.state === 'approved' && <Revoke id={request.id} name={request.person.name} />}
            </li>
          ))}
        </ul>
      )}
      {(after || inbox.next) && (
        <nav className="row-buttons" aria-label="Phân trang">
          {after && <a className="button" href={link(tab)}>Về trang đầu</a>}
          {inbox.next && <a className="button" href={link(tab, inbox.next)}>Trang sau</a>}
        </nav>
      )}
    </Shell>
  );
}

function Side({ request: { state, createdAt, embargoUntil, decidedAt, decidedBy, validUntil, downloadsLeft } }: { request: CopyRequest }) {
  return (
    <div className="record-side">
      {state === 'revoked' && <span className="tag">Đã thu hồi</span>}
      <small>Gửi lúc {when(createdAt)}</small>
      {embargoUntil && <small>Tài liệu mở từ {dmy(embargoUntil)}</small>}
      {decidedAt && <small>{decidedBy ?? 'Thủ thư'} trả lời lúc {when(decidedAt)}</small>}
      {validUntil && <small>Hạn tải {when(validUntil)}, còn {downloadsLeft ?? 0} lần</small>}
    </div>
  );
}
