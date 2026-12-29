import { createHash, randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Machine } from '../../auth/public/machine.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { invalid } from '../catalog/public.js';
import { Desk, ItemStates } from '../circulation/public.js';
import { type CirculationActor, LoanPort } from '../circulation/public/loans.js';
import { Features } from '../events/public/features.js';
import { LedgerPort } from '../circulation/public/ledger.js';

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
    @Inject(LedgerPort) private readonly ledger: LedgerPort,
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
      return { station: machine.name, library: named(library!), school: school!.name, commands: await this.commandsOf(tx, machine) };
    });
  }

  /** Lệnh SIP2 tuỳ chọn mà trạm được bật. Do máy chủ quyết; cầu nối không tự bật được. */
  private async commandsOf(tx: Tx, { clientId }: Machine): Promise<string[]> {
    const [row] = await tx.query<{ commands: string[] }>(sql`
      SELECT s.sip_commands AS commands FROM circulation.kiosk_station s
        JOIN iam.machine_client m ON (m.tenant_id, m.id) = (s.tenant_id, s.client_id) WHERE m.client_id = ${clientId}`);
    return row?.commands ?? [];
  }

  private async requireCommand(machine: Machine, command: string): Promise<void> {
    const on = await this.db.transaction((tx) => this.commandsOf(tx, machine));
    if (!on.includes(command)) // 409, không phải 403: máy đã xác thực đúng, chỉ là cấu hình của trạm chưa bật lệnh này.
    throw new ConflictException({ code: 'command_off', message: 'Trạm này chưa được bật lệnh này' });
  }

  /**
   * Khoá idempotency của một thao tác. Cầu nối gửi `fingerprint` (SHA-256 của trạm và nội dung tin SIP2); gửi lại đúng tin trong
   * 10 phút thì nhận lại khoá cũ, thao tác khác trên cuốn đó thì đổi khoá. Bản cũ của cầu nối gửi thẳng `key` thì dùng nguyên.
   */
  private async keyFor(machine: Machine, barcode: string, body: Record<string, unknown>): Promise<string> {
    if (body.fingerprint === undefined) return keyOf(body.key);
    const fingerprint = typeof body.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(body.fingerprint) ? body.fingerprint : null;
    if (!fingerprint) throw invalid({ fingerprint: 'Dấu vân tay là chuỗi SHA-256 dạng hex' });
    const fresh = randomUUID();
    const [row] = await this.db.transaction((tx) => tx.query<{ key: string }>(sql`
      INSERT INTO circulation.kiosk_operation (client_id, barcode, fingerprint, key)
      SELECT m.id, ${barcode}, ${fingerprint}, ${fresh} FROM iam.machine_client m WHERE m.client_id = ${machine.clientId}
      ON CONFLICT (tenant_id, client_id, barcode) DO UPDATE SET
        key = CASE WHEN circulation.kiosk_operation.fingerprint = excluded.fingerprint AND circulation.kiosk_operation.at > now() - interval '10 minutes'
                   THEN circulation.kiosk_operation.key ELSE excluded.key END,
        at = CASE WHEN circulation.kiosk_operation.fingerprint = excluded.fingerprint AND circulation.kiosk_operation.at > now() - interval '10 minutes'
                  THEN circulation.kiosk_operation.at ELSE now() END,
        fingerprint = excluded.fingerprint
      RETURNING key`));
    if (!row) throw new ForbiddenException();
    return row.key;
  }

  /** SIP2 lệnh 01: trạm báo giữ thẻ hoặc chặn thẻ. Chặn mượn, gia hạn, đặt trước; chỉ thủ thư gỡ ở quầy. */
  async blockPatron(machine: Machine, body: Record<string, unknown>) {
    const actor = await this.actor(machine);
    await this.requireCommand(machine, '01');
    const code = token(body.patron, 'patron', unknownPatron);
    const reason = typeof body.reason === 'string' ? body.reason.normalize('NFC').replace(/\p{C}+/gu, ' ').trim().slice(0, 255) : '';
    return this.desk.blockCard(await this.personId(code), actor, { reason: reason || 'Trạm tự mượn báo chặn thẻ', retained: body.retained === true });
  }

  /** SIP2 lệnh 37: bạn đọc nộp phí tại trạm. Chỉ đồng Việt Nam, số nguyên dương; mã giao dịch `BK` bắt buộc. */
  async feePaid(machine: Machine, body: Record<string, unknown>) {
    await this.actor(machine);
    await this.requireCommand(machine, '37');
    const code = token(body.patron, 'patron', unknownPatron);
    if (body.currency !== 'VND') throw invalid({ currency: 'Chỉ nhận đồng Việt Nam (VND)' });
    const amount = body.amount;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) throw invalid({ amount: 'Số tiền là số nguyên đồng lớn hơn 0' });
    const ref = typeof body.reference === 'string' && /^[^\p{C}]{1,200}$/u.test(body.reference) ? body.reference : null;
    if (!ref) throw invalid({ reference: 'Thiếu mã giao dịch (trường BK của SIP2)' });
    const externalRef = ref.length + 4 <= 64 ? `sip:${ref}` : `sip:${createHash('sha256').update(ref).digest('hex').slice(0, 60)}`;
    const { already, balance } = await this.ledger.post({ personId: await this.personId(code), kind: 'payment', amount, externalRef });
    return { accepted: true, already, balance };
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
        SELECT i.id, repository.shown_title(c.tenant_id, c.id, c.title) AS title, i.loan_type AS "loanType", i.condition,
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
    const { code, barcode, key } = await this.loanInput(machine, body);
    return this.loans.checkout({ patron: { code }, barcode, key }, actor);
  }

  async checkin(machine: Machine, body: Record<string, unknown>) {
    const actor = await this.actor(machine);
    const barcode = token(body.barcode, 'barcode', unknownBarcode);
    const result = await this.loans.checkin({ barcode, key: await this.keyFor(machine, barcode, body) }, actor);
    return { ...result, hold: result.hold && { ...result.hold, here: result.hold.libraryId === actor.libraryId } };
  }

  async renew(machine: Machine, body: Record<string, unknown>) {
    const actor = await this.actor(machine);
    const { code, barcode, key } = await this.loanInput(machine, body);
    return this.loans.renew({ patron: { code }, barcode, key }, actor);
  }

  private async loanInput(machine: Machine, body: Record<string, unknown>) {
    const code = token(body.patron, 'patron', unknownPatron);
    const barcode = token(body.barcode, 'barcode', unknownBarcode);
    const key = await this.keyFor(machine, barcode, body);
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
