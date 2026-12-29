import { encode } from 'uqr';
import type { AccountSectionProps } from '../../lib/account-section';
import { area, locale } from '../../i18n';
import { muonTra } from '../../i18n/areas/muon-tra';
import { thanhToan } from '../../i18n/areas/thanh-toan';
import { myPayment } from './payment';
import './thanh-toan.css';

export const order = 310; // ngay sau phần mượn trả, nơi có số nợ

/** Mã VietQR để nộp phí đang nợ (docs/dac-ta/payment.md). Dựng mã ngay trên máy chủ, không gọi dịch vụ ngoài. */
export default async function Payment({ lang }: AccountSectionProps) {
  const t = area(lang, thanhToan);
  const mine = await myPayment();
  if (!mine?.qr) return null;
  const { account, balance, reference, qr } = mine;
  return (
    <section id="nop-phi" aria-labelledby="nop-phi-ten">
      <h2 id="nop-phi-ten">{t.title}</h2>
      <p className="muted">{t.help}</p>
      <div className="pay">
        <QrCode value={qr} label={t.qrLabel} />
        <dl>
          <dt>{t.bank}</dt><dd>{account.bankName}</dd>
          <dt>{t.number}</dt><dd>{account.accountNumber}</dd>
          <dt>{t.holder}</dt><dd>{account.accountName}</dd>
          <dt>{t.amount}</dt><dd>{area(lang, muonTra).money(new Intl.NumberFormat(locale(lang)).format(balance))}</dd>
          <dt>{t.content}</dt><dd>{reference}</dd>
        </dl>
      </div>
    </section>
  );
}

function QrCode({ value, label }: { value: string; label: string }) {
  const { size, data } = encode(value, { ecc: 'M', border: 4 });
  const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
