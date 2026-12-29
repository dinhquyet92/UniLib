import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import type { InvoiceEvents } from '@unilib/contracts/events/invoice';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { spendByFund } from '../acquisition/public/fund-spend.js';
import { audit } from '../catalog/public.js';
import { emitter } from '../events/public/emit.js';
import { Features } from '../events/public/features.js';
import { overspent, requireUsable } from './funds.js';
import { actorOf, check, date, type Errors, FEATURE, integer, invalid, isUuid, lockYear, MAX_MONEY, money, type Raw, refuse, requireOn, ROLE, text, uuid, yearIn } from './input.js';
import { requireVendor } from './vendors.js';

const emit = emitter<InvoiceEvents>();
const PAGE = 50;
const MAX_LINES = 200;
const STATUSES = ['open', 'approved', 'paid', 'cancelled'];

interface Line extends Record<string, unknown> {
  readonly requestId: string | null;
  readonly subscriptionId: string | null;
  readonly eresourceSubscriptionId: string | null;
  readonly description: string;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly fundId: string;
}
interface Header extends Record<string, unknown> {
  readonly vendorId: string;
  readonly invoiceNo: string;
  readonly invoiceDate: string;
  readonly dueDate: string | null;
  readonly fiscalYear: number;
  readonly extraAmount: number;
  readonly total: number;
}
interface Stored extends Header {
  readonly id: string;
  readonly status: 'open' | 'approved' | 'paid' | 'cancelled';
  readonly createdBy: string;
}

function parse(body: Raw): { header: Header; lines: Line[] } {
  const errors: Errors = {};
  const header: Header = {
    vendorId: uuid(errors, body, 'vendorId', 'Hãy chọn nhà cung cấp')!,
    invoiceNo: text(errors, body, 'invoiceNo', 100, 'Hãy nhập số hoá đơn')!,
    invoiceDate: date(errors, body, 'invoiceDate', 'Hãy chọn ngày hoá đơn')!,
    dueDate: date(errors, body, 'dueDate'),
    fiscalYear: integer(errors, body, 'fiscalYear', 2000, 2200, 'Hãy chọn năm tài chính'),
    extraAmount: body.extraAmount === undefined ? 0 : integer(errors, body, 'extraAmount', 0, MAX_MONEY, 'Phí khác là số đồng nguyên, không âm'),
    total: integer(errors, body, 'total', 0, MAX_MONEY, 'Tổng tiền là số đồng nguyên, không âm'),
  };
  if (header.dueDate && header.invoiceDate && header.dueDate < header.invoiceDate) errors.dueDate = 'Hạn trả không trước ngày hoá đơn';
  const raw = body.lines ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_LINES || !raw.every((line) => typeof line === 'object' && line !== null)) {
    throw invalid({ ...errors, lines: `Danh sách dòng không hợp lệ, tối đa ${MAX_LINES} dòng` });
  }
  const lines = (raw as Raw[]).map((line, index): Line => {
    const at = (field: string) => `lines.${index}.${field}`;
    const parsed = {
      requestId: uuid(errors, line, 'requestId', undefined, at('source')),
      subscriptionId: uuid(errors, line, 'subscriptionId', undefined, at('source')),
      eresourceSubscriptionId: uuid(errors, line, 'eresourceSubscriptionId', undefined, at('source')),
      description: text(errors, line, 'description', 500, 'Hãy nhập nội dung', at('description'))!,
      quantity: integer(errors, line, 'quantity', 1, 100_000, 'Số lượng từ 1 đến 100000', at('quantity')),
      unitPrice: integer(errors, line, 'unitPrice', 0, MAX_MONEY, 'Đơn giá là số đồng nguyên, không âm', at('unitPrice')),
      fundId: uuid(errors, line, 'fundId', 'Hãy chọn quỹ', at('fundId'))!,
    };
    if ([parsed.requestId, parsed.subscriptionId, parsed.eresourceSubscriptionId].filter(Boolean).length > 1) errors[at('source')] = 'Một dòng chỉ nối với một nguồn';
    if (parsed.quantity * parsed.unitPrice > MAX_MONEY) errors[at('unitPrice')] ??= 'Thành tiền quá lớn';
    return parsed;
  });
  check(errors);
  return { header, lines };
}

