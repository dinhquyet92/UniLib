import { createHash, randomBytes } from 'node:crypto';
import { Body, ConflictException, Controller, Delete, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { Addresses } from '../../tenancy/addresses.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { Features } from '../events/public/features.js';

export const SUSHI = 'sushi';
export const hashKey = (key: string): Buffer => createHash('sha256').update(key).digest();
const ID = /^[A-Za-z0-9._:-]{1,64}$/;

/** Màn hình Cấu hình SUSHI (docs/dac-ta/bao-quan-thong-ke.md, mục 4). */
@Controller('v1/analytics/sushi/clients')
@Access({ roles: ['analyst'] })
export class SushiClientsController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
    @Inject(Addresses) private readonly addresses: Addresses,
  ) {}

  @Get()
  async list() {
    const base = await this.addresses.of('repo');
    return {
      enabled: await this.features.isOn(SUSHI),
      /** null: trường chưa có tên miền kho. */
      url: base && `${base}/v1/sushi/r51`,
      clients: await this.db.transaction((tx) => tx.query(sql`
        SELECT id, name, customer_id AS "customerId", requestor_id AS "requestorId", key_last4 AS "keyLast4", enabled,
               created_at AS "createdAt", last_used_at AS "lastUsedAt"
          FROM analytics.sushi_client ORDER BY created_at, id`)),
    };
  }

  /** Khoá chỉ có trong câu trả lời này. */
  @Post()
  async create(@CurrentUser() user: Principal, @Body() body: Record<string, unknown> | undefined) {
    const by = actorOf(user);
    const text = (value: unknown) => (typeof value === 'string' ? value.normalize('NFC').trim() : '');
    const [name, customerId, requestorId] = [text(body?.name), text(body?.customerId), text(body?.requestorId)];
    const fields: Record<string, string> = {};
    if (!name || name.length > 100 || /\p{C}/u.test(name)) fields.name = 'Hãy nhập tên bên thu thập, tối đa 100 ký tự';
    if (!ID.test(customerId)) fields.customerId = 'Hãy nhập customer_id: chữ không dấu, số và . _ : -, tối đa 64 ký tự';
    else if (/^0{16}$/.test(customerId)) fields.customerId = 'COUNTER dành mã này cho báo cáo toàn thế giới, hãy chọn mã khác';
    if (!ID.test(requestorId)) fields.requestorId = 'Hãy nhập requestor_id: chữ không dấu, số và . _ : -, tối đa 64 ký tự';
    if (Object.keys(fields).length) throw invalid(fields);
    if (!(await this.features.isOn(SUSHI))) throw new ConflictException({ code: 'feature_off', message: 'Tính năng SUSHI đang tắt.' });

    const key = randomBytes(32).toString('base64url');
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO analytics.sushi_client (name, customer_id, requestor_id, api_key_hash, key_last4, created_by)
        VALUES (${name}, ${customerId}, ${requestorId}, ${hashKey(key)}, ${key.slice(-4)}, ${by})
        ON CONFLICT (tenant_id, customer_id) DO NOTHING RETURNING id`);
      if (!row) throw invalid({ customerId: 'customer_id này đã cấp cho bên khác' });
      await audit(tx, by, 'analytics.sushi_client.created', `sushi:${row.id}`, { name, customerId, requestorId });
      return { id: row.id, key };
    });
  }

  @Put(':id')
  async toggle(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown> | undefined) {
    const by = actorOf(user);
    const enabled = body?.enabled;
    if (typeof enabled !== 'boolean') throw invalid({ enabled: 'Hãy chọn bật hoặc tắt' });
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query(sql`UPDATE analytics.sushi_client SET enabled = ${enabled} WHERE id = ${id} RETURNING id`);
      if (!row) throw new NotFoundException();
      await audit(tx, by, 'analytics.sushi_client.updated', `sushi:${id}`, { enabled });
      return { enabled };
    });
  }

  /** Thu hồi được cả khi tính năng đang tắt. */
  @Delete(':id')
  async revoke(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const by = actorOf(user);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ name: string; customerId: string }>(sql`DELETE FROM analytics.sushi_client WHERE id = ${id} RETURNING name, customer_id AS "customerId"`);
      if (!row) throw new NotFoundException();
      await audit(tx, by, 'analytics.sushi_client.revoked', `sushi:${id}`, { ...row });
      return { revoked: true };
    });
  }
}
