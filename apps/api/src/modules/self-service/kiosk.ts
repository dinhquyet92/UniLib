import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Machine } from '../../auth/public/machine.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { invalid } from '../catalog/public.js';
import { Desk, ItemStates } from '../circulation/public.js';
import { type CirculationActor, LoanPort } from '../circulation/public/loans.js';
import { Features } from '../events/public/features.js';

type MachineActor = Extract<CirculationActor, { kind: 'machine' }>;

const unknownPatron = () => new NotFoundException({ code: 'unknown_patron', message: 'Không có mã bạn đọc này' });
const unknownBarcode = () => new NotFoundException({ code: 'unknown_barcode', message: 'Không có mã vạch này trong hệ thống' });

/**
 * Trạm tự mượn làm được gì (docs/dac-ta/inventory.md, mục 2). Luật mượn trả nằm hết ở LoanPort; lớp này chỉ xét trạm,
 * và cắt bớt dữ liệu: trạm không nhận tên sách đang mượn, lịch sử hay email của bạn đọc.
 */
@Injectable()
export class Kiosk {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
    @Inject(Desk) private readonly desk: Desk,
    @Inject(LoanPort) private readonly loans: LoanPort,
    @Inject(ItemStates) private readonly states: ItemStates,
  ) {}

  private async actor({ clientId, libraryId }: Machine): Promise<MachineActor> {
    if (!(await this.features.isOn('self_service'))) {
      throw new ForbiddenException({ code: 'feature_off', message: 'Trường chưa bật tự phục vụ' });
    }
    if (!libraryId) throw new ForbiddenException({ code: 'no_library', message: 'Trạm chưa gắn với cơ sở nào' });
    return { kind: 'machine', clientId, libraryId };
  }

  async session(machine: Machine) {
    const { libraryId } = await this.actor(machine);
    return this.db.transaction(async (tx) => {
      const [library] = await tx.query<{ id: string; code: string; name: Record<string, string> }>(sql`
        SELECT id, code, name FROM iam.library WHERE id = ${libraryId}`);
      const [school] = await tx.query<{ name: string }>(sql`SELECT name FROM tenancy.my_tenant`);
      return { station: machine.name, library: named(library!), school: school!.name };
    });
  }

  async patron(machine: Machine, raw: unknown) {
    await this.actor(machine);
    const code = token(raw, 'code', unknownPatron);
    const id = await this.personId(code);
    const view = await this.desk.patron(id);
    return {
      code,
      name: view.person.fullName,
      blocks: view.blocks,
      openLoans: view.loans.length,
      overdueLoans: view.loans.filter((loan) => loan.overdue).length,
      holdsReady: view.holds.filter((hold) => hold.state === 'ready').length,
      holdsWaiting: view.holds.filter((hold) => hold.state === 'waiting').length,
      balance: view.balance,
    };
  }

  async item(machine: Machine, raw: unknown) {
    const { libraryId } = await this.actor(machine);
    const barcode = token(raw, 'barcode', unknownBarcode);
    const found = await this.db.transaction(async (tx) => {
      const [row] = await tx.query<{
        id: string; title: string; loanType: string; condition: string;
        libraryId: string; libraryCode: string; libraryName: Record<string, string>;
      }>(sql`
        SELECT i.id, c.title, i.loan_type AS "loanType", i.condition,
               l.id AS "libraryId", l.code AS "libraryCode", l.name AS "libraryName"
          FROM catalog.item i JOIN catalog.instance c ON (c.tenant_id, c.id) = (i.tenant_id, i.instance_id)
          JOIN iam.library l ON (l.tenant_id, l.id) = (i.tenant_id, i.library_id)
         WHERE i.barcode = ${barcode} OR i.rfid_uid = ${barcode} ORDER BY i.barcode = ${barcode} DESC LIMIT 1`);
      return row;
    });
    if (!found) throw unknownBarcode();
    const [away] = await this.states.away([found.id]);
    const state = away ? away.state
      : found.condition === 'lost' || found.condition === 'withdrawn' ? 'lost'
        : found.condition !== 'normal' || found.loanType === 'reference' ? 'not_loanable' : 'available';
    return {
      barcode, title: found.title, state, dueAt: away?.dueAt ? new Date(away.dueAt).toISOString() : null,
      library: named({ id: found.libraryId, code: found.libraryCode, name: found.libraryName }),
      here: found.libraryId === libraryId,
    };
  }

  async checkout(machine: Machine, body: Record<string, unknown>) {
    const actor = await this.actor(machine);
    const { code, barcode, key } = await this.loanInput(body);
    return this.loans.checkout({ patron: { code }, barcode, key }, actor);
  }

  async checkin(machine: Machine, body: Record<string, unknown>) {
    const actor = await this.actor(machine);
    const barcode = token(body.barcode, 'barcode', unknownBarcode);
    const result = await this.loans.checkin({ barcode, key: keyOf(body.key) }, actor);
    return { ...result, hold: result.hold && { ...result.hold, here: result.hold.libraryId === actor.libraryId } };
  }

  async renew(machine: Machine, body: Record<string, unknown>) {
    const actor = await this.actor(machine);
    const { code, barcode, key } = await this.loanInput(body);
    return this.loans.renew({ patron: { code }, barcode, key }, actor);
  }

  private async loanInput(body: Record<string, unknown>) {
    const code = token(body.patron, 'patron', unknownPatron);
    const barcode = token(body.barcode, 'barcode', unknownBarcode);
    const key = keyOf(body.key);
    await this.personId(code);
    return { code, barcode, key };
  }

  private async personId(code: string): Promise<string> {
    const [found] = await this.db.transaction((tx) =>
      tx.query<{ id: string }>(sql`SELECT id FROM iam.person WHERE external_id = ${code} AND status <> 'erased'`));
    if (!found) throw unknownPatron();
    return found.id;
  }
}

const named = ({ id, code, name }: { id: string; code: string; name: Record<string, string> }) =>
  ({ id, code, name: name.vi ?? Object.values(name)[0] ?? code });

/** Mã trên thẻ, trên sách. Không thể là mã thật thì coi như không có. */
function token(value: unknown, field: string, missing: () => NotFoundException): string {
  if (typeof value !== 'string') throw invalid({ [field]: 'Thiếu mã' });
  if (!/^[^\p{C}]{1,128}$/u.test(value)) throw missing();
  return value;
}

function keyOf(value: unknown): string {
  if (typeof value !== 'string' || !/^[^\p{C}]{1,128}$/u.test(value)) throw invalid({ key: 'Khoá idempotency dài 1 đến 128 ký tự' });
  return value;
}
