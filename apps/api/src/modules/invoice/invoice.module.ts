import { Module } from '@nestjs/common';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { FundController, RequestFundController } from './funds.js';
import { InvoiceController } from './invoices.js';
import { OrderController } from './orders.js';
import { VendorController } from './vendors.js';
import { FiscalYearController } from './years.js';

/** Nhà cung cấp, năm tài chính, quỹ, hoá đơn, tệp đơn đặt (docs/dac-ta/serials-bo-sung.md). Vai trò và cờ dùng chung của module acquisition. */
@Module({
  controllers: [VendorController, FiscalYearController, FundController, RequestFundController, InvoiceController, OrderController],
  providers: [
    declareWebhookEvent('vn.edu.unilib.invoice.approved.v1', 'Hoá đơn mua đã duyệt'),
    declareWebhookEvent('vn.edu.unilib.invoice.paid.v1', 'Hoá đơn mua đã thanh toán'),
  ],
})
export class InvoiceModule {}
