import '../../components/circulation.css';
import type { AccountSectionProps } from '../../lib/account-section';
import { day } from '../../lib/circulation';
import { documentPath } from '../../lib/labels';
import { type MyRequest, myRequests } from './data';
import { DownloadCopy } from './download';
import './copy-request.css';

export const order = 450;

const STATES: Record<MyRequest['state'], string> = {
  pending: 'Đang chờ thư viện trả lời', approved: 'Đã duyệt', declined: 'Thư viện từ chối', revoked: 'Thư viện đã thu hồi', expired: 'Đã hết hạn hoặc hết lượt tải',
};

/** Yêu cầu bản sao của tôi. Trường chưa bật, hoặc bạn đọc chưa từng xin: ẩn. */
export default async function MyCopyRequests(_: AccountSectionProps) {
  const mine = await myRequests();
  if (!mine?.enabled || mine.requests.length === 0) return null;
  return (
    <section id="yeu-cau-ban-sao" aria-labelledby="yeu-cau-ban-sao-ten">
      <h2 id="yeu-cau-ban-sao-ten">Yêu cầu bản sao của tôi</h2>
      <ul className="my-list">
        {mine.requests.map((request) => (
          <li key={request.id}>
            <div>
              {request.title
                ? <a href={documentPath(request.instanceId, request.title)}>{request.title}</a>
                : <strong>Tài liệu không còn công khai</strong>}
              <span className="muted">{request.label}, gửi ngày {day(request.createdAt)}</span>
              <span>
                {STATES[request.state]}
                {request.state === 'approved' && `, tải được đến hết ngày ${day(request.validUntil)}, còn ${request.downloadsLeft} lần`}
              </span>
              {request.state === 'declined' && request.declineReason && <span className="copy-reason">Lý do: {request.declineReason}</span>}
            </div>
            {request.state === 'approved' && mine.mediaUrl && <DownloadCopy id={request.id} mediaUrl={mine.mediaUrl} label={request.title ?? request.label} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
