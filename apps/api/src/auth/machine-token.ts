import { ConflictException, createParamDecorator, type ExecutionContext, HttpException, NotFoundException } from '@nestjs/common';
import type { Database, Tx } from '../database/database.js';
import { requestIp } from '../http/request-context.js';
import { sql } from '../database/sql.js';

/** Việc một máy được làm. Máy chủ định danh phải cấp đúng tên này trong claim `scope` (docs/dac-ta/sis.md, mục 1). */
export type MachineScope =
  | 'clearance:read' | 'sip:session'
  | 'instances:read' | 'loans:read' | 'holds:read' | 'holds:write' | 'reading-lists:read' | 'bookings:read';

/** Mỗi scope kèm câu nói bên ngoài được xem hay làm gì, để người khai máy đọc trước khi cấp (docs/dac-ta/api-cong-khai.md, mục 3.6). */
export const MACHINE_SCOPES: Readonly<Record<MachineScope, string>> = {
  'clearance:read': 'Hỏi bạn đọc còn nợ sách hay phí không. Chỉ trả có hoặc không và số tiền.',
  'sip:session': 'Cầu nối SIP2 của trạm tự mượn: mượn, trả, gia hạn tại trạm.',
  'instances:read': 'Đọc biểu ghi công khai theo thứ tự thay đổi, để đồng bộ.',
  'loans:read': 'Xem sách đang mượn và hạn trả của từng bạn đọc theo mã. Không xem được lịch sử đã trả.',
  'holds:read': 'Xem đặt trước còn hiệu lực của từng bạn đọc theo mã.',
  'holds:write': 'Đặt và huỷ đặt trước thay bạn đọc.',
  'reading-lists:read': 'Đọc danh mục tài liệu đã công bố của học phần.',
  'bookings:read': 'Xem phòng và khung giờ đã đặt, không có tên người đặt.',
};

/** Hệ thống khác đang gọi API bằng token client credentials của trường. Không phải người, không có vai trò nào. */
export interface Machine {
  readonly clientId: string;
  readonly name: string;
  readonly scopes: readonly MachineScope[];
  /** Cơ sở đặt máy, cho trạm tự mượn. null: không gắn cơ sở nào. */
  readonly libraryId: string | null;
}

export interface MachineView extends Machine {
  readonly id: string;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}

export const MACHINE = Symbol('machine');

/** Chỉ dùng ở endpoint khai @Access({ machine: … }). */
export const CurrentMachine = createParamDecorator((_: unknown, context: ExecutionContext): Machine => {
  const machine = context.switchToHttp().getRequest()[MACHINE] as Machine | undefined;
  if (!machine) throw new Error('@CurrentMachine() dùng ở endpoint không dành cho máy');
  return machine;
});

const refuse = (fields: Record<string, string>) => new HttpException({ code: 'invalid', message: 'Có mục chưa đúng', fields }, 422);

/**
 * Các máy trường cho phép. Mỗi máy chỉ khai client id và phạm vi; khoá bí mật do máy chủ định danh giữ. Lớp này không xét
 * quyền của người khai: module nào có màn hình khai máy thì tự đặt @Access, và chỉ chạm tới máy có scope của mình.
 */
export class MachineClients {
  constructor(private readonly db: Database) {}

