import '../../components/circulation.css';
import type { AccountSectionProps } from '../../lib/account-section';
import { area, locale } from '../../i18n';
import { muonTra } from '../../i18n/areas/muon-tra';
import { myCirculation } from '../../lib/circulation';
import { myPayment } from '../thanh-toan/payment';

export const order = 300;
const nameOf = (name: Record<string, string>, lang: string) => name[lang] ?? name.vi ?? Object.values(name)[0] ?? '';

/** Sách đang mượn, đặt trước và phí của bạn đọc (docs/14-muon-tra.md). */
export default async function MyCirculation({ query, lang }: AccountSectionProps) {
  const t = area(lang, muonTra);
  const vnd = (amount: number) => t.money(new Intl.NumberFormat(locale(lang)).format(amount));
  const day = (at: string | null) =>
    at ? new Intl.DateTimeFormat(locale(lang), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(at)) : '';
  const mine = await myCirculation();
  const code = query['ket-qua'];
  const outcome = typeof code === 'string' && Object.hasOwn(t.outcomes, code) ? t.outcomes[code] : undefined;
  const good = ['renewed', 'held', 'cancelled', 'history_on', 'history_off'].includes(String(code));
  // Trường bật nộp phí bằng chuyển khoản thì mục Phí dẫn tới mã QR (phần thanh toán, ngay bên dưới).
  const online = !!mine && mine.balance > 0 && !!(await myPayment())?.qr;
  return (
    <>
      {outcome && <p className={good ? 'notice good-notice' : 'notice'} role="status">{outcome}</p>}
      {mine && (
        <>
          <section aria-labelledby="dang-muon" id="muon-tra">
            <h2 id="dang-muon">{t.loansTitle}{mine.loans.length > 0 && t.count(mine.loans.length)}</h2>
            {mine.loans.length === 0 ? <p className="muted">{t.noLoans}</p> : (
              <ul className="my-list">
                {mine.loans.map((loan) => (
                  <li key={loan.id} className={loan.overdue ? 'late' : undefined}>
                    <div>
                      <a href={`/${lang}/tai-lieu/${loan.instanceId}`}><strong>{loan.title}</strong></a>
                      <span className={loan.overdue ? 'bad' : 'muted'}>
                        {loan.overdue ? t.overdueSince(day(loan.dueAt)) : t.dueOn(day(loan.dueAt))}
                        {t.renewedInfo(loan.renewals, loan.maxRenewals, loan.barcode)}
                      </span>
                      {!loan.renewable && loan.whyNotRenew && !loan.overdue && <span className="muted">{loan.whyNotRenew}</span>}
                    </div>
                    {loan.renewable && (
                      <form action="/api/muon/gia-han" method="post">
                        <input type="hidden" name="id" value={loan.id} />
                        <input type="hidden" name="ve" value="/tai-khoan" />
                        <button type="submit" className="button" aria-label={t.renewLabel(loan.title)}>{t.renew}</button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="dat-truoc">
            <h2 id="dat-truoc">{t.holdsTitle}</h2>
            {mine.holds.length === 0 ? <p className="muted">{t.noHolds}</p> : (
              <ul className="my-list">
                {mine.holds.map((hold) => (
                  <li key={hold.id} className={hold.state === 'ready' ? 'ready' : undefined}>
                    <div>
                      <a href={`/${lang}/tai-lieu/${hold.instanceId}`}><strong>{hold.title}</strong></a>
                      <span className={hold.state === 'ready' ? 'good' : 'muted'}>
                        {hold.state === 'ready'
                          ? t.holdReady(nameOf(hold.library, lang), day(hold.pickupUntil))
                          : hold.inTransit
                            ? t.holdTransit(nameOf(hold.library, lang))
                            : t.holdWaiting(hold.position, nameOf(hold.library, lang))}
                      </span>
                    </div>
                    <form action="/api/muon/huy" method="post">
                      <input type="hidden" name="id" value={hold.id} />
                      <input type="hidden" name="ve" value="/tai-khoan" />
                      <button type="submit" className="button" aria-label={t.cancelLabel(hold.title)}>{t.cancel}</button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="lich-su">
            <h2 id="lich-su">{t.historyTitle}</h2>
            <p className="muted">
              {mine.keepHistory ? t.historyOn : t.historyOff}
            </p>
            <form action="/api/muon/lich-su" method="post">
              <input type="hidden" name="giu" value={mine.keepHistory ? '0' : '1'} />
              <input type="hidden" name="ve" value="/tai-khoan" />
              <button type="submit" className="button">{mine.keepHistory ? t.stopHistory : t.keepHistory}</button>
            </form>
            {mine.history.length > 0 && (
              <ul className="my-list">
                {mine.history.map((loan) => (
                  <li key={loan.id}>
                    <div>
                      <a href={`/${lang}/tai-lieu/${loan.instanceId}`}><strong>{loan.title}</strong></a>
                      <span className="muted">{t.pastLoan(day(loan.checkedOutAt), loan.outcome === 'lost', day(loan.returnedAt))}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="phi">
            <h2 id="phi">{t.feesTitle}</h2>
            {mine.balance > 0 ? (
              <p>
                <strong className="bad">{t.owing(vnd(mine.balance))}</strong>{' '}
                {online ? <><a href="#nop-phi">{t.payOnline}</a>{t.payOnlineAfter}</> : t.payAtDesk}
                {' '}{t.owingBlock}
              </p>
            ) : <p className="muted">{t.noDebt}</p>}
            {mine.ledger.length > 0 && (
              <div className="scroll" tabIndex={0} role="region" aria-label={t.feesRegion}>
                <table>
                  <thead><tr><th scope="col">{t.thDate}</th><th scope="col">{t.thItem}</th><th scope="col">{t.thAmount}</th><th scope="col">{t.thNote}</th></tr></thead>
                  <tbody>
                    {mine.ledger.map((row) => (
                      <tr key={row.id}>
                        <td>{day(row.createdAt)}</td>
                        <td>{t.ledger[row.kind] ?? row.kind}</td>
                        <td>{vnd(row.amount)}</td>
                        <td>{[row.title, row.receipt && t.receipt(row.receipt)].filter(Boolean).join(' · ')}</td>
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
