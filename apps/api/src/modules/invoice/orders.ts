import { createHash } from 'node:crypto';
import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Put, Query, Res } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { readOrder } from '../acquisition/public/orders.js';
import { audit } from '../catalog/public.js';
import { Features } from '../events/public/features.js';
import { actorOf, check, type Errors, FEATURE, isUuid, type Raw, refuse, requireOn, ROLE, uuid } from './input.js';
import { orderCsv, orderHtml } from './order-file.js';
import { requireVendor } from './vendors.js';

interface Reply {
  header(name: string, value: string): Reply;
  send(body: unknown): unknown;
}

/** Gắn nhà cung cấp vào đơn đặt và xuất tệp đơn để thủ thư tự gửi (docs/dac-ta/serials-bo-sung.md, mục 3.4). */
@Controller('v1/orders')
@Access({ roles: [ROLE] })
export class OrderController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
  ) {}

  @Get()
  async list(@Query('vendor') vendor: unknown) {
    const enabled = await this.features.isOn(FEATURE);
    const wanted = isUuid(vendor) ? vendor : null;
    const orders = await this.db.transaction((tx) => tx.query(sql`
      SELECT o.id, o.vendor, o.note, o.created_at AS "createdAt", ov.vendor_id AS "vendorId", v.name AS "vendorName",
             (SELECT count(*)::int FROM acquisition.request r WHERE (r.tenant_id, r.order_id) = (o.tenant_id, o.id) AND r.status IN ('ordered','received')) AS lines,
             (SELECT coalesce(sum(r.quantity * r.unit_price), 0)::float8 FROM acquisition.request r
               WHERE (r.tenant_id, r.order_id) = (o.tenant_id, o.id) AND r.status IN ('ordered','received')) AS amount,
             (SELECT max(d.exported_at) FROM acquisition.order_dispatch d WHERE (d.tenant_id, d.order_id) = (o.tenant_id, o.id)) AS "exportedAt"
        FROM acquisition.purchase_order o
        LEFT JOIN acquisition.order_vendor ov ON (ov.tenant_id, ov.order_id) = (o.tenant_id, o.id)
        LEFT JOIN acquisition.vendor v ON (v.tenant_id, v.id) = (ov.tenant_id, ov.vendor_id)
       WHERE ${wanted}::uuid IS NULL OR ov.vendor_id = ${wanted}
       ORDER BY o.created_at DESC, o.id DESC LIMIT 100`));
    return { enabled, orders };
  }

  /** `{vendorId}`; null là bỏ gắn. Tên gõ tay lúc lập đơn giữ nguyên. */
  @Put(':id/vendor')
  async vendor(@Param('id', ParseUUIDPipe) id: string, @Body() raw: Raw | undefined, @CurrentUser() user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const errors: Errors = {};
    const vendorId = uuid(errors, raw ?? {}, 'vendorId', raw?.vendorId === null ? undefined : 'Hãy chọn nhà cung cấp');
    check(errors);
    return this.db.transaction(async (tx) => {
      const [order] = await tx.query(sql`SELECT 1 FROM acquisition.purchase_order WHERE id = ${id} FOR UPDATE`);
      if (!order) throw new NotFoundException();
      if (vendorId) {
        await requireVendor(tx, vendorId);
        await tx.query(sql`
          INSERT INTO acquisition.order_vendor (order_id, vendor_id) VALUES (${id}, ${vendorId})
          ON CONFLICT (tenant_id, order_id) DO UPDATE SET vendor_id = EXCLUDED.vendor_id`);
      } else {
        await tx.query(sql`DELETE FROM acquisition.order_vendor WHERE order_id = ${id}`);
      }
      await audit(tx, actor, 'acquisition.order.vendor', `order:${id}`, { vendorId });
      return { id, vendorId };
    });
  }

  /** Mỗi lần xuất ghi một dòng order_dispatch kèm băm nội dung, để biết đã gửi bản nào. */
  @Get(':id/file')
  async file(@Param('id', ParseUUIDPipe) id: string, @Query('format') format: unknown, @CurrentUser() user: Principal, @Res() reply: Reply) {
    if (format !== 'csv' && format !== 'html') throw new BadRequestException({ code: 'invalid', message: '"format" phải là csv hoặc html' });
    await requireOn(this.features);
    const actor = actorOf(user);
    const content = await this.db.transaction(async (tx) => {
      const order = await readOrder(tx, id);
      if (!order) throw new NotFoundException();
      if (!order.lines.length) throw refuse('wrong_status', 'Đơn này không còn dòng nào để gửi, mọi đề nghị đã huỷ.');
      const [vendor] = await tx.query<{ code: string; name: string; address: string | null; phone: string | null; email: string | null; taxCode: string | null }>(sql`
        SELECT v.code, v.name, v.address, v.phone, v.email, v.tax_code AS "taxCode"
          FROM acquisition.order_vendor o JOIN acquisition.vendor v ON (v.tenant_id, v.id) = (o.tenant_id, o.vendor_id) WHERE o.order_id = ${id}`);
      const [school] = await tx.query<{ name: string }>(sql`SELECT name FROM tenancy.my_tenant`);
      const made = format === 'csv' ? orderCsv(order, vendor ?? null) : orderHtml(order, vendor ?? null, school!.name);
      const hash = createHash('sha256').update(made, 'utf8').digest('hex');
      await tx.query(sql`INSERT INTO acquisition.order_dispatch (order_id, format, exported_by, content_hash) VALUES (${id}, ${format}, ${actor}, ${hash})`);
      await audit(tx, actor, 'acquisition.order.export', `order:${id}`, { format, hash });
      return made;
    });
    return reply
      .header('content-type', format === 'csv' ? 'text/csv; charset=utf-8' : 'text/html; charset=utf-8')
      .header('content-disposition', format === 'csv' ? `attachment; filename="don-dat-${id}.csv"` : 'inline')
      .send(content);
  }
}
