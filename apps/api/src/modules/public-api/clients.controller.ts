import { Body, Controller, Delete, Get, Headers, HttpCode, HttpException, Inject, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { MACHINE_SCOPES, type MachineScope } from '../../auth/machine-token.js';
import { Access, CurrentUser, type Principal, RecentAuth } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from '../catalog/public.js';

const refuse = (fields: Record<string, string>) => new HttpException({ code: 'invalid', message: 'Có mục chưa đúng', fields }, 422);
const SOON_DAYS = 30;
const IDLE_DAYS = 90;

/** If-Match mang `version` của đúng dòng này (RFC 9110, mục 13.1.1): thiếu thì 428, lệch thì 412. */
function expected(header: string | undefined): number {
  if (header === undefined) throw new HttpException({ code: 'precondition_required', message: 'Cần header If-Match' }, 428);
  const match = /^(?:W\/)?"?(\d{1,9})"?$/.exec(header.trim());
  if (!match) throw new HttpException({ code: 'precondition_failed', message: 'If-Match không đúng dạng' }, 412);
  return Number(match[1]);
}

interface Row {
  id: string; clientId: string; name: string; scopes: MachineScope[]; enabled: boolean; contact: string | null;
  expiresAt: string | null; lastUsedAt: string | null; replacesId: string | null; version: number; createdAt: string;
}

/**
 * Khai máy gọi API công khai. UniLib chỉ lưu client_id và scope được cấp; bí mật của máy do WSO2 giữ, không bao giờ hiện ở đây
 * (docs/dac-ta/api-cong-khai.md, mục 3.6). Hai màn khai máy cũ (/dao-tao/ket-noi, /tu-phuc-vu) vẫn dùng như trước.
 */
@Controller('v1/api-clients')
@Access({ roles: ['api_admin'] })
export class ApiClientsController {
  constructor(@Inject(Database) private readonly db: Database) {}

  @Get('scopes')
  scopes() {
    return Object.entries(MACHINE_SCOPES).filter(([scope]) => scope !== 'sip:session').map(([scope, about]) => ({ scope, about }));
  }

  @Get()
  async list() {
    const rows = await this.db.transaction((tx) =>
      tx.query<Row>(sql`
        SELECT id, client_id AS "clientId", name, scopes, enabled, contact, expires_at AS "expiresAt", last_used_at AS "lastUsedAt",
               replaces_id AS "replacesId", version, created_at AS "createdAt"
          FROM iam.machine_client ORDER BY created_at, id`));
    const now = Date.now();
    return rows.map((row) => ({
      ...row,
      warnings: [
        ...(row.expiresAt && Date.parse(row.expiresAt) - now < SOON_DAYS * 86_400_000 ? [Date.parse(row.expiresAt) < now ? 'expired' : 'expires_soon'] : []),
        ...(row.enabled && (row.lastUsedAt ? now - Date.parse(row.lastUsedAt) > IDLE_DAYS * 86_400_000 : now - Date.parse(row.createdAt) > IDLE_DAYS * 86_400_000) ? ['unused_90_days'] : []),
        ...(!row.contact ? ['no_contact'] : []),
      ],
    }));
  }

  @Get(':id')
  async one(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) reply: FastifyReply) {
    const row = (await this.list()).find((r) => r.id === id);
    if (!row) throw new HttpException({ code: 'not_found', message: 'Không có máy này' }, 404);
    reply.header('etag', `"${row.version}"`);
    return row;
  }

  @Post()
  @RecentAuth()
  async create(@CurrentUser() user: Principal, @Body() body: Record<string, unknown> | undefined) {
    const input = this.parse(body, true);
    return this.db.transaction(async (tx) => {
      const [own] = await tx.query(sql`
        SELECT 1 AS own FROM tenancy.my_integration
         WHERE kind = 'oidc' AND ${input.clientId} IN (config->>'web_client_id', config->>'admin_client_id')`);
      if (own) throw refuse({ clientId: 'Đây là ứng dụng đăng nhập của UniLib. Hãy tạo một ứng dụng riêng cho hệ thống kia' });
      if (input.replacesId) {
        const [old] = await tx.query(sql`SELECT 1 AS ok FROM iam.machine_client WHERE id = ${input.replacesId}`);
        if (!old) throw refuse({ replacesId: 'Máy cần thay không có trong trường này' });
      }
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO iam.machine_client (client_id, name, scopes, contact, expires_at, replaces_id, created_by)
        VALUES (${input.clientId}, ${input.name}, ${input.scopes}::text[], ${input.contact}, ${input.expiresAt}::timestamptz, ${input.replacesId}, ${user.person?.id ?? null})
        ON CONFLICT (tenant_id, client_id) DO NOTHING RETURNING id`);
      if (!row) throw new HttpException({ code: 'duplicate', message: 'Client id này đã được khai' }, 409);
      await audit(tx, user.person?.id ?? null, 'api_client.create', `machine:${row.id}`, { clientId: input.clientId, scopes: input.scopes });
      return { id: row.id, version: 1 };
    });
  }

  @Put(':id')
  @RecentAuth()
  async update(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch: string | undefined, @Body() body: Record<string, unknown> | undefined) {
    const version = expected(ifMatch);
    const input = this.parse(body, false);
    return this.db.transaction(async (tx) => {
      // So phiên bản ngay trong câu UPDATE, không đọc rồi ghi.
      const [row] = await tx.query<{ version: number }>(sql`
        UPDATE iam.machine_client
           SET name = ${input.name}, scopes = ${input.scopes}::text[], contact = ${input.contact}, expires_at = ${input.expiresAt}::timestamptz,
               enabled = ${input.enabled}, version = version + 1
         WHERE id = ${id} AND version = ${version} RETURNING version`);
      if (!row) {
        const [exists] = await tx.query(sql`SELECT 1 AS ok FROM iam.machine_client WHERE id = ${id}`);
        throw exists ? new HttpException({ code: 'precondition_failed', message: 'Người khác vừa sửa, tải lại rồi làm lại' }, 412) : new HttpException({ code: 'not_found', message: 'Không có máy này' }, 404);
      }
      await audit(tx, user.person?.id ?? null, 'api_client.update', `machine:${id}`, { scopes: input.scopes, enabled: input.enabled, expiresAt: input.expiresAt });
      return { version: row.version };
    });
  }

  /** Gõ lại tên máy ở `confirm` mới xoá được. */
  @Delete(':id')
  @RecentAuth()
  @HttpCode(200)
  async remove(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch: string | undefined, @Query('confirm') confirm: string | undefined) {
    const version = expected(ifMatch);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ name: string; version: number; clientId: string }>(sql`SELECT name, version, client_id AS "clientId" FROM iam.machine_client WHERE id = ${id}`);
      if (!row) throw new HttpException({ code: 'not_found', message: 'Không có máy này' }, 404);
      if (row.version !== version) throw new HttpException({ code: 'precondition_failed', message: 'Người khác vừa sửa, tải lại rồi làm lại' }, 412);
      if (confirm !== row.name) throw refuse({ confirm: 'Gõ lại đúng tên máy để xoá' });
      await tx.query(sql`UPDATE iam.machine_client SET replaces_id = NULL WHERE replaces_id = ${id}`); // máy thay thế vẫn chạy tiếp
      await tx.query(sql`DELETE FROM iam.machine_client WHERE id = ${id}`);
      await audit(tx, user.person?.id ?? null, 'api_client.delete', `machine:${id}`, { clientId: row.clientId, name: row.name });
      return { deleted: true };
    });
  }

  private parse(body: Record<string, unknown> | undefined, creating: boolean) {
    const fields: Record<string, string> = {};
    const clientId = typeof body?.clientId === 'string' ? body.clientId.trim() : '';
    if (creating && !/^[!-~]{1,200}$/.test(clientId)) fields.clientId = 'Hãy nhập client id, không có khoảng trắng';
    const name = typeof body?.name === 'string' ? body.name.normalize('NFC').trim() : '';
    if (!name || name.length > 100 || /\p{C}/u.test(name)) fields.name = 'Hãy nhập tên, tối đa 100 ký tự';
    const scopes = Array.isArray(body?.scopes) ? [...new Set(body.scopes as unknown[])] : [];
    const known = scopes.filter((s): s is MachineScope => typeof s === 'string' && s in MACHINE_SCOPES && s !== 'sip:session');
    if (scopes.length === 0 || known.length !== scopes.length) fields.scopes = 'Chọn ít nhất một scope trong danh sách; scope sip:session khai ở màn Trạm tự mượn';
    const contact = body?.contact === undefined || body.contact === null || body.contact === '' ? null : String(body.contact);
    if (contact && contact.length > 200) fields.contact = 'Tối đa 200 ký tự';
    let expiresAt: string | null = null;
    if (body?.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt !== '') {
      const t = Date.parse(String(body.expiresAt));
      if (Number.isNaN(t)) fields.expiresAt = 'Ngày hết hạn không đúng';
      else expiresAt = new Date(t).toISOString();
    }
    const replacesId = typeof body?.replacesId === 'string' && /^[0-9a-f-]{36}$/i.test(body.replacesId) ? body.replacesId : null;
    if (body?.replacesId && !replacesId) fields.replacesId = 'Mã máy cần thay không đúng';
    const enabled = body?.enabled === undefined ? true : body.enabled === true;
    if (body?.enabled !== undefined && typeof body.enabled !== 'boolean') fields.enabled = 'Hãy chọn bật hoặc tắt';
    if (Object.keys(fields).length) throw refuse(fields);
    return { clientId, name, scopes: known, contact, expiresAt, replacesId, enabled };
  }
}
