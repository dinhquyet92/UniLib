/** Cài đặt các cổng ở public/: chỉ đổi hình dạng dữ liệu, mọi luật nằm trong Desk. */
import { ForbiddenException, HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Desk, type Hand } from './desk.js';
import { type Clearance, ClearancePort } from './public/clearance.js';
import { type CancelHold, HoldPort, holdTag, type HoldView, type PlaceHold } from './public/holds.js';
import { type LedgerPost, LedgerPort, type Posted } from './public/ledger.js';
import {
  type CheckinResult, type CheckoutResult, type CirculationActor, type Keyed, type LoanCheck, LoanPort, type LoanTarget,
  type RenewResult,
} from './public/loans.js';

const iso = (value: string | Date) => new Date(value).toISOString();

@Injectable()
export class DeskLoanPort extends LoanPort {
  constructor(@Inject(Desk) private readonly desk: Desk) {
    super();
  }

  async check({ patron, barcode }: LoanTarget, actor: CirculationActor): Promise<LoanCheck> {
    const { ok, code, message, dueAt } = await this.desk.tryCheckout(await this.desk.personId(patron), barcode, actor);
    return { ok, code, message, dueAt };
  }

  async checkout({ patron, barcode, key }: LoanTarget & Keyed, actor: CirculationActor): Promise<CheckoutResult> {
    const { already, loan } = await this.desk.checkout(await this.desk.personId(patron), barcode, actor, required(key));
    return { already, loanId: loan.id, barcode: loan.barcode, title: loan.title, dueAt: iso(loan.dueAt) };
  }

  async checkin({ barcode, key }: { barcode: string } & Keyed, actor: CirculationActor): Promise<CheckinResult> {
    const result = await this.desk.checkin(barcode, actor, required(key));
    return {
      returned: result.returned, barcode, title: result.title, daysLate: result.daysLate ?? 0, fine: result.fine ?? 0,
      hold: result.hold ? { libraryId: result.hold.libraryId, pickupUntil: iso(result.hold.pickupUntil) } : null,
      ...(result.sendTo && { transferTo: result.sendTo.libraryId }),
    };
  }

  async renew({ patron, barcode, key }: LoanTarget & Keyed, actor: CirculationActor): Promise<RenewResult> {
    const loan = await this.desk.renewByBarcode(await this.desk.personId(patron), barcode, actor, required(key));
    return { loanId: loan.id, barcode: loan.barcode, title: loan.title, dueAt: iso(loan.dueAt) };
  }
}

/** Máy ngoài không có việc ở quầy; chỉ để nhật ký ghi đúng mã máy. */
const outside = (clientId: string): Hand => ({ personId: null, client: `machine:${clientId}`, desk: false, covers: () => false });

@Injectable()
export class DeskHoldPort extends HoldPort {
  constructor(@Inject(Desk) private readonly desk: Desk) {
    super();
  }

  async place({ patronCode, instanceId, libraryCode }: PlaceHold, clientId: string): Promise<HoldView> {
    const libraryId = await this.desk.libraryIdByCode(libraryCode);
    const personId = await this.desk.personId({ code: patronCode });
    const hold = (await this.desk.placeHold(personId, instanceId, libraryId, outside(clientId), true))!;
    return { id: hold.id, instanceId, title: hold.title, state: hold.state, pickupLibrary: libraryCode, pickupUntil: hold.pickupUntil ? iso(hold.pickupUntil) : null, etag: holdTag(hold) };
  }

  async cancel({ holdId, patronCode, ifMatch }: CancelHold, clientId: string): Promise<{ cancelled: true }> {
    const personId = await this.desk.personId({ code: patronCode });
    await this.desk.cancelHold(holdId, outside(clientId), personId, null, (hold) => {
      if (ifMatch === undefined) throw new HttpException({ code: 'precondition_required', message: 'Cần header If-Match' }, 428);
      if (ifMatch.trim() !== holdTag({ id: holdId, ...hold })) throw new HttpException({ code: 'precondition_failed', message: 'Đặt trước đã đổi, tải lại rồi làm lại' }, 412);
    });
    return { cancelled: true };
  }
}

@Injectable()
export class DeskClearancePort extends ClearancePort {
  constructor(@Inject(Desk) private readonly desk: Desk) {
    super();
  }

  async balance(personCode: string): Promise<Clearance | null> {
    try {
      const { person, clear, openLoans, balance, checkedAt } = await this.desk.clearance(await this.desk.personId({ code: personCode }));
      return { personCode: person.code!, clear, openLoans, balance, checkedAt: iso(checkedAt) };
    } catch (error) {
      if (error instanceof NotFoundException) return null;
      throw error;
    }
  }
}

@Injectable()
export class DeskLedgerPort extends LedgerPort {
  constructor(@Inject(Desk) private readonly desk: Desk) {
    super();
  }

  post(input: LedgerPost, createdBy?: string): Promise<Posted> {
    if (input.kind !== 'payment') throw new ForbiddenException('Cổng này chỉ ghi khoản thu');
    return this.desk.post(input.personId, input.amount, input.externalRef, createdBy ?? null);
  }
}

/** Kiểu đã bắt buộc có khoá, nhưng bên gọi viết bằng JavaScript hay ép kiểu vẫn có thể bỏ trống. */
const required = (key: string) => key ?? '';
