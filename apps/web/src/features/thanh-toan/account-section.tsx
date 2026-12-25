import { encode } from 'uqr';
import type { AccountSectionProps } from '../../lib/account-section';
import { vnd } from '../../lib/circulation';
import { myPayment } from './payment';
import './thanh-toan.css';

export const order = 310; // ngay sau phần mượn trả, nơi có số nợ

/** Mã VietQR để nộp phí đang nợ (docs/dac-ta/payment.md). Dựng mã ngay trên máy chủ, không gọi dịch vụ ngoài. */
export default async function Payment(_: AccountSectionProps) {
  const mine = await myPayment();
  if (!mine?.qr) return null;
  const { account, balance, reference, qr } = mine;
  return (
    <section id="nop-phi" aria-labelledby="nop-phi-ten">
      <h2 id="nop-phi-ten">Nộp phí bằng chuyển khoản</h2>
      <p className="muted">
        Quét mã bằng ứng dụng ngân hàng. Nếu tự nhập, hãy ghi đúng mã nộp phí vào nội dung chuyển khoản. Khoản nộp được ghi
        nhận sau khi thư viện đối soát sao kê, nên chưa trừ nợ ngay.
      </p>
      <div className="pay">
        <QrCode value={qr} />
        <dl>
          <dt>Ngân hàng</dt><dd>{account.bankName}</dd>
          <dt>Số tài khoản</dt><dd>{account.accountNumber}</dd>
          <dt>Chủ tài khoản</dt><dd>{account.accountName}</dd>
          <dt>Số tiền</dt><dd>{vnd(balance)}</dd>
          <dt>Nội dung</dt><dd>{reference}</dd>
        </dl>
      </div>
    </section>
  );
}

function QrCode({ value }: { value: string }) {
  const { size, data } = encode(value, { ecc: 'M', border: 4 });
  const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Mã VietQR để nộp phí" shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
