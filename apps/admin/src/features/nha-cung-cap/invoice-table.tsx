import { Tag } from '@unilib/ui';
import styles from './nha-cung-cap.module.css';
import { day, INVOICE_STATUS, INVOICE_TONE, type InvoiceRow, money } from './types';

export function InvoiceTable({ invoices }: { invoices: readonly (Omit<InvoiceRow, 'vendor' | 'fiscalYear'> & Partial<InvoiceRow>)[] }) {
  const named = invoices.some(({ vendor }) => vendor);
  return (
    <div className="scroll">
      <table>
        <thead><tr><th scope="col">Số hoá đơn</th>{named && <th scope="col">Nhà cung cấp</th>}<th scope="col">Ngày</th><th scope="col" className={styles.so}>Tổng tiền</th><th scope="col">Trạng thái</th></tr></thead>
        <tbody>
          {invoices.map((invoice) => (
            <tr key={invoice.id}>
              <td><a href={`/nha-cung-cap/hoa-don/${invoice.id}`}>{invoice.invoiceNo}</a></td>
              {named && <td>{invoice.vendor}</td>}
              <td>{day(invoice.invoiceDate)}</td>
              <td className={styles.so}>{money(invoice.total)}</td>
              <td><Tag tone={INVOICE_TONE[invoice.status]}>{INVOICE_STATUS[invoice.status]}</Tag></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
