import { Module } from '@nestjs/common';
import { FundController, RequestFundController } from './funds.js';
import { VendorController } from './vendors.js';
import { FiscalYearController } from './years.js';

/** Nhà cung cấp, năm tài chính, quỹ (docs/dac-ta/serials-bo-sung.md). Vai trò và cờ dùng chung của module acquisition. */
@Module({ controllers: [VendorController, FiscalYearController, FundController, RequestFundController] })
export class InvoiceModule {}
