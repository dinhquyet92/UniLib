import { randomUUID } from 'node:crypto';
import '../../components/circulation.css';
import type { AccountSectionProps } from '../../lib/account-section';
import { day } from '../../lib/circulation';
import { type MyIllRequest, myIll, outcomeOf } from './data';
import './lien-thu-vien.css';

export const order = 420;

const KINDS = { loan: 'Mượn sách', copy: 'Xin bản sao' };
function stateOf({ kind, state, dueAt, overdue }: MyIllRequest): string {
  switch (state) {
    case 'requested': return 'Đang chờ thư viện xem';
    case 'approved': return 'Thư viện đã hỏi mượn ở nơi khác';
    case 'shipped': return 'Đang trên đường tới thư viện';
    case 'received':
      if (kind === 'copy') return 'Bản sao đã tới, mời bạn nhận tại quầy';
      if (overdue) return `Quá hạn trả từ ngày ${day(dueAt)}, hãy mang trả tại quầy`;
      return `Đã tới quầy, mời bạn nhận${dueAt ? `. Hạn trả: ${day(dueAt)}` : ''}`;
    case 'returned': return 'Đã trả';
    case 'cancelled': return 'Đã huỷ';
  }
}

/** Liên thư viện của tôi: gửi và theo dõi yêu cầu, không cần JavaScript. Trường chưa bật thì ẩn. */
export default async function MyInterlibrary({ query }: AccountSectionProps) {
  const mine = await myIll();
  if (!mine) return null;
  const outcome = outcomeOf(query.ill);
  const full = mine.requests.filter(({ closed }) => !closed).length >= mine.limit;
  return (
    <section id="lien-thu-vien" aria-labelledby="lien-thu-vien-ten">
      <h2 id="lien-thu-vien-ten">Liên thư viện của tôi</h2>
      {outcome && <p className={outcome.good ? 'notice good-notice' : 'notice'} role="status">{outcome.text}</p>}
      <p className="muted">Thư viện không có tài liệu bạn cần? Hãy nhờ thư viện mượn hoặc xin bản sao ở nơi khác. Một số nơi có thu phí.</p>
      {mine.requests.length > 0 && (
        <ul className="my-list">
          {mine.requests.map((request) => (
            <li key={request.id} className={request.overdue ? 'late' : request.state === 'received' && !request.closed ? 'ready' : undefined}>
              <div>
                <strong>{request.title}</strong>
                <span className="muted">{[request.author, KINDS[request.kind], `gửi ngày ${day(request.createdAt)}`].filter(Boolean).join(' · ')}</span>
                <span>{stateOf(request)}</span>
                {request.reason && <span className="ill-note">Lý do: {request.reason}</span>}
              </div>
              {request.cancellable && (
                <form action="/api/lien-thu-vien" method="post">
                  <input type="hidden" name="viec" value="huy" />
                  <input type="hidden" name="id" value={request.id} />
                  <button type="submit" className="button" aria-label={`Huỷ yêu cầu: ${request.title}`}>Huỷ</button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      {full ? <p>Bạn đã có {mine.limit} yêu cầu đang mở. Gửi thêm được khi có yêu cầu xong hoặc được huỷ.</p> : (
        <details className="ill-new">
          <summary className="button">Gửi yêu cầu mới</summary>
          <form action="/api/lien-thu-vien" method="post" className="ill-form" aria-label="Yêu cầu liên thư viện">
            <input type="hidden" name="viec" value="gui" />
            {/* Bấm hai lần thì API nhận ra cùng một yêu cầu. */}
            <input type="hidden" name="khoa" value={randomUUID()} />
            <label htmlFor="ill-loai">Bạn cần gì?</label>
            <select id="ill-loai" name="loai" defaultValue="loan">
              <option value="loan">Mượn cả cuốn</option>
              <option value="copy">Bản sao một phần (bài báo, chương sách)</option>
            </select>
            <label htmlFor="ill-nhan-de">Nhan đề</label>
            <input id="ill-nhan-de" name="nhan-de" required maxLength={500} autoComplete="off" />
            <label htmlFor="ill-tac-gia">Tác giả</label>
            <input id="ill-tac-gia" name="tac-gia" maxLength={300} autoComplete="off" />
            <label htmlFor="ill-ghi-chu">Ghi chú</label>
            <textarea id="ill-ghi-chu" name="ghi-chu" rows={3} maxLength={1000} aria-describedby="ill-ghi-chu-y" />
            <span className="muted" id="ill-ghi-chu-y">Ví dụ: năm xuất bản, chương hay trang cần, cần trước ngày nào.</span>
            <button type="submit" className="button">Gửi yêu cầu</button>
          </form>
        </details>
      )}
    </section>
  );
}