  /** null: trường chưa khai máy này, hoặc đang tắt. */
  find(clientId: string): Promise<Machine | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<Machine & { stale: boolean }>(sql`
        SELECT client_id AS "clientId", name, scopes, library_id AS "libraryId",
               last_used_at IS NULL OR last_used_at < now() - interval '1 hour' AS stale
          FROM iam.machine_client WHERE client_id = ${clientId} AND enabled AND (expires_at IS NULL OR expires_at > now())`);
      if (!row) return null;
      const { stale, ...machine } = row;
      if (stale) await tx.query(sql`UPDATE iam.machine_client SET last_used_at = now() WHERE client_id = ${clientId}`);
      return machine;
    });
  }

  list(scope: MachineScope): Promise<MachineView[]> {
    return this.db.transaction((tx) =>
      tx.query<MachineView & Record<string, unknown>>(sql`
        SELECT id, client_id AS "clientId", name, scopes, library_id AS "libraryId", enabled, created_at AS "createdAt", last_used_at AS "lastUsedAt"
          FROM iam.machine_client WHERE ${scope} = ANY (scopes) ORDER BY id`));
  }

  create(input: { clientId?: unknown; name?: unknown; scope: MachineScope; libraryId?: string | null }, by: string): Promise<{ id: string }> {
    const clientId = typeof input.clientId === 'string' ? input.clientId.trim() : '';
    const name = nameIn(input.name);
    const errors: Record<string, string> = {};
    if (!/^[!-~]{1,200}$/.test(clientId)) errors.clientId = 'Hãy nhập client id, không có khoảng trắng';
    if (!name) errors.name = 'Hãy nhập tên, tối đa 100 ký tự';
    if (Object.keys(errors).length) throw refuse(errors);
    return this.db.transaction(async (tx) => {
      // Ứng dụng đăng nhập của chính UniLib không bao giờ là máy; guard cũng từ chối, đây là để báo sớm.
      const [own] = await tx.query(sql`
        SELECT 1 AS own FROM tenancy.my_integration
         WHERE kind = 'oidc' AND ${clientId} IN (config->>'web_client_id', config->>'admin_client_id')`);
      if (own) throw refuse({ clientId: 'Đây là ứng dụng đăng nhập của UniLib. Hãy tạo một ứng dụng riêng cho hệ thống kia' });
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO iam.machine_client (client_id, name, scopes, library_id, created_by)
        VALUES (${clientId}, ${name}, ${[input.scope]}::text[], ${input.libraryId ?? null}, ${by}) ON CONFLICT (tenant_id, client_id) DO NOTHING RETURNING id`);
      if (!row) throw new ConflictException({ code: 'duplicate', message: 'Client id này đã được khai' });
      await this.audit(tx, by, 'created', row.id, { clientId, name, scope: input.scope });
      return row;
    });
  }

  async update(id: string, scope: MachineScope, input: { name?: unknown; enabled?: unknown }, by: string): Promise<void> {
    const name = nameIn(input.name);
    if (!name) throw refuse({ name: 'Hãy nhập tên, tối đa 100 ký tự' });
    if (typeof input.enabled !== 'boolean') throw refuse({ enabled: 'Hãy chọn bật hoặc tắt' });
    const { enabled } = input;
    await this.db.transaction(async (tx) => {
      const [row] = await tx.query(sql`
        UPDATE iam.machine_client SET name = ${name}, enabled = ${enabled} WHERE id = ${id} AND ${scope} = ANY (scopes) RETURNING 1 AS ok`);
      if (!row) throw new NotFoundException();
      await this.audit(tx, by, 'updated', id, { name, enabled });
    });
  }

  async remove(id: string, scope: MachineScope, by: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ clientId: string; name: string }>(sql`
        DELETE FROM iam.machine_client WHERE id = ${id} AND ${scope} = ANY (scopes) AND cardinality(scopes) = 1 RETURNING client_id AS "clientId", name`);
      if (!row) throw new NotFoundException();
      await this.audit(tx, by, 'deleted', id, row);
    });
  }

  private async audit(tx: Tx, by: string, what: string, id: string, detail: object): Promise<void> {
    await tx.query(sql`
      INSERT INTO platform.audit_log (actor_kind, actor_id, action, resource, ip, detail)
      VALUES ('person', ${by}, ${`iam.machine_client.${what}`}, ${id}, ${requestIp()}, ${JSON.stringify(detail)})`);
  }
}

function nameIn(value: unknown): string | null {
  const name = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  return name && name.length <= 100 && !/\p{C}/u.test(name) ? name : null;
}
