import '../../components/circulation.css';
import { redirect } from 'next/navigation';
import { me } from '../../lib/auth';
import { day, myCirculation, OUTCOMES, vnd } from '../../lib/circulation';

const LEDGER: Record<string, string> = { fine: 'Phạt quá hạn', lost_fee: 'Phí mất sách', payment: 'Đã nộp', waiver: 'Miễn giảm' };
const nameOf = (name: Record<string, string>) => name.vi ?? Object.values(name)[0] ?? '';

export default async function Account({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/tai-khoan');
  if (user.kind !== 'member') {
    return (
      <main className="wide">
        <h1>Bạn đang dùng với tư cách khách</h1>
        <p>
          Tài khoản này chưa khớp với hồ sơ sinh viên hay cán bộ nào của trường, nên chưa mượn và đọc tài liệu giới hạn
          được. Hãy mang thẻ tới quầy thư viện để được nối tài khoản.
        </p>
      </main>
    );
  }
  const [mine, raw] = await Promise.all([myCirculation(), searchParams]);
  const outcome = typeof raw['ket-qua'] === 'string' ? OUTCOMES[raw['ket-qua']] : undefined;
  const good = ['renewed', 'held', 'cancelled'].includes(String(raw['ket-qua']));
  return (
    <main className="wide account">
      <h1>Tài khoản của bạn</h1>
      <p>{user.name}</p>
      <p><a href="/hoc-lieu">Học liệu của tôi</a>: tài liệu của các lớp bạn đang học, xếp theo tuần.</p>
      <p><a href="/tai-khoan/luan-van">Luận văn: nộp luận văn của tôi, hoặc duyệt luận văn tôi hướng dẫn</a></p>
      {outcome && <p className={good ? 'notice good-notice' : 'notice'} role="status">{outcome}</p>}
      {mine && (
        <>
          <section aria-labelledby="muon-tra" id="muon-tra">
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
          <section aria-labelledby="phi">
            <h2 id="phi">Phí</h2>
            {mine.balance > 0 ? (
              <p><strong className="bad">Bạn đang nợ {vnd(mine.balance)}.</strong> Hãy nộp tại quầy thư viện và giữ biên lai. Còn nợ thì chưa mượn thêm hay gia hạn được.</p>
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
    </main>
  );
}
