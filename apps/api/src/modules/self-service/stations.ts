import { Inject, Injectable } from '@nestjs/common';
import { MachineClients, type MachineScope } from '../../auth/public/machine.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { invalid } from '../catalog/public.js';
import { Features } from '../events/public/features.js';

/** Màn hình này chỉ chạm máy của trạm tự mượn; máy hỏi không nợ khai ở phần đồng bộ đào tạo. */
const SCOPE: MachineScope = 'sip:session';
/** Lệnh SIP2 tuỳ chọn, tắt mặc định theo từng trạm (docs/dac-ta/api-cong-khai.md, mục 3.7). 15 và 65 chờ tài liệu của hãng máy. */
export const SIP_COMMANDS = [
  { code: '01', name: 'Block Patron', about: 'Trạm báo giữ thẻ hoặc chặn thẻ; bạn đọc không mượn, gia hạn, đặt trước được cho đến khi thủ thư gỡ chặn.' },
  { code: '37', name: 'Fee Paid', about: 'Trạm thu phí thay quầy; ghi khoản thu bằng đồng Việt Nam vào sổ phí.' },
] as const;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

@Injectable()
export class Stations {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(MachineClients) private readonly machines: MachineClients,
    @Inject(Features) private readonly features: Features,
  ) {}

  async list() {
    const libraries = await this.db.transaction((tx) =>
      tx.query<{ id: string; code: string; name: Record<string, string> }>(sql`SELECT id, code, name FROM iam.library ORDER BY code`));
    const commands = await this.db.transaction((tx) => tx.query<{ id: string; commands: string[] }>(sql`
      SELECT client_id AS id, sip_commands AS commands FROM circulation.kiosk_station`));
    const stations = (await this.machines.list(SCOPE)).map((station) => ({ ...station, sipCommands: commands.find(({ id }) => id === station.id)?.commands ?? [] }));
    return { enabled: await this.features.isOn('self_service'), stations, libraries, commands: SIP_COMMANDS };
  }

  async create(body: Record<string, unknown>, by: string) {
    const libraryId = typeof body.libraryId === 'string' && UUID.test(body.libraryId) ? body.libraryId : null;
    const [library] = libraryId
      ? await this.db.transaction((tx) => tx.query(sql`SELECT 1 AS ok FROM iam.library WHERE id = ${libraryId}`))
      : [];
    if (!library) throw invalid({ libraryId: 'Hãy chọn cơ sở đặt trạm' });
    const sipCommands = commandsOf(body.sipCommands);
    const created = await this.machines.create({ clientId: body.clientId, name: body.name, scope: SCOPE, libraryId }, by);
    if (sipCommands?.length) await this.setCommands((created as { id: string }).id, sipCommands);
    return created;
  }

  async update(id: string, body: Record<string, unknown>, by: string) {
    const sipCommands = commandsOf(body.sipCommands);
    const result = body.name !== undefined || body.enabled !== undefined
      ? await this.machines.update(id, SCOPE, { name: body.name, enabled: body.enabled }, by)
      : undefined;
    if (sipCommands) await this.setCommands(id, sipCommands);
    return result;
  }

  /** Lệnh SIP2 tuỳ chọn của trạm; ghi vào nhật ký như mọi thay đổi khai máy. */
  private setCommands(id: string, commands: string[]): Promise<void> {
    return this.db.transaction(async (tx) => {
      await tx.query(sql`
        INSERT INTO circulation.kiosk_station (client_id, sip_commands) VALUES (${id}, ${commands})
        ON CONFLICT (tenant_id, client_id) DO UPDATE SET sip_commands = excluded.sip_commands, updated_at = now()`);
    });
  }

  remove(id: string, by: string) {
    return this.machines.remove(id, SCOPE, by);
  }
}

function commandsOf(value: unknown): string[] | null {
  if (value === undefined) return null;
  const allowed: readonly string[] = SIP_COMMANDS.map(({ code }) => code);
  if (!Array.isArray(value) || value.some((code) => typeof code !== 'string' || !allowed.includes(code))) throw invalid({ sipCommands: 'Chỉ nhận mã lệnh trong danh sách hỗ trợ' });
  return [...new Set(value as string[])].sort();
}
