import { Module } from '@nestjs/common';
import { DeskCatalogModule } from '../catalog/public.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { CalendarController, LibraryCalendar } from './calendar.js';
import { DeskController, HoldOptionsController, MyCirculationController } from './controllers.js';
import { Desk } from './desk.js';
import { OverrideController, Overrides } from './overrides.js';
import { LoanNotices } from './notices.js';
import { DeskClearancePort, DeskLedgerPort, DeskLoanPort } from './ports.js';
import { ClearancePort } from './public/clearance.js';
import { LedgerPort } from './public/ledger.js';
import { LoanPort } from './public/loans.js';

/** Quầy mượn trả, trang bạn đọc, việc nền của đặt trước (docs/14-muon-tra.md). */
@Module({
  imports: [DeskCatalogModule],
  controllers: [DeskController, CalendarController, OverrideController, MyCirculationController, HoldOptionsController],
  providers: [
    Desk,
    LoanNotices,
    LibraryCalendar,
    Overrides,
    { provide: LoanPort, useClass: DeskLoanPort },
    { provide: ClearancePort, useClass: DeskClearancePort },
    { provide: LedgerPort, useClass: DeskLedgerPort },
    declareWebhookEvent('vn.edu.unilib.loan.overdue.v1', 'Sách quá hạn'),
  ],
  exports: [Desk, LoanPort, ClearancePort, LedgerPort],
})
export class CirculationDeskModule {}
