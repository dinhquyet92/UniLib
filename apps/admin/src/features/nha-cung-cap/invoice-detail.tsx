'use client';
import { DescriptionList, Notice, Tag } from '@unilib/ui';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { type InvoiceChoices, InvoiceForm } from './invoice-form';
import styles from './nha-cung-cap.module.css';
import { day, INVOICE_STATUS, INVOICE_TONE, type InvoiceView, money } from './types';
import { Result, useAction } from './use-action';

/** `data` có khi hoá đơn còn sửa được. */
export function InvoiceDetail({ view: { invoice, lines, warnings }, data }: { view: InvoiceView; data: InvoiceChoices | null }) {
  const [dirty, setDirty] = useState(false);
  return (
    <>
      {warnings.map(({ message }) => <Notice key={message}>{message}</Notice>)}
      <DescriptionList items={[
        ['Trạng thái', <Tag key="t" tone={INVOICE_TONE[invoice.status]}>{INVOICE_STATUS[invoice.status]}</Tag>],
        ['Nhà cung cấp', <a key="v" href={`/nha-cung-cap/${invoice.vendorId}`}>{invoice.vendor}</a>],
        ['Người nhập', invoice.createdBy],
        ...(invoice.approvedBy ? [['Người duyệt', invoice.approvedBy] as const] : []),
        ...(invoice.paidOn ? [['Thanh toán', `${day(invoice.paidOn)}, chứng từ ${invoice.paymentRef ?? 'không ghi'}, ${invoice.paidBy} ghi`] as const] : []),
      ]} />
      <Actions invoice={invoice} ready={invoice.left === 0 && lines.length > 0} dirty={dirty} />
      {data ? <InvoiceForm data={data} invoice={invoice} lines={lines} onChange={setDirty} /> : (
        <>
          <DescriptionList items={[
            ['Ngày hoá đơn', day(invoice.invoiceDate)], ...(invoice.dueDate ? [['Hạn trả', day(invoice.dueDate)] as const] : []), ['Năm tài chính', invoice.fiscalYear],
            ['Vận chuyển, thuế', money(invoice.extraAmount)], ['Tổng tiền', money(invoice.total)],
          ]} />
          <div className="scroll" role="region" aria-label="Các dòng của hoá đơn" tabIndex={0}>
            <table>
              <thead><tr><th scope="col">Nội dung</th><th scope="col" className={styles.so}>Số lượng</th><th scope="col" className={styles.so}>Đơn giá</th><th scope="col" className={styles.so}>Thành tiền</th><th scope="col">Quỹ</th></tr></thead>
              <tbody>
                {lines.map((line, index) => (
                  <tr key={index}>
                    <td>{line.description}</td><td className={styles.so}>{line.quantity}</td><td className={styles.so}>{money(line.unitPrice)}</td>
                    <td className={styles.so}>{money(line.quantity * line.unitPrice)}</td><td>{line.fundCode}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

function Actions({ invoice, ready, dirty }: { invoice: InvoiceView['invoice']; ready: boolean; dirty: boolean }) {
  const { busy, problem, errors, done, run } = useAction();
  const [paidOn, setPaidOn] = useState('');
  const [paymentRef, setPaymentRef] = useState('');
  const { id, status, mine } = invoice;
  const pay = (event: FormEvent) => {
    event.preventDefault();
    void run('POST', `invoices/${id}/pay`, { paidOn, paymentRef }, 'Đã ghi thanh toán.');
  };
  const why = mine ? 'Bạn là người nhập hoá đơn này nên cần người khác duyệt.' : dirty ? 'Lưu hoặc tải lại trang trước khi duyệt.' : !ready ? 'Chưa chia hết số tiền vào các dòng nên chưa duyệt được.' : '';
  return (
    <section aria-label="Xử lý hoá đơn">
      {status === 'open' && why && <p className="hint">{why}</p>}
      {status === 'approved' && (mine ? <p className="hint">Bạn là người nhập hoá đơn này nên cần người khác ghi thanh toán.</p> : (
        <form onSubmit={pay} noValidate aria-label="Thanh toán">
          <div className="grid">
            <Field id="tt-ngay" label="Ngày thanh toán" error={errors.paidOn}>{(aria) => <input {...aria} type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />}</Field>
            <Field id="tt-so" label="Số chứng từ" error={errors.paymentRef}>{(aria) => <input {...aria} value={paymentRef} autoComplete="off" onChange={(e) => setPaymentRef(e.target.value)} />}</Field>
          </div>
          <button type="submit" className="main" disabled={busy}>Thanh toán</button>
        </form>
      ))}
      <Result problem={problem} done={done} shown={['paidOn', 'paymentRef']} />
      <div className="row-buttons">
        {status === 'open' && <button type="button" className="main" disabled={busy || why !== ''} onClick={() => run('POST', `invoices/${id}/approve`, {}, 'Đã duyệt hoá đơn.')}>Duyệt</button>}
        {(status === 'open' || status === 'approved') && (
          <button type="button" disabled={busy} onClick={() => {
            const note = window.prompt('Huỷ hoá đơn này? Số hoá đơn đã huỷ không nhập lại được cho cùng nhà cung cấp. Ghi lý do nếu có:');
            if (note !== null) void run('POST', `invoices/${id}/cancel`, { note }, 'Đã huỷ hoá đơn.');
          }}>Huỷ hoá đơn</button>
        )}
      </div>
    </section>
  );
}
