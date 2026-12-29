import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, Post } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from '../catalog/public.js';
import { Features } from '../events/public/features.js';
import { actorOf, check, date, type Errors, FEATURE, integer, invalid, type Raw, refuse, requireOn, ROLE, text, yearIn } from './input.js';

/** Năm tài chính: planned, open, closed. Mặc định trùng năm dương lịch. */
@Controller('v1/fiscal-years')
@Access({ roles: [ROLE] })
export class FiscalYearController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
  ) {}

  @Get()
  async list() {
    const enabled = await this.features.isOn(FEATURE);
    const years = await this.db.transaction((tx) => tx.query(sql`
      SELECT y.year, y.starts_on::text AS "startsOn", y.ends_on::text AS "endsOn", y.status,
             (SELECT count(*)::int FROM acquisition.fund f WHERE (f.tenant_id, f.fiscal_year) = (y.tenant_id, y.year)) AS funds,
             (SELECT count(*)::int FROM acquisition.invoice i WHERE (i.tenant_id, i.fiscal_year) = (y.tenant_id, y.year) AND i.status = 'open') AS "openInvoices"
        FROM acquisition.fiscal_year y ORDER BY y.year DESC`));
    return { enabled, years };
  }

  @Post()
  async create(@Body() raw: Raw | undefined, @CurrentUser() user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const body = raw ?? {};
    const errors: Errors = {};
    const year = integer(errors, body, 'year', 2000, 2200, 'Năm gồm bốn chữ số');
    const startsOn = date(errors, body, 'startsOn') ?? `${year}-01-01`;
    const endsOn = date(errors, body, 'endsOn') ?? `${year}-12-31`;
    if (endsOn < startsOn) errors.endsOn ??= 'Ngày kết thúc không trước ngày bắt đầu';
    check(errors);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query(sql`
        INSERT INTO acquisition.fiscal_year (year, starts_on, ends_on) VALUES (${year}, ${startsOn}, ${endsOn}) ON CONFLICT DO NOTHING RETURNING year`);
      if (!row) throw invalid({ year: 'Năm này đã khai, hoặc trùng ngày với năm tài chính khác' });
      await audit(tx, actor, 'acquisition.fiscal_year.create', `fiscal_year:${year}`, { startsOn, endsOn });
      return { year, status: 'planned' };
    });
  }

  /** Mở năm mới, hoặc mở lại năm đã đóng (phải ghi lý do). */
  @Post(':year/open')
  @HttpCode(200)
  async open(@Param('year') raw: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const year = yearIn(raw);
    if (year === null) throw new NotFoundException();
    const errors: Errors = {};
    const reason = text(errors, body ?? {}, 'reason', 500);
    check(errors);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ status: string }>(sql`SELECT status FROM acquisition.fiscal_year WHERE year = ${year} FOR NO KEY UPDATE`);
      if (!row) throw new NotFoundException();
      if (row.status === 'open') throw refuse('wrong_status', `Năm ${year} đang mở rồi. Tải lại trang để xem.`);
      if (row.status === 'closed' && !reason) throw invalid({ reason: 'Hãy ghi lý do mở lại năm đã đóng' });
      await tx.query(sql`UPDATE acquisition.fiscal_year SET status = 'open' WHERE year = ${year} AND status = ${row.status}`);
      await audit(tx, actor, row.status === 'closed' ? 'acquisition.fiscal_year.reopen' : 'acquisition.fiscal_year.open', `fiscal_year:${year}`, { reason });
      return { year, status: 'open' };
    });
  }

  @Post(':year/close')
  @HttpCode(200)
  async close(@Param('year') raw: string, @CurrentUser() user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const year = yearIn(raw);
    if (year === null) throw new NotFoundException();
    return this.db.transaction(async (tx) => {
      // Khoá trước rồi mới đếm: hoá đơn đang nhập cùng lúc cũng khoá dòng này (lockYear).
      const [row] = await tx.query<{ status: string }>(sql`SELECT status FROM acquisition.fiscal_year WHERE year = ${year} FOR NO KEY UPDATE`);
      if (!row) throw new NotFoundException();
      if (row.status !== 'open') throw refuse('wrong_status', `Chỉ đóng được năm đang mở. Tải lại trang để xem năm ${year}.`);
      const invoices = await tx.query<{ id: string; invoiceNo: string; vendor: string }>(sql`
        SELECT i.id, i.invoice_no AS "invoiceNo", v.name AS vendor
          FROM acquisition.invoice i JOIN acquisition.vendor v ON (v.tenant_id, v.id) = (i.tenant_id, i.vendor_id)
         WHERE i.fiscal_year = ${year} AND i.status = 'open' ORDER BY i.invoice_date, i.id`);
      if (invoices.length) throw refuse('wrong_status', `Còn ${invoices.length} hoá đơn chưa duyệt trong năm ${year}. Hãy duyệt hoặc huỷ trước khi đóng năm.`, { invoices });
      await tx.query(sql`UPDATE acquisition.fiscal_year SET status = 'closed' WHERE year = ${year} AND status = 'open'`);
      await audit(tx, actor, 'acquisition.fiscal_year.close', `fiscal_year:${year}`, {});
      return { year, status: 'closed' };
    });
  }
}