const sumOf = (lines: readonly Pick<Line, 'quantity' | 'unitPrice'>[]) => lines.reduce((sum, { quantity, unitPrice }) => sum + quantity * unitPrice, 0);

/** Hoá đơn: open, approved, paid, cancelled (docs/dac-ta/serials-bo-sung.md, mục 3.4). */
@Controller('v1/invoices')
@Access({ roles: [ROLE] })
export class InvoiceController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
  ) {}

  @Get()
  async list(@Query('status') status: unknown, @Query('year') year: unknown, @Query('vendor') vendor: unknown, @Query('page') page: unknown) {
    const enabled = await this.features.isOn(FEATURE);
    const wantedStatus = STATUSES.includes(status as string) ? (status as string) : null;
    const wantedYear = yearIn(year);
    const wantedVendor = isUuid(vendor) ? vendor : null;
    const at = Math.min(Math.max(Math.trunc(Number(page)) || 1, 1), 100_000);
    return this.db.transaction(async (tx) => {
      const invoices = await tx.query<{ all: number }>(sql`
        SELECT i.id, i.invoice_no AS "invoiceNo", i.invoice_date::text AS "invoiceDate", i.due_date::text AS "dueDate", i.fiscal_year AS "fiscalYear",
               i.total::float8 AS total, i.status, v.name AS vendor, i.vendor_id AS "vendorId", count(*) OVER ()::int AS all
          FROM acquisition.invoice i JOIN acquisition.vendor v ON (v.tenant_id, v.id) = (i.tenant_id, i.vendor_id)
         WHERE (${wantedStatus}::text IS NULL OR i.status = ${wantedStatus}) AND (${wantedYear}::int IS NULL OR i.fiscal_year = ${wantedYear})
           AND (${wantedVendor}::uuid IS NULL OR i.vendor_id = ${wantedVendor})
         ORDER BY i.invoice_date DESC, i.id DESC LIMIT ${PAGE} OFFSET ${(at - 1) * PAGE}`);
      return { enabled, page: at, pageSize: PAGE, total: invoices[0]?.all ?? 0, invoices: invoices.map(({ all: _, ...invoice }) => invoice) };
    });
  }

  /** Những gì chọn được khi nhập dòng: đề nghị đã nhận mà chưa lập đủ hoá đơn, đăng ký tạp chí, hợp đồng cơ sở dữ liệu. */
  @Get('sources')
  async sources() {
    const enabled = await this.features.isOn(FEATURE);
    return this.db.transaction(async (tx) => {
      const requests = await tx.query(sql`
        SELECT * FROM (
          SELECT r.id, r.title, rf.fund_id AS "fundId", ov.vendor_id AS "vendorId",
                 coalesce((SELECT round(sum(c.quantity * c.unit_price) / sum(c.quantity)) FROM acquisition.receipt c
                            WHERE (c.tenant_id, c.request_id) = (r.tenant_id, r.id)), r.unit_price)::float8 AS "unitPrice",
                 (coalesce((SELECT sum(c.quantity) FROM acquisition.receipt c WHERE (c.tenant_id, c.request_id) = (r.tenant_id, r.id)), 0)
                  - coalesce((SELECT sum(l.quantity) FROM acquisition.invoice_line l JOIN acquisition.invoice i ON (i.tenant_id, i.id) = (l.tenant_id, l.invoice_id)
                               WHERE (l.tenant_id, l.request_id) = (r.tenant_id, r.id) AND i.status <> 'cancelled'), 0))::int AS billable
            FROM acquisition.request r
            LEFT JOIN acquisition.request_fund rf ON (rf.tenant_id, rf.request_id) = (r.tenant_id, r.id)
            LEFT JOIN acquisition.order_vendor ov ON (ov.tenant_id, ov.order_id) = (r.tenant_id, r.order_id)
           WHERE r.status IN ('ordered','received')) s
         WHERE billable > 0 ORDER BY title, id LIMIT 500`);
      const subscriptions = await tx.query(sql`
        SELECT s.id, i.title, s.vendor_id AS "vendorId", coalesce(s.price, 0)::float8 AS "unitPrice"
          FROM serial.subscription s JOIN catalog.instance i ON (i.tenant_id, i.id) = (s.tenant_id, s.instance_id)
         WHERE s.status <> 'cancelled' ORDER BY i.title, s.id LIMIT 500`);
      const eresources = await tx.query(sql`
        SELECT s.id, r.name || ' (' || to_char(s.starts_on, 'DD/MM/YYYY') || ' đến ' || to_char(s.ends_on, 'DD/MM/YYYY') || ')' AS title, s.cost::float8 AS "unitPrice"
          FROM eresource.subscription s JOIN eresource.resource r ON (r.tenant_id, r.id) = (s.tenant_id, s.resource_id)
         ORDER BY r.name, s.starts_on DESC LIMIT 500`);
      return { enabled, requests, subscriptions, eresources };
    });
  }

  @Get(':id')
  async one(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    const enabled = await this.features.isOn(FEATURE);
    return this.db.transaction(async (tx) => {
      const [invoice] = await tx.query<Header & { status: string }>(sql`
        SELECT i.id, i.created_by = ${actorOf(user)} AS mine, i.vendor_id AS "vendorId", v.name AS vendor, i.invoice_no AS "invoiceNo", i.invoice_date::text AS "invoiceDate", i.due_date::text AS "dueDate",
               i.fiscal_year AS "fiscalYear", i.extra_amount::float8 AS "extraAmount", i.total::float8 AS total, i.status,
               c.full_name AS "createdBy", i.created_at AS "createdAt", a.full_name AS "approvedBy", i.approved_at AS "approvedAt",
               p.full_name AS "paidBy", i.paid_on::text AS "paidOn", i.payment_ref AS "paymentRef"
          FROM acquisition.invoice i JOIN acquisition.vendor v ON (v.tenant_id, v.id) = (i.tenant_id, i.vendor_id)
          LEFT JOIN iam.person c ON (c.tenant_id, c.id) = (i.tenant_id, i.created_by)
          LEFT JOIN iam.person a ON (a.tenant_id, a.id) = (i.tenant_id, i.approved_by)
          LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (i.tenant_id, i.paid_by)
         WHERE i.id = ${id}`);
      if (!invoice) throw new NotFoundException();
      const lines = await this.lines(tx, id);
      return {
        enabled, invoice: { ...invoice, left: invoice.total - invoice.extraAmount - sumOf(lines) }, lines,
        warnings: await this.warnings(tx, id, invoice),
      };
    });
  }

  private lines(tx: Tx, id: string): Promise<(Line & { fundCode: string })[]> {
    return tx.query(sql`
      SELECT l.request_id AS "requestId", l.subscription_id AS "subscriptionId", l.eresource_subscription_id AS "eresourceSubscriptionId",
             l.description, l.quantity, l.unit_price::float8 AS "unitPrice", l.fund_id AS "fundId", f.code AS "fundCode"
        FROM acquisition.invoice_line l JOIN acquisition.fund f ON (f.tenant_id, f.id) = (l.tenant_id, l.fund_id)
       WHERE l.invoice_id = ${id} ORDER BY l.line_no`);
  }

  /** Điều nên xem lại, không chặn: đơn đặt của nhà cung cấp khác, quỹ sẽ vượt hoặc đã vượt số phân bổ. */
  private async warnings(tx: Tx, id: string, { vendorId, fiscalYear, status }: Pick<Header, 'vendorId' | 'fiscalYear'> & { status: string }) {
    if (status === 'cancelled') return [];
    const others = await tx.query<{ title: string; vendor: string }>(sql`
      SELECT DISTINCT r.title, v.name AS vendor
        FROM acquisition.invoice_line l JOIN acquisition.request r ON (r.tenant_id, r.id) = (l.tenant_id, l.request_id)
        JOIN acquisition.order_vendor o ON (o.tenant_id, o.order_id) = (r.tenant_id, r.order_id)
        JOIN acquisition.vendor v ON (v.tenant_id, v.id) = (o.tenant_id, o.vendor_id)
       WHERE l.invoice_id = ${id} AND o.vendor_id <> ${vendorId} ORDER BY r.title`);
    const warnings = others.map(({ title, vendor }) => ({ code: 'vendor_mismatch', message: `“${title}” đặt ở ${vendor}, khác nhà cung cấp trên hoá đơn.` }));
    const funds = await spendByFund(tx, fiscalYear);
    const lines = await this.lines(tx, id);
    if (status !== 'open') {
      return [...warnings, ...overspent(funds, lines.map(({ fundId }) => fundId)).map(({ code, over }) => ({ code: 'over_fund', message: `Quỹ ${code} đã dùng vượt ${money(over)}.` }))];
    }
    // Chưa duyệt: cộng thử các dòng, trừ phần giá trị đã nhận mà hoá đơn này sẽ thay thế.
    const extra = await tx.query<{ fundId: string; amount: number }>(sql`
      SELECT "fundId", sum(amount)::float8 AS amount FROM (
        SELECT l.fund_id AS "fundId", l.amount::numeric AS amount FROM acquisition.invoice_line l WHERE l.invoice_id = ${id}
         UNION ALL
        SELECT rf.fund_id, -round(sum(l.quantity) * (SELECT sum(c.quantity * c.unit_price) / sum(c.quantity) FROM acquisition.receipt c
                                                     WHERE (c.tenant_id, c.request_id) = (rf.tenant_id, rf.request_id)))
          FROM acquisition.invoice_line l JOIN acquisition.request_fund rf ON (rf.tenant_id, rf.request_id) = (l.tenant_id, l.request_id)
         WHERE l.invoice_id = ${id} GROUP BY rf.tenant_id, rf.request_id) moved
       GROUP BY "fundId"`);
    const planned = new Map(funds.map((fund) => [fund.id, { ...fund }]));
    for (const { fundId, amount } of extra) {
      for (let at = planned.get(fundId); at; at = at.parentId === null ? undefined : planned.get(at.parentId)) (at as { expended: number }).expended += amount;
    }
    return [...warnings, ...overspent([...planned.values()], lines.map(({ fundId }) => fundId))
      .map(({ code, over }) => ({ code: 'over_fund', message: `Duyệt hoá đơn này thì quỹ ${code} vượt ${money(over)}.` }))];
  }

  @Post()
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.save(null, body ?? {}, user);
  }

  /** Sửa khi còn open. Người sửa thành người nhập, nên không ai tự duyệt nội dung mình vừa viết. */
  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.save(id, body ?? {}, user);
  }

  private async lock(tx: Tx, id: string): Promise<Stored> {
    const [row] = await tx.query<Stored>(sql`
      SELECT id, vendor_id AS "vendorId", invoice_no AS "invoiceNo", invoice_date::text AS "invoiceDate", due_date::text AS "dueDate", fiscal_year AS "fiscalYear",
             extra_amount::float8 AS "extraAmount", total::float8 AS total, status, created_by AS "createdBy"
        FROM acquisition.invoice WHERE id = ${id} FOR UPDATE`);
    if (!row) throw new NotFoundException();
    return row;
  }

  /** Gửi lại đúng hoá đơn vừa nhập (mất mạng, bấm hai lần) thì trả lại bản đã có; khác nội dung thì là trùng số. */
  private async same(tx: Tx, header: Header, lines: readonly Line[], actor: string): Promise<string | null> {
    const [found] = await tx.query<Stored>(sql`
      SELECT id, status, created_by AS "createdBy", vendor_id AS "vendorId", invoice_no AS "invoiceNo", invoice_date::text AS "invoiceDate",
             due_date::text AS "dueDate", fiscal_year AS "fiscalYear", extra_amount::float8 AS "extraAmount", total::float8 AS total
        FROM acquisition.invoice WHERE vendor_id = ${header.vendorId} AND invoice_no = ${header.invoiceNo}`);
    if (!found) return null;
    const { id, status, createdBy, ...stored } = found;
    const before = (await this.lines(tx, id)).map(({ fundCode: _, ...line }) => line);
    // Hai bên cùng thứ tự trường vì parse() và các câu SELECT liệt kê như nhau.
    if (status === 'open' && createdBy === actor && JSON.stringify([stored, before]) === JSON.stringify([header, lines])) return id;
    throw taken();
  }

  private async save(id: string | null, body: Raw, user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const { header, lines } = parse(body);
    return this.db.transaction(async (tx) => {
      const old = id === null ? null : await this.lock(tx, id);
      if (old && old.status !== 'open') throw refuse('wrong_status', 'Chỉ sửa được hoá đơn chưa duyệt. Hoá đơn đã duyệt thì chỉ huỷ được.');
      const requestIds = [...new Set(lines.flatMap(({ requestId }) => requestId ?? []))];
      const requests = await tx.query<{ id: string; status: string }>(sql`
        SELECT id, status FROM acquisition.request WHERE id = ANY (${requestIds}::uuid[]) ORDER BY id FOR UPDATE`);
      for (const year of [...new Set([header.fiscalYear, old?.fiscalYear ?? header.fiscalYear])].sort((x, y) => x - y)) await lockYear(tx, year, 'open');
      // Sau khi khoá: lần gửi thứ hai chờ ở trên thấy hoá đơn của lần đầu, không bị báo hết bản.
      const existing = old ? null : await this.same(tx, header, lines, actor);
      if (existing) return { id: existing, warnings: await this.warnings(tx, existing, { ...header, status: 'open' }) };
      if (header.vendorId !== old?.vendorId) await requireVendor(tx, header.vendorId);
      await this.sourcesExist(tx, lines, requests);
      await this.withinReceived(tx, id, lines);
      const funds = await spendByFund(tx, header.fiscalYear);
      lines.forEach(({ fundId }, index) => requireUsable(funds, fundId, `lines.${index}.fundId`));

      let saved = id;
      if (saved === null) {
        const [row] = await tx.query<{ id: string }>(sql`
          INSERT INTO acquisition.invoice (vendor_id, invoice_no, invoice_date, due_date, fiscal_year, extra_amount, total, created_by)
          VALUES (${header.vendorId}, ${header.invoiceNo}, ${header.invoiceDate}, ${header.dueDate}, ${header.fiscalYear}, ${header.extraAmount}, ${header.total}, ${actor})
          ON CONFLICT (tenant_id, vendor_id, invoice_no) DO NOTHING RETURNING id`);
        if (!row) throw taken();
        saved = row.id;
      } else {
        const [other] = await tx.query(sql`
          SELECT 1 FROM acquisition.invoice WHERE vendor_id = ${header.vendorId} AND invoice_no = ${header.invoiceNo} AND id <> ${saved}`);
        if (other) throw taken();
        await tx.query(sql`
          UPDATE acquisition.invoice
             SET vendor_id = ${header.vendorId}, invoice_no = ${header.invoiceNo}, invoice_date = ${header.invoiceDate}, due_date = ${header.dueDate},
                 fiscal_year = ${header.fiscalYear}, extra_amount = ${header.extraAmount}, total = ${header.total}, created_by = ${actor}
           WHERE id = ${saved} AND status = 'open'`);
        await tx.query(sql`DELETE FROM acquisition.invoice_line WHERE invoice_id = ${saved}`);
      }
      const rows = lines.map((line, index) => ({ ...line, lineNo: index + 1, amount: line.quantity * line.unitPrice }));
      await tx.query(sql`
        INSERT INTO acquisition.invoice_line (invoice_id, line_no, request_id, subscription_id, eresource_subscription_id, description, quantity, unit_price, amount, fund_id)
        SELECT ${saved}::uuid, "lineNo", "requestId", "subscriptionId", "eresourceSubscriptionId", description, quantity, "unitPrice", amount, "fundId"
          FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
            AS x("lineNo" int, "requestId" uuid, "subscriptionId" uuid, "eresourceSubscriptionId" uuid, description text, quantity int, "unitPrice" bigint, amount bigint, "fundId" uuid)`);
      await audit(tx, actor, id === null ? 'acquisition.invoice.create' : 'acquisition.invoice.update', `invoice:${saved}`, {
        ...header, lines: lines.map(({ description: _, ...line }) => line), ...(old && { from: { total: old.total, extraAmount: old.extraAmount, createdBy: old.createdBy } }),
      });
      return { id: saved, warnings: await this.warnings(tx, saved, { ...header, status: 'open' }) };
    });
  }

  private async sourcesExist(tx: Tx, lines: readonly Line[], requests: readonly { id: string; status: string }[]): Promise<void> {
    const pick = (field: 'subscriptionId' | 'eresourceSubscriptionId') => lines.flatMap((line) => line[field] ?? []);
    const known = new Set((await tx.query<{ id: string }>(sql`
      SELECT id FROM serial.subscription WHERE id = ANY (${pick('subscriptionId')}::uuid[])
       UNION ALL SELECT id FROM eresource.subscription WHERE id = ANY (${pick('eresourceSubscriptionId')}::uuid[])`)).map(({ id }) => id));
    for (const [index, line] of lines.entries()) {
      const request = requests.find(({ id }) => id === line.requestId);
      const linked = line.subscriptionId ?? line.eresourceSubscriptionId;
      if ((line.requestId && !request) || (linked && !known.has(linked))) throw invalid({ [`lines.${index}.source`]: 'Không tìm thấy mục này' });
      if (request && !['ordered', 'received'].includes(request.status)) {
        throw refuse('wrong_status', `Dòng ${index + 1}: chỉ lập hoá đơn cho đề nghị đã đặt hoặc đã nhận.`);
      }
    }
  }

  /** Mọi hoá đơn chưa huỷ của một đề nghị cộng lại không quá số bản đã nhận. Dòng đề nghị đã bị khoá ở trên. */
  private async withinReceived(tx: Tx, id: string | null, lines: readonly Line[]): Promise<void> {
    const wanted = new Map<string, number>();
    for (const { requestId, quantity } of lines) if (requestId) wanted.set(requestId, (wanted.get(requestId) ?? 0) + quantity);
    if (!wanted.size) return;
    const rows = await tx.query<{ id: string; left: number }>(sql`
      SELECT r.id, (coalesce((SELECT sum(c.quantity) FROM acquisition.receipt c WHERE (c.tenant_id, c.request_id) = (r.tenant_id, r.id)), 0)
                    - coalesce((SELECT sum(l.quantity) FROM acquisition.invoice_line l JOIN acquisition.invoice i ON (i.tenant_id, i.id) = (l.tenant_id, l.invoice_id)
                                 WHERE (l.tenant_id, l.request_id) = (r.tenant_id, r.id) AND i.status <> 'cancelled' AND i.id IS DISTINCT FROM ${id}::uuid), 0))::int AS left
        FROM acquisition.request r WHERE r.id = ANY (${[...wanted.keys()]}::uuid[])`);
    const errors: Errors = {};
    for (const { id: requestId, left } of rows) {
      if (wanted.get(requestId)! > left) errors[`lines.${lines.findIndex((line) => line.requestId === requestId)}.quantity`] = `Chỉ còn ${left} bản đã nhận mà chưa có hoá đơn`;
    }
    check(errors);
  }

  @Post(':id/approve')
  @HttpCode(200)
  async approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const invoice = await this.lock(tx, id);
      if (invoice.status !== 'open') throw stale();
      if (invoice.createdBy === actor) throw refuse('same_person', 'Người duyệt phải khác người nhập hoá đơn.');
      await lockYear(tx, invoice.fiscalYear, 'open');
      const lines = await this.lines(tx, id);
      const left = invoice.total - invoice.extraAmount - sumOf(lines);
      if (!lines.length || left !== 0) {
        throw refuse('invoice_unbalanced', lines.length
          ? `Hoá đơn chưa khớp: tổng ${money(invoice.total)}, các dòng và phí khác ${money(invoice.total - left)}, ${left > 0 ? 'còn thiếu' : 'thừa'} ${money(Math.abs(left))}.`
          : 'Hoá đơn chưa có dòng nào.', { left });
      }
      const funds = await spendByFund(tx, invoice.fiscalYear);
      lines.forEach(({ fundId }, index) => requireUsable(funds, fundId, `lines.${index}.fundId`));
      const moved = await tx.query(sql`
        UPDATE acquisition.invoice SET status = 'approved', approved_by = ${actor}, approved_at = now() WHERE id = ${id} AND status = 'open' RETURNING id`);
      if (!moved.length) throw stale();
      const { vendorId, total, fiscalYear } = invoice;
      await emit(tx, 'vn.edu.unilib.invoice.approved.v1', `invoices/${id}`, { invoiceId: id, vendorId, total, fiscalYear });
      await audit(tx, actor, 'acquisition.invoice.approve', `invoice:${id}`, { total, fiscalYear });
      return { id, status: 'approved', warnings: await this.warnings(tx, id, { ...invoice, status: 'approved' }) };
    });
  }

  /** Trả tiền không đổi số chi của quỹ, nên năm đã đóng vẫn ghi được. */
  @Post(':id/pay')
  @HttpCode(200)
  async pay(@Param('id', ParseUUIDPipe) id: string, @Body() raw: Raw | undefined, @CurrentUser() user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const errors: Errors = {};
    const paidOn = date(errors, raw ?? {}, 'paidOn', 'Hãy chọn ngày thanh toán');
    const paymentRef = text(errors, raw ?? {}, 'paymentRef', 100, 'Hãy nhập số chứng từ');
    check(errors);
    return this.db.transaction(async (tx) => {
      const { status, createdBy, vendorId, total, fiscalYear } = await this.lock(tx, id);
      if (status !== 'approved') throw stale();
      if (createdBy === actor) throw refuse('same_person', 'Người ghi thanh toán phải khác người nhập hoá đơn.');
      const moved = await tx.query(sql`
        UPDATE acquisition.invoice SET status = 'paid', paid_by = ${actor}, paid_on = ${paidOn}, payment_ref = ${paymentRef} WHERE id = ${id} AND status = 'approved' RETURNING id`);
      if (!moved.length) throw stale();
      await emit(tx, 'vn.edu.unilib.invoice.paid.v1', `invoices/${id}`, { invoiceId: id, vendorId, total, fiscalYear, paidOn: paidOn! });
      await audit(tx, actor, 'acquisition.invoice.pay', `invoice:${id}`, { total, paidOn, paymentRef });
      return { id, status: 'paid' };
    });
  }

  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Body() raw: Raw | undefined, @CurrentUser() user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const errors: Errors = {};
    const note = text(errors, raw ?? {}, 'note', 500);
    check(errors);
    return this.db.transaction(async (tx) => {
      const { status, fiscalYear, total } = await this.lock(tx, id);
      if (status !== 'open' && status !== 'approved') throw stale();
      await lockYear(tx, fiscalYear, 'open');
      const moved = await tx.query(sql`UPDATE acquisition.invoice SET status = 'cancelled' WHERE id = ${id} AND status = ${status} RETURNING id`);
      if (!moved.length) throw stale();
      await audit(tx, actor, 'acquisition.invoice.cancel', `invoice:${id}`, { from: status, total, note });
      return { id, status: 'cancelled' };
    });
  }
}

const stale = () => refuse('wrong_status', 'Hoá đơn này đã được xử lý. Tải lại trang để xem.');
const taken = () => refuse('idempotency_mismatch', 'Số hoá đơn này đã nhập cho nhà cung cấp đó', { fields: { invoiceNo: 'Số hoá đơn này đã nhập cho nhà cung cấp đó' } });
