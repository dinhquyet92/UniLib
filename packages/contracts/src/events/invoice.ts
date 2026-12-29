/** Sự kiện của module invoice (docs/dac-ta/serials-bo-sung.md, mục 3.6). Số tiền là đồng, số nguyên. Không có nhan đề hay số hoá đơn. */
export interface InvoiceEvents {
  /** subject: invoices/<mã hoá đơn>. */
  'vn.edu.unilib.invoice.approved.v1': { invoiceId: string; vendorId: string; total: number; fiscalYear: number };
  /** subject: invoices/<mã hoá đơn>. `paidOn` dạng yyyy-mm-dd. */
  'vn.edu.unilib.invoice.paid.v1': { invoiceId: string; vendorId: string; total: number; fiscalYear: number; paidOn: string };
}
