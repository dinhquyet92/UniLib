import '../../components/circulation.css';
import type { AccountSectionProps } from '../../lib/account-section';
import { day, myCirculation, OUTCOMES, vnd } from '../../lib/circulation';
import { myPayment } from '../thanh-toan/payment';

export const order = 300;
const LEDGER: Record<string, string> = { fine: 'Phạt quá hạn', lost_fee: 'Phí mất sách', payment: 'Đã nộp', waiver: 'Miễn giảm' };
const nameOf = (name: Record<string, string>) => name.vi ?? Object.values(name)[0] ?? '';

/** Sách đang mượn, đặt trước và phí của bạn đọc (docs/14-muon-tra.md). */
export default async function MyCirculation({ query }: AccountSectionProps) {
  const mine = await myCirculation();
  const code = query['ket-qua'];
  const outcome = typeof code === 'string' ? OUTCOMES[code] : undefined;
  const good = ['renewed', 'held', 'cancelled', 'history_on', 'history_off'].includes(String(code));
  // Trường bật nộp phí bằng chuyển khoản thì mục Phí dẫn tới mã QR (phần thanh toán, ngay bên dưới).
  const online = !!mine && mine.balance > 0 && !!(await myPayment())?.qr;
  return (
    <>
      {outcome && <p className={good ? 'notice good-notice' : 'notice'} role="status">{outcome}</p>}
      {mine && (
        <>
          <section aria-labelledby="dang-muon" id="muon-tra">
            <h2 id="dang-muon">Sách đang mượn{mine.loans.length > 0 && ` (${mine.loans.length})`}</h2>
            {mine.loans.length === 0 ? <p className="muted">Bạn không mượn cuốn nào.</p> : (
              <ul className="my-list">
                {mine.loans.map((loan) => (
                  <li key={loan.id} className={loan.overdue ? 'late' : undefined}>
                    <div>
                      <a href={`/vi/tai-lieu/${loan.instanceId}`}><strong>{loan.title}</strong></a>
                      <span className={loan.overdue ? 'bad' : 'muted'}>
                        {loan.overdue ? `Quá hạn từ ${day(loan.dueAt)}. Hãy trả sớm, phạt tính theo ngày.` : `Hạn trả ${day(loan.dueAt)}`}
                        {` · đã gia hạn ${loan.renewals}/${loan.maxRenewals} lần · mã ${loan.barcode}`}
                      </span>
                      {!loan.renewable && loan.whyNotRenew && !loan.overdue && <span className="muted">{loan.whyNotRenew}</span>}
                    </div>
                    {loan.renewable && (
                      <form action="/api/muon/gia-han" method="post">
                        <input type="hidden" name="id" value={loan.id} />
                        <input type="hidden" name="ve" value="/tai-khoan" />
                        <button type="submit" className="button" aria-label={`Gia hạn ${loan.title}`}>Gia hạn</button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="dat-truoc">
            <h2 id="dat-truoc">Đặt trước</h2>
            {mine.holds.length === 0 ? <p className="muted">Bạn chưa đặt trước tài liệu nào. Khi mọi bản in đều có người mượn, trang tài liệu có nút “Đặt trước”.</p> : (
              <ul className="my-list">
                {mine.holds.map((hold) => (
                  <li key={hold.id} className={hold.state === 'ready' ? 'ready' : undefined}>
                    <div>
                      <a href={`/vi/tai-lieu/${hold.instanceId}`}><strong>{hold.title}</strong></a>
                      <span className={hold.state === 'ready' ? 'good' : 'muted'}>
                        {hold.state === 'ready'
                          ? `Sách đã về. Mời bạn đến lấy tại ${nameOf(hold.library)} trước hết ngày ${day(hold.pickupUntil)}.`
                          : hold.inTransit
                            ? `Đã dành sách cho bạn, đang chuyển từ cơ sở khác tới ${nameOf(hold.library)}. Chờ thư viện báo rồi hãy đến lấy.`
                            : `Đang chờ, bạn đứng thứ ${hold.position} trong hàng. Nhận tại ${nameOf(hold.library)}.`}
                      </span>
                    </div>
                    <form action="/api/muon/huy" method="post">
                      <input type="hidden" name="id" value={hold.id} />
                      <input type="hidden" name="ve" value="/tai-khoan" />
                      <button type="submit" className="button" aria-label={`Huỷ đặt trước ${hold.title}`}>Huỷ</button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="lich-su">
            <h2 id="lich-su">Lịch sử mượn</h2>
            <p className="muted">
              {mine.keepHistory
                ? 'Thư viện đang giữ lịch sử mượn của bạn. Chỉ bạn xem được.'
                : 'Sau 90 ngày kể từ khi trả (và đã hết nợ), lượt mượn không còn gắn với bạn. Muốn xem lại về sau thì chọn giữ lịch sử.'}
            </p>
            <form action="/api/muon/lich-su" method="post">
              <input type="hidden" name="giu" value={mine.keepHistory ? '0' : '1'} />
              <input type="hidden" name="ve" value="/tai-khoan" />
              <button type="submit" className="button">{mine.keepHistory ? 'Ngừng giữ lịch sử' : 'Giữ lịch sử mượn của tôi'}</button>
            </form>
            {mine.history.length > 0 && (
              <ul className="my-list">
                {mine.history.map((loan) => (
                  <li key={loan.id}>
                    <div>
                      <a href={`/vi/tai-lieu/${loan.instanceId}`}><strong>{loan.title}</strong></a>
                      <span className="muted">Mượn {day(loan.checkedOutAt)}, {loan.outcome === 'lost' ? 'báo mất' : 'trả'} {day(loan.returnedAt)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="phi">
            <h2 id="phi">Phí</h2>
            {mine.balance > 0 ? (
              <p>
                <strong className="bad">Bạn đang nợ {vnd(mine.balance)}.</strong>{' '}
                {online ? <><a href="#nop-phi">Nộp bằng chuyển khoản</a>, hoặc nộp tại quầy thư viện và giữ biên lai.</> : 'Hãy nộp tại quầy thư viện và giữ biên lai.'}
                {' '}Còn nợ thì chưa mượn thêm hay gia hạn được.
              </p>
            ) : <p className="muted">Bạn không nợ thư viện khoản nào.</p>}
            {mine.ledger.length > 0 && (
              <div className="scroll" tabIndex={0} role="region" aria-label="Các khoản phí">
                <table>
                  <thead><tr><th scope="col">Ngày</th><th scope="col">Khoản</th><th scope="col">Số tiền</th><th scope="col">Ghi chú</th></tr></thead>
                  <tbody>
                    {mine.ledger.map((row) => (
                      <tr key={row.id}>
                        <td>{day(row.createdAt)}</td>
                        <td>{LEDGER[row.kind] ?? row.kind}</td>
                        <td>{vnd(row.amount)}</td>
                        <td>{[row.title, row.receipt && `Biên lai ${row.receipt}`].filter(Boolean).join(' · ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
