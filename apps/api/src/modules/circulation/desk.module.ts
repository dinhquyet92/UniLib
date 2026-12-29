import { Module } from '@nestjs/common';
import { DeskCatalogModule } from '../catalog/public.js';
import { declareFeature } from '../events/public/features.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { CalendarController, LibraryCalendar } from './calendar.js';
import { DeskController, HoldOptionsController, MyCirculationController } from './controllers.js';
import { Desk, INTERBRANCH } from './desk.js';
import { OverrideController, Overrides } from './overrides.js';
import { LoanNotices } from './notices.js';
import { OFFLINE, OfflineDeskController } from './offline.js';
import { DeskClearancePort, DeskHoldPort, DeskLedgerPort, DeskLoanPort } from './ports.js';
import { TransferController, Transfers } from './transfers.js';
import { ClearancePort } from './public/clearance.js';
import { HoldPort } from './public/holds.js';
import { LedgerPort } from './public/ledger.js';
import { LoanPort } from './public/loans.js';
import { circulationPersonalData } from './personal-data.js';

/** Quầy mượn trả, trang bạn đọc, việc nền của đặt trước (docs/14-muon-tra.md). */
@Module({
  imports: [DeskCatalogModule],
  controllers: [DeskController, CalendarController, OverrideController, TransferController, OfflineDeskController, MyCirculationController, HoldOptionsController],
  providers: [
    Desk,
    LoanNotices,
    circulationPersonalData,
    LibraryCalendar,
    Overrides,
    Transfers,
    declareFeature(INTERBRANCH, 'Mượn liên cơ sở', 'Bạn đọc đặt sách của cơ sở khác và nhận tại cơ sở mình chọn; quầy hai bên ghi đã gửi và đã nhận.'),
    declareFeature(OFFLINE, 'Quầy chạy khi mất mạng', 'Mất mạng vẫn ghi mượn, nhận trả; có mạng thì tự gửi lên. Lượt máy chủ từ chối hiện ra cho thủ thư xử lý.'),
    { provide: LoanPort, useClass: DeskLoanPort },
    { provide: HoldPort, useClass: DeskHoldPort },
    { provide: ClearancePort, useClass: DeskClearancePort },
    { provide: LedgerPort, useClass: DeskLedgerPort },
    declareWebhookEvent('vn.edu.unilib.loan.overdue.v1', 'Sách quá hạn'),
  ],
  exports: [Desk, LoanPort, HoldPort, ClearancePort, LedgerPort],
})
export class CirculationDeskModule {}
