import { Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from '../catalog/public.js';
import { Features } from '../events/public/features.js';
import { actorOf, check, choice, code, type Errors, FEATURE, invalid, type Raw, requireOn, ROLE, text } from './input.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fields(body: Raw) {
  const errors: Errors = {};
  const vendor = {
    code: code(errors, body),
    name: text(errors, body, 'name', 200, 'Hãy nhập tên nhà cung cấp')!,
    kind: choice(errors, body, 'kind', ['publisher', 'agent', 'aggregator', 'other']),
    email: text(errors, body, 'email', 200),
    phone: text(errors, body, 'phone', 50),
    address: text(errors, body, 'address', 500),
    taxCode: text(errors, body, 'taxCode', 30),
    claimEmail: text(errors, body, 'claimEmail', 200),
    orderFormat: choice(errors, body, 'orderFormat', ['csv', 'pdf', 'edifact']),
    active: body.active ?? true,
  };
  for (const field of ['email', 'claimEmail'] as const) if (vendor[field] && !EMAIL.test(vendor[field])) errors[field] ??= 'Địa chỉ email không đúng';
  if (typeof vendor.active !== 'boolean') errors.active = 'Lựa chọn không hợp lệ';
  check(errors);
  return vendor;
}

/** Nhà cung cấp có thật và còn dùng, để gắn vào đơn đặt hay hoá đơn mới. */
export async function requireVendor(tx: Tx, id: string): Promise<void> {
  const [row] = await tx.query<{ active: boolean }>(sql`SELECT active FROM acquisition.vendor WHERE id = ${id}`);
  if (!row) throw invalid({ vendorId: 'Không tìm thấy nhà cung cấp này' });
  if (!row.active) throw invalid({ vendorId: 'Nhà cung cấp này đã ngừng dùng' });
}

/** Nhà cung cấp (docs/dac-ta/serials-bo-sung.md, mục 3.1). Không xoá, chỉ ngừng dùng. */
@Controller('v1/vendors')
@Access({ roles: [ROLE] })
export class VendorController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
  ) {}

  @Get()
  async list(@Query('q') q: unknown) {
    const enabled = await this.features.isOn(FEATURE);
    const like = typeof q === 'string' && q.trim() ? `%${q.trim().slice(0, 200).replace(/[\\%_]/g, '\\$&')}%` : null;
    const vendors = await this.db.transaction((tx) => tx.query(sql`
      SELECT id, code, name, kind, email, phone, address, tax_code AS "taxCode", claim_email AS "claimEmail", order_format AS "orderFormat", active
        FROM acquisition.vendor
       WHERE ${like}::text IS NULL OR code ILIKE ${like} OR public.unaccent(lower(name)) LIKE public.unaccent(lower(${like}))
       ORDER BY active DESC, name, code`));
    return { enabled, vendors };
  }

  /** Một nhà cung cấp cùng đơn đặt, đăng ký tạp chí và hoá đơn của họ. */
  @Get(':id')
  async one(@Param('id', ParseUUIDPipe) id: string) {
    const enabled = await this.features.isOn(FEATURE);
    return this.db.transaction(async (tx) => {
      const [vendor] = await tx.query(sql`
        SELECT id, code, name, kind, email, phone, address, tax_code AS "taxCode", claim_email AS "claimEmail", order_format AS "orderFormat", active
          FROM acquisition.vendor WHERE id = ${id}`);
      if (!vendor) throw new NotFoundException();
      const subscriptions = await tx.query(sql`
        SELECT s.id, i.title, s.status, s.starts_on::text AS "startsOn", s.ends_on::text AS "endsOn"
          FROM serial.subscription s JOIN catalog.instance i ON (i.tenant_id, i.id) = (s.tenant_id, s.instance_id)
         WHERE s.vendor_id = ${id} ORDER BY i.title, s.id LIMIT 200`);
      const invoices = await tx.query(sql`
        SELECT id, invoice_no AS "invoiceNo", invoice_date::text AS "invoiceDate", total::float8 AS total, status
          FROM acquisition.invoice WHERE vendor_id = ${id} ORDER BY invoice_date DESC, id DESC LIMIT 100`);
      return { enabled, vendor, subscriptions, invoices };
    });
  }

  @Post()
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.save(null, body ?? {}, user);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.save(id, body ?? {}, user);
  }

  private async save(id: string | null, body: Raw, user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const v = fields(body);
    return this.db.transaction(async (tx) => {
      const taken = () => invalid({ code: 'Mã này đã dùng cho nhà cung cấp khác' });
      if (id === null) {
        const [row] = await tx.query<{ id: string }>(sql`
          INSERT INTO acquisition.vendor (code, name, kind, email, phone, address, tax_code, claim_email, order_format, active)
          VALUES (${v.code}, ${v.name}, ${v.kind}, ${v.email}, ${v.phone}, ${v.address}, ${v.taxCode}, ${v.claimEmail}, ${v.orderFormat}, ${v.active})
          ON CONFLICT (tenant_id, code) DO NOTHING RETURNING id`);
        if (!row) throw taken();
        await audit(tx, actor, 'acquisition.vendor.create', `vendor:${row.id}`, v);
        return { id: row.id };
      }
      const [other] = await tx.query(sql`SELECT 1 FROM acquisition.vendor WHERE code = ${v.code} AND id <> ${id}`);
      if (other) throw taken();
      const [row] = await tx.query(sql`
        UPDATE acquisition.vendor
           SET code = ${v.code}, name = ${v.name}, kind = ${v.kind}, email = ${v.email}, phone = ${v.phone}, address = ${v.address},
               tax_code = ${v.taxCode}, claim_email = ${v.claimEmail}, order_format = ${v.orderFormat}, active = ${v.active}
         WHERE id = ${id} RETURNING id`);
      if (!row) throw new NotFoundException();
      await audit(tx, actor, 'acquisition.vendor.update', `vendor:${id}`, v);
      return { id };
    });
  }
}
