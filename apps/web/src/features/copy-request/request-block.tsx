import '../../components/circulation.css';
import { day } from '../../lib/circulation';
import { copyOptions, type CopyOption, myRequests, outcomeOf } from './data';
import { DownloadCopy } from './download';
import './copy-request.css';

const ENDED = { expired: 'Bản sao đã duyệt trước đây đã hết hạn hoặc hết lượt tải.', revoked: 'Thư viện đã thu hồi bản sao đã duyệt trước đây.' };

/** "Yêu cầu bản sao" ở trang tài liệu. Tệp nào xin được là do API quyết; không có tệp nào thì không hiện gì. */
export async function CopyRequestBlock({ instanceId, back, outcome: code }: { instanceId: string; back: string; outcome?: string }) {
  const files = await copyOptions(instanceId);
  const outcome = outcomeOf(code);
  if (files.length === 0 && !outcome) return null;
  const mediaUrl = files.some(({ latest }) => latest?.state === 'approved') ? ((await myRequests())?.mediaUrl ?? null) : null;
  return (
    <section id="yeu-cau-ban-sao" aria-labelledby="yeu-cau-ban-sao-ten">
      <h2 id="yeu-cau-ban-sao-ten">Yêu cầu bản sao</h2>
      {outcome && <p className={outcome.good ? 'notice good-notice' : 'notice'} role="status">{outcome.text}</p>}
      {files.length > 0 && <p className="muted">Tài liệu chưa mở cho bạn, nhưng bạn có thể xin thư viện một bản để dùng riêng.</p>}
      {files.map((file) => <File key={file.objectId} file={file} back={back} mediaUrl={mediaUrl} />)}
    </section>
  );
}

function File({ file: { objectId, label, ask, latest }, back, mediaUrl }: { file: CopyOption; back: string; mediaUrl: string | null }) {
  const live = latest?.state === 'approved';
  return (
    <div className="way copy-file">
      <div>
        <strong>{label}</strong>
        {latest?.state === 'pending' && <span className="muted">Đã gửi ngày {day(latest.createdAt)}, đang chờ thư viện trả lời.</span>}
        {live && <span className="muted">Đã duyệt. Tải được đến hết ngày {day(latest.validUntil)}, còn {latest.downloadsLeft} lần.</span>}
        {latest?.state === 'declined' && <span className="copy-reason">Thư viện đã từ chối yêu cầu trước: {latest.declineReason ?? 'lý do không còn được lưu.'}</span>}
        {(latest?.state === 'expired' || latest?.state === 'revoked') && <span className="muted">{ENDED[latest.state]}</span>}
      </div>
      {latest?.state === 'pending' && <span className="tag shelf">Đang chờ</span>}
      {live && (mediaUrl ? <DownloadCopy id={latest.id} mediaUrl={mediaUrl} label={label} /> : <span className="muted">Hiện chưa tải được, hãy thử lại sau.</span>)}
      {!live && ask === 'sign_in' && (
        <a className="button" href={`/api/auth/login?ve=${encodeURIComponent(back)}`} aria-label={`Đăng nhập để yêu cầu: ${label}`}>Đăng nhập để yêu cầu</a>
      )}
      {!live && ask === 'request' && (
        <details>
          <summary className="button" aria-label={`Yêu cầu bản sao: ${label}`}>{latest ? 'Gửi yêu cầu mới' : 'Yêu cầu bản sao'}</summary>
          <form action="/api/yeu-cau-ban-sao" method="post" className="copy-form">
            <input type="hidden" name="id" value={objectId} />
            <input type="hidden" name="ve" value={back} />
            <label htmlFor={`ly-do-${objectId}`}>Bạn cần bản sao để làm gì?</label>
            <textarea id={`ly-do-${objectId}`} name="ly-do" rows={4} required maxLength={1000} aria-describedby={`ly-do-y-${objectId}`} />
            <p className="muted" id={`ly-do-y-${objectId}`}>Tối đa 1.000 ký tự. Chỉ thủ thư duyệt yêu cầu đọc được, và lý do được xoá 12 tháng sau khi có trả lời.</p>
            <button type="submit" className="button primary">Gửi yêu cầu</button>
          </form>
        </details>
      )}
    </div>
  );
}
