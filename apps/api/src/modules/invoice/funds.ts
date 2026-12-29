import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { type FundSpend, fundPath, spendByFund } from '../acquisition/public/fund-spend.js';
import { audit } from '../catalog/public.js';
import { Features } from '../events/public/features.js';
import { actorOf, check, choice, code, type Errors, FEATURE, integer, invalid, lockYear, MAX_MONEY, money, type Raw, refuse, requireOn, ROLE, text, uuid, yearIn } from './input.js';

const MAX_DEPTH = 3;
const used = ({ committed, expended }: FundSpend) => committed + expended;

/** Quỹ nhận được khoản chi: thuộc năm này, không có quỹ con, và cả nó lẫn mọi quỹ cha đang mở. */
export function requireUsable(funds: readonly FundSpend[], id: string, field: string): void {
  const [fund, ...above] = fundPath(funds, id);
  if (!fund) throw invalid({ [field]: 'Quỹ này không thuộc năm tài chính đang chọn' });
  if (funds.some(({ parentId }) => parentId === id)) throw invalid({ [field]: `Quỹ ${fund.code} có quỹ con, hãy chọn một quỹ con` });
  const stopped = [fund, ...above].find(({ status }) => status !== 'active');
  if (stopped) throw refuse('fund_frozen', `Quỹ ${stopped.code} đang ${stopped.status === 'frozen' ? 'tạm khoá' : 'đóng'}, không nhận khoản mới.`);
}

/** Các quỹ đã dùng quá số phân bổ trên đường từ những quỹ này lên gốc. */
export const overspent = (funds: readonly FundSpend[], ids: readonly string[]) =>
  [...new Set(ids.flatMap((id) => fundPath(funds, id)))].filter((fund) => used(fund) > fund.allocated)
    .map((fund) => ({ code: fund.code, over: used(fund) - fund.allocated }));

/** Quỹ nhiều cấp (docs/dac-ta/serials-bo-sung.md, mục 3.4). */
@Controller('v1/funds')
@Access({ roles: [ROLE] })
export class FundController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
  ) {}

  /** Cây quỹ của một năm. Không chọn năm thì lấy năm đang mở mới nhất, rồi tới năm mới nhất. */
  @Get()
  async list(@Query('year') wanted: unknown) {
    const enabled = await this.features.isOn(FEATURE);
    return this.db.transaction(async (tx) => {
      const years = await tx.query<{ year: number; status: string }>(sql`SELECT year, status FROM acquisition.fiscal_year ORDER BY year DESC`);
      const year = yearIn(wanted) ?? (years.find(({ status }) => status === 'open') ?? years[0])?.year ?? null;
      const units = await tx.query(sql`SELECT code, name->>'vi' AS name, active FROM iam.org_unit ORDER BY position, code`);
      // Đề nghị gán được quỹ: đã duyệt trở đi. Đang dở thì hiện hết, đã nhận xong thì 200 mục mới nhất.
      const requests = await tx.query(sql`
        WITH shown AS (
          SELECT id FROM acquisition.request WHERE status IN ('approved','ordered')
           UNION ALL
          (SELECT id FROM acquisition.request WHERE status = 'received' ORDER BY created_at DESC LIMIT 200))
        SELECT r.id, r.title, r.unit_code AS "unitCode", r.quantity, r.unit_price::float8 AS "unitPrice", r.status, r.year,
               f.id AS "fundId", f.code AS "fundCode", f.fiscal_year AS "fundYear"
          FROM acquisition.request r JOIN shown USING (id)
          LEFT JOIN acquisition.request_fund rf ON (rf.tenant_id, rf.request_id) = (r.tenant_id, r.id)
          LEFT JOIN acquisition.fund f ON (f.tenant_id, f.id) = (rf.tenant_id, rf.fund_id)
         ORDER BY rf.fund_id IS NOT NULL, r.created_at DESC, r.id DESC`);
      return { enabled, year, years, units, requests, funds: year === null ? [] : await spendByFund(tx, year) };
    });
  }

  private fields(body: Raw) {
    const errors: Errors = {};
    const fund = {
      code: code(errors, body),
      name: text(errors, body, 'name', 200, 'Hãy nhập tên quỹ')!,
      parentId: uuid(errors, body, 'parentId'),
      unitCode: text(errors, body, 'unitCode', 30),
      externalCode: text(errors, body, 'externalCode', 50),
      allocated: integer(errors, body, 'allocated', 0, MAX_MONEY, 'Số phân bổ là số đồng nguyên, không âm'),
      status: choice(errors, body, 'status', ['active', 'frozen', 'closed']),
    };
    return { errors, fund };
  }

  /** Kiểm với cây quỹ hiện tại của năm; gọi sau khi đã khoá dòng năm. */
  private async fits(tx: Tx, year: number, id: string | null, fund: ReturnType<FundController['fields']>['fund']): Promise<void> {
    const funds = await spendByFund(tx, year);
    const errors: Errors = {};
    if (funds.some((other) => other.id !== id && other.code === fund.code)) errors.code = `Mã này đã dùng trong năm ${year}`;
    if (fund.unitCode) {
      const [unit] = await tx.query(sql`SELECT 1 FROM iam.org_unit WHERE code = ${fund.unitCode}`);
      if (!unit) errors.unitCode = 'Khoa này không còn trong danh mục';
    }
    const childrenOf = (of: string) => funds.filter(({ parentId }) => parentId === of);
    const height = (of: string): number => 1 + Math.max(0, ...childrenOf(of).map((child) => height(child.id)));
    if (fund.parentId) {
      const path = fundPath(funds, fund.parentId);
      if (!path.length) errors.parentId = 'Quỹ cha phải thuộc cùng năm tài chính';
      else if (path.some((above) => above.id === id)) errors.parentId = 'Quỹ không được nằm dưới chính nó';
      else if (path.length + (id ? height(id) : 1) > MAX_DEPTH) errors.parentId = `Quỹ tối đa ${MAX_DEPTH} cấp`;
    }
    check(errors);
    if (fund.parentId) {
      // Khoá dòng quỹ cha: hai người cùng thêm quỹ con không vượt phần của cha.
      const [parent] = await tx.query<{ code: string; allocated: number; busy: boolean }>(sql`
        SELECT code, allocated::float8 AS allocated,
               EXISTS (SELECT FROM acquisition.request_fund r WHERE (r.tenant_id, r.fund_id) = (f.tenant_id, f.id))
               OR EXISTS (SELECT FROM acquisition.invoice_line l WHERE (l.tenant_id, l.fund_id) = (f.tenant_id, f.id)) AS busy
          FROM acquisition.fund f WHERE id = ${fund.parentId} FOR UPDATE`);
      if (parent!.busy) throw invalid({ parentId: `Quỹ ${parent!.code} đã gán trực tiếp cho đề nghị hay hoá đơn nên không nhận quỹ con` });
      const siblings = childrenOf(fund.parentId).filter((other) => other.id !== id).reduce((sum, { allocated }) => sum + allocated, 0);
      const left = parent!.allocated - siblings;
      if (fund.allocated > left) throw refuse('over_fund', `Vượt quỹ cha ${parent!.code}: cần ${money(fund.allocated)}, quỹ cha còn ${money(left)} chưa chia.`, { left });
    }
    const before = funds.find((other) => other.id === id);
    if (before && fund.allocated < before.allocated) {
      const shared = childrenOf(before.id).reduce((sum, { allocated }) => sum + allocated, 0);
      if (fund.allocated < shared) throw refuse('over_fund', `Các quỹ con đã được chia ${money(shared)}, không giảm xuống ${money(fund.allocated)} được.`, { left: 0 });
      if (fund.allocated < used(before)) throw refuse('over_fund', `Quỹ đã cam kết và chi ${money(used(before))}, không giảm xuống ${money(fund.allocated)} được.`, { left: 0 });
    }
  }

  @Post()
  async create(@Body() raw: Raw | undefined, @CurrentUser() user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const { errors, fund } = this.fields(raw ?? {});
    const year = integer(errors, raw ?? {}, 'fiscalYear', 2000, 2200, 'Hãy chọn năm tài chính');
    check(errors);
    return this.db.transaction(async (tx) => {
      await lockYear(tx, year, 'writable');
      await this.fits(tx, year, null, fund);
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO acquisition.fund (fiscal_year, code, name, parent_id, unit_code, external_code, allocated, status)
        VALUES (${year}, ${fund.code}, ${fund.name}, ${fund.parentId}, ${fund.unitCode}, ${fund.externalCode}, ${fund.allocated}, ${fund.status}) RETURNING id`);
      await audit(tx, actor, 'acquisition.fund.create', `fund:${row!.id}`, { year, ...fund });
      return { id: row!.id };
    });
  }

  @Put(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() raw: Raw | undefined, @CurrentUser() user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const { errors, fund } = this.fields(raw ?? {});
    check(errors);
    return this.db.transaction(async (tx) => {
      const [now] = await tx.query<{ year: number }>(sql`SELECT fiscal_year AS year FROM acquisition.fund WHERE id = ${id}`);
      if (!now) throw new NotFoundException();
      await lockYear(tx, now.year, 'writable');
      await this.fits(tx, now.year, id, fund);
      await tx.query(sql`
        UPDATE acquisition.fund SET code = ${fund.code}, name = ${fund.name}, parent_id = ${fund.parentId}, unit_code = ${fund.unitCode},
               external_code = ${fund.externalCode}, allocated = ${fund.allocated}, status = ${fund.status} WHERE id = ${id}`);
      await audit(tx, actor, 'acquisition.fund.update', `fund:${id}`, { year: now.year, ...fund });
      return { id };
    });
  }

  /** Sao cấu trúc quỹ và số phân bổ sang năm khác để sửa tay; không chuyển số dư. Năm đích chưa khai thì khai luôn. */
  @Post('rollover')
  @HttpCode(200)
  async rollover(@Body() raw: Raw | undefined, @CurrentUser() user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const errors: Errors = {};
    const from = integer(errors, raw ?? {}, 'fromYear', 2000, 2200, 'Hãy chọn năm nguồn');
    const to = integer(errors, raw ?? {}, 'toYear', 2000, 2200, 'Hãy chọn năm đích');
    if (to <= from) errors.toYear ??= 'Năm đích phải sau năm nguồn';
    check(errors);
    return this.db.transaction(async (tx) => {
      const made = await tx.query(sql`
        INSERT INTO acquisition.fiscal_year (year, starts_on, ends_on)
        SELECT ${to}, starts_on + make_interval(years => ${to - from}), ends_on + make_interval(years => ${to - from})
          FROM acquisition.fiscal_year WHERE year = ${from} ON CONFLICT DO NOTHING RETURNING year`);
      if (made.length) await audit(tx, actor, 'acquisition.fiscal_year.create', `fiscal_year:${to}`, { rolloverFrom: from });
      const [source] = await tx.query(sql`SELECT 1 FROM acquisition.fiscal_year WHERE year = ${from} FOR NO KEY UPDATE`);
      if (!source) throw invalid({ fromYear: `Chưa khai năm tài chính ${from}` });
      await lockYear(tx, to, 'writable');
      const [taken] = await tx.query(sql`SELECT 1 FROM acquisition.fund WHERE fiscal_year = ${to} LIMIT 1`);
      if (taken) throw refuse('wrong_status', `Năm ${to} đã có quỹ, không sao chép đè lên được.`);
      let copied = 0;
      // Từng cấp một, cha trước con sau; mã quỹ là khoá nối giữa hai năm.
      for (let level = 0; level < MAX_DEPTH; level++) {
        const rows = await tx.query(sql`
          INSERT INTO acquisition.fund (fiscal_year, code, name, parent_id, unit_code, external_code, allocated, status)
          SELECT ${to}, f.code, f.name, n.id, f.unit_code, f.external_code, f.allocated, f.status
            FROM acquisition.fund f
            LEFT JOIN acquisition.fund p ON (p.tenant_id, p.id) = (f.tenant_id, f.parent_id)
            LEFT JOIN acquisition.fund n ON (n.tenant_id, n.fiscal_year, n.code) = (f.tenant_id, ${to}, p.code)
           WHERE f.fiscal_year = ${from} AND (f.parent_id IS NULL) = (${level} = 0) AND (f.parent_id IS NULL OR n.id IS NOT NULL)
             AND NOT EXISTS (SELECT FROM acquisition.fund d WHERE (d.tenant_id, d.fiscal_year, d.code) = (f.tenant_id, ${to}, f.code))
          RETURNING id`);
        copied += rows.length;
      }
      if (!copied) throw refuse('wrong_status', `Năm ${from} chưa có quỹ nào để sao chép.`);
      await audit(tx, actor, 'acquisition.fund.rollover', `fiscal_year:${to}`, { from, funds: copied });
      return { year: to, funds: copied };
    });
  }
}

/** Gán quỹ cho đề nghị đã duyệt. Đường dẫn nằm dưới /v1/acquisitions vì đó là nơi của đề nghị. */
@Controller('v1/acquisitions/requests')
@Access({ roles: [ROLE] })
export class RequestFundController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
  ) {}

  /** `{fundId}`; null là bỏ gán. */
  @Put(':id/fund')
  async assign(@Param('id', ParseUUIDPipe) id: string, @Body() raw: Raw | undefined, @CurrentUser() user: Principal) {
    await requireOn(this.features);
    const actor = actorOf(user);
    const errors: Errors = {};
    const fundId = uuid(errors, raw ?? {}, 'fundId', raw?.fundId === null ? undefined : 'Hãy chọn quỹ');
    check(errors);
    return this.db.transaction(async (tx) => {
      const [request] = await tx.query<{ status: string }>(sql`SELECT status FROM acquisition.request WHERE id = ${id} FOR UPDATE`);
      if (!request) throw new NotFoundException();
      if (!['approved', 'ordered', 'received'].includes(request.status)) throw refuse('wrong_status', 'Chỉ gán quỹ cho đề nghị đã duyệt.');
      const fundYear = async (of: string) => (await tx.query<{ year: number }>(sql`SELECT fiscal_year AS year FROM acquisition.fund WHERE id = ${of}`))[0]?.year;
      const [old] = await tx.query<{ fundId: string }>(sql`SELECT fund_id AS "fundId" FROM acquisition.request_fund WHERE request_id = ${id}`);
      const year = fundId ? await fundYear(fundId) : undefined;
      if (fundId && year === undefined) throw invalid({ fundId: 'Không tìm thấy quỹ này' });
      // Bỏ khỏi quỹ cũ cũng là đổi số của năm cũ, nên năm đó cũng phải đang mở. Khoá theo thứ tự năm để không kẹt nhau.
      const years = [...new Set([year, old && (await fundYear(old.fundId))])].filter((y) => y !== undefined).sort((x, y) => x - y);
      for (const each of years) await lockYear(tx, each, 'open');
      if (!fundId) {
        await tx.query(sql`DELETE FROM acquisition.request_fund WHERE request_id = ${id}`);
      } else {
        const before = await spendByFund(tx, year!);
        requireUsable(before, fundId, 'fundId');
        await tx.query(sql`
          INSERT INTO acquisition.request_fund (request_id, fund_id, assigned_by) VALUES (${id}, ${fundId}, ${actor})
          ON CONFLICT (tenant_id, request_id) DO UPDATE SET fund_id = EXCLUDED.fund_id, assigned_by = EXCLUDED.assigned_by, assigned_at = now()`);
        // Tính lại sau khi gán, bằng đúng công thức của báo cáo; vượt ở quỹ nào trên đường lên gốc thì hoàn tác.
        const after = await spendByFund(tx, year!);
        const over = fundPath(after, fundId).find((fund) => used(fund) > fund.allocated);
        if (over) {
          const was = before.find((fund) => fund.id === over.id)!;
          const left = was.allocated - used(was);
          throw refuse('over_fund', `Vượt quỹ ${over.code}: cần ${money(used(over) - used(was))}, quỹ còn ${money(left)}.`, { left });
        }
      }
      await audit(tx, actor, 'acquisition.request.fund', `request:${id}`, { fundId, from: old?.fundId ?? null });
      return { id, fundId };
    });
  }
}
