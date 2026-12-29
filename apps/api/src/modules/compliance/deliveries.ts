import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { today } from '../access/public.js';
import { bulkDir } from '../bulk-transfer/public/dir.js';
import { audit } from '../catalog/public.js';
import { CatalogMarc } from '../catalog/public/marc.js';
import { KINDS, type PackageRecord, readPackageRecords } from '../catalog/public/saf.js';
import { invalid, isDay, type Raw, stale, textOf } from './input.js';
import { buildPackage, type FulltextFile } from './package.js';
import { schoolName } from './reports.js';
import { exposureOf } from './restrictions.js';

export const MAX_RECORDS = 5_000;
const PAGE = 50;

export type ItemStatus = 'included' | 'invalid' | 'excluded';
interface Assessed {
  readonly id: string;
  readonly status: ItemStatus;
  /** Mã lý do: missing_title, missing_year, missing_author, missing_language, not_public, in_review, closed, restricted. */
  readonly problems: readonly string[];
  readonly sendable: readonly string[];
  readonly record: PackageRecord;
}
export interface Delivery {
  readonly id: string;
  readonly name: string;
  readonly kinds: readonly string[];
  readonly from: string;
  readonly to: string;
  readonly state: 'building' | 'ready' | 'sent' | 'confirmed' | 'failed';
  readonly error: string | null;
  readonly counts: Readonly<Record<ItemStatus | 'fulltext', number>>;
  /** Lựa chọn toàn văn đã đổi từ lần chép trước: phải chép lại rồi mới tải gói. */
  readonly needsBuild: boolean;
  /** Thư mục toàn văn trên máy worker, cho người vận hành máy chủ lấy. */
  readonly fulltextDir: string | null;
  readonly packageSha256: string | null;
  readonly sentAt: string | null;
  readonly receiptNo: string | null;
  readonly confirmedOn: string | null;
  readonly createdAt: string;
  readonly version: number;
}

/**
 * Xét lại từng biểu ghi theo dữ liệu lúc này. Bài đang có phần hạn chế thì `excluded`, và không nơi nào ngoài hàm này được đọc nhan đề
 * của nó cho màn hình hay gói.
 */
export async function assess(tx: Tx, ids: readonly string[]): Promise<Assessed[]> {
  const exposure = await exposureOf(tx, ids);
  return (await readPackageRecords(tx, ids)).map((record) => {
    const { restrictions, sendable } = exposure.get(record.id)!;
    const { title, publishedYear, language, contributors, kind } = record.form;
    const missing = [
      ...(title?.trim() ? [] : ['missing_title']), ...(publishedYear ? [] : ['missing_year']),
      ...(language?.trim() ? [] : ['missing_language']), ...(kind === 'thesis' && !contributors.length ? ['missing_author'] : []),
    ];
    return {
      id: record.id, record, status: restrictions.length ? 'excluded' : missing.length ? 'invalid' : 'included',
      problems: restrictions.length ? restrictions : missing, sendable: kind === 'thesis' && !restrictions.length && !missing.length ? sendable : [],
    };
  });
}

export async function readDeliveries(tx: Tx, id: string | null): Promise<Delivery[]> {
  return tx.query<Delivery & Record<string, unknown>>(sql`
    SELECT d.id, d.name, d.kinds, d.published_from::text AS "from", d.published_to::text AS "to", d.state, d.error,
           (SELECT jsonb_build_object('included', count(*) FILTER (WHERE i.status = 'included'), 'invalid', count(*) FILTER (WHERE i.status = 'invalid'),
                                      'excluded', count(*) FILTER (WHERE i.status = 'excluded'), 'fulltext', count(i.fulltext_basis))
              FROM compliance.delivery_item i WHERE (i.tenant_id, i.delivery_id) = (d.tenant_id, d.id)) AS counts,
           d.fulltext_built_at IS NULL AND (d.dest_path IS NOT NULL OR EXISTS (
             SELECT FROM compliance.delivery_item i WHERE (i.tenant_id, i.delivery_id) = (d.tenant_id, d.id) AND i.fulltext_basis IS NOT NULL)) AS "needsBuild",
           d.dest_path AS "fulltextDir", encode(d.package_sha256, 'hex') AS "packageSha256", d.sent_at AS "sentAt", d.receipt_no AS "receiptNo",
           d.confirmed_on::text AS "confirmedOn", d.created_at AS "createdAt", d.version
      FROM compliance.delivery d WHERE ${id}::uuid IS NULL OR d.id = ${id}::uuid ORDER BY d.created_at DESC, d.id LIMIT 200`);
}

/** Khoá dòng tới hết giao dịch rồi đọc. */
export async function lockDelivery(tx: Tx, id: string): Promise<Delivery> {
  await tx.query(sql`SELECT 1 FROM compliance.delivery WHERE id = ${id} FOR UPDATE`);
  const [delivery] = await readDeliveries(tx, id);
  if (!delivery) throw new NotFoundException();
  return delivery;
}

/**
 * Ghi lại trạng thái từng biểu ghi theo dữ liệu lúc này. Biểu ghi vừa bị hạn chế thì rời gói và mất luôn lựa chọn toàn văn; khi đó thư
 * mục toàn văn đã chép không còn đúng nên phải chép lại. Trả về true nếu lựa chọn toàn văn bị đổi.
 */
export async function refreshItems(tx: Tx, id: string): Promise<{ items: Assessed[]; fulltextChanged: boolean }> {
  const rows = await tx.query<{ id: string; fulltext: boolean }>(sql`
    SELECT instance_id AS id, fulltext_basis IS NOT NULL AS fulltext FROM compliance.delivery_item WHERE delivery_id = ${id} ORDER BY instance_id`);
  const items = await assess(tx, rows.map((row) => row.id));
  const chosen = new Set(rows.filter(({ fulltext }) => fulltext).map((row) => row.id));
  const dropped = items.filter((item) => chosen.has(item.id) && !item.sendable.length).map((item) => item.id);
  await tx.query(sql`
    UPDATE compliance.delivery_item i
       SET status = x.status, problems = ARRAY(SELECT jsonb_array_elements_text(x.problems)),
           fulltext_basis = CASE WHEN i.instance_id = ANY (${dropped}::uuid[]) THEN NULL ELSE i.fulltext_basis END,
           approved_by = CASE WHEN i.instance_id = ANY (${dropped}::uuid[]) THEN NULL ELSE i.approved_by END,
           fulltext_files = CASE WHEN i.instance_id = ANY (${dropped}::uuid[]) THEN NULL ELSE i.fulltext_files END
      FROM jsonb_to_recordset(${JSON.stringify(items.map(({ id, status, problems }) => ({ id, status, problems })))}::jsonb) AS x(id uuid, status text, problems jsonb)
     WHERE i.delivery_id = ${id} AND i.instance_id = x.id`);
  if (dropped.length) await tx.query(sql`UPDATE compliance.delivery SET fulltext_built_at = NULL, version = version + 1 WHERE id = ${id}`);
  return { items, fulltextChanged: dropped.length > 0 };
}

const wrongState = (message: string) => new ConflictException({ code: 'wrong_state', message });

/** Đợt gửi Thư viện Quốc gia (docs/dac-ta/phap-ly-vn.md, mục 3.8). Hệ thống chỉ dựng gói và ghi nhận; không tự gửi gì ra ngoài. */
@Injectable()
export class Deliveries {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(CatalogMarc) private readonly marc: CatalogMarc,
  ) {}

  list() {
    return this.db.transaction(async (tx) => ({ deliveries: await readDeliveries(tx, null) }));
  }

  private parse(body: Raw) {
    const fields: Record<string, string> = {};
    const kinds = body.kinds;
    if (!Array.isArray(kinds) || !kinds.length || !kinds.every((kind) => (KINDS as readonly unknown[]).includes(kind))) fields.kinds = 'Chọn ít nhất một loại tài liệu';
    if (!isDay(body.from)) fields.from = 'Chọn ngày bắt đầu';
    if (!isDay(body.to)) fields.to = 'Chọn ngày kết thúc';
    else if (isDay(body.from) && body.to < body.from) fields.to = 'Ngày kết thúc phải từ ngày bắt đầu trở đi';
    if (Object.keys(fields).length) throw invalid(fields);
    return { kinds: [...new Set(kinds as string[])], from: body.from as string, to: body.to as string };
  }

  private async candidates(tx: Tx, { kinds, from, to }: { kinds: string[]; from: string; to: string }): Promise<Assessed[]> {
    const ids = (await tx.query<{ id: string }>(sql`
      SELECT id FROM catalog.instance
       WHERE kind = ANY (${kinds}::text[]) AND first_public_at >= ${from}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
         AND first_public_at < (${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' ORDER BY id LIMIT ${MAX_RECORDS + 1}`)).map(({ id }) => id);
    if (ids.length > MAX_RECORDS) throw invalid({ to: `Khoảng này có hơn ${MAX_RECORDS.toLocaleString('vi-VN')} biểu ghi. Hãy chia thành nhiều đợt.` });
    return assess(tx, ids);
  }

  /** Đếm thử trước khi lập, không ghi gì. */
  preview(body: Raw) {
    const wanted = this.parse(body);
    return this.db.transaction(async (tx) => {
      const counts = { included: 0, invalid: 0, excluded: 0 };
      for (const { status } of await this.candidates(tx, wanted)) counts[status]++;
      return counts;
    });
  }

  create(body: Raw, by: string): Promise<Delivery> {
    const wanted = this.parse(body);
    const name = textOf(body.name);
    if (!name || name.length > 200) throw invalid({ name: 'Đặt tên đợt gửi, tối đa 200 ký tự' });
    return this.db.transaction(async (tx) => {
      const items = await this.candidates(tx, wanted);
      if (!items.some(({ status }) => status === 'included')) throw invalid({ to: 'Không có biểu ghi nào đủ điều kiện trong khoảng này' });
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO compliance.delivery (name, kinds, published_from, published_to, created_by)
        VALUES (${name}, ${wanted.kinds}::text[], ${wanted.from}::date, ${wanted.to}::date, ${by}) RETURNING id`);
      await tx.query(sql`
        INSERT INTO compliance.delivery_item (delivery_id, instance_id, status, problems)
        SELECT ${row!.id}::uuid, x.id, x.status, ARRAY(SELECT jsonb_array_elements_text(x.problems))
          FROM jsonb_to_recordset(${JSON.stringify(items.map(({ id, status, problems }) => ({ id, status, problems })))}::jsonb) AS x(id uuid, status text, problems jsonb)`);
      const [delivery] = await readDeliveries(tx, row!.id);
      await audit(tx, by, 'compliance.delivery.create', row!.id, { kinds: wanted.kinds, from: wanted.from, to: wanted.to, ...delivery!.counts });
      return delivery!;
    });
  }

  /** Chi tiết và một trang biểu ghi. Biểu ghi bị loại vì hạn chế không kèm nhan đề: người lập gói không cần biết nó là gì. */
  get(id: string, query: Raw) {
    const status = (['included', 'invalid', 'excluded'] as const).find((s) => s === query.status) ?? null;
    const page = Math.min(1_000, Math.max(1, Math.trunc(Number(query.page)) || 1));
    return this.db.transaction(async (tx) => {
      const [delivery] = await readDeliveries(tx, id);
      if (!delivery) throw new NotFoundException();
      const rows = await tx.query<{ id: string; status: ItemStatus; problems: string[]; basis: string | null; total: number }>(sql`
        SELECT instance_id AS id, status, problems, fulltext_basis AS basis, count(*) OVER ()::int AS total FROM compliance.delivery_item
         WHERE delivery_id = ${id} AND (${status}::text IS NULL OR status = ${status}) ORDER BY status = 'included', instance_id LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`);
      const now = new Map((await assess(tx, rows.map((row) => row.id))).map((item) => [item.id, item]));
      return {
        delivery, page, pageSize: PAGE, total: rows[0]?.total ?? 0, workerDirReady: bulkDir() !== null,
        items: rows.map(({ total: _, ...row }) => {
          const { record, status: current, sendable } = now.get(row.id)!;
          const shown = current !== 'excluded' && row.status !== 'excluded';
          return {
            ...row, title: shown ? record.form.title : null, authors: shown ? record.form.contributors.map(({ name }) => name) : [],
            year: shown ? record.form.publishedYear : null, kind: record.form.kind, canSendFulltext: sendable.length > 0,
          };
        }),
      };
    });
  }

  /** Chọn (kèm căn cứ) hoặc bỏ chọn gửi toàn văn MỘT luận án. */
  fulltext(id: string, instanceId: string, body: Raw, by: string): Promise<Delivery> {
    const basis = body.basis === null ? null : textOf(body.basis);
    if (body.basis !== null && (!basis || basis.length < 10 || basis.length > 1000)) throw invalid({ basis: 'Ghi căn cứ gửi toàn văn cuốn này, từ 10 đến 1.000 ký tự' });
    return this.db.transaction(async (tx) => {
      const delivery = await lockDelivery(tx, id);
      if (delivery.version !== body.version) throw stale(delivery);
      if (delivery.state !== 'ready' && delivery.state !== 'failed') throw wrongState(delivery.state === 'building' ? 'Đang chép toàn văn. Hãy chờ xong rồi đổi.' : 'Đợt này đã gửi, không đổi được nữa.');
      const [item] = await assess(tx, [instanceId]);
      const [listed] = await tx.query(sql`SELECT 1 FROM compliance.delivery_item WHERE delivery_id = ${id} AND instance_id = ${instanceId}`);
      if (!item || !listed) throw new NotFoundException();
      if (basis !== null && !item.sendable.length) throw invalid({ basis: 'Chỉ gửi được toàn văn luận văn, luận án có tệp và không có tệp nào đang bị hạn chế' });
      await tx.query(sql`
        UPDATE compliance.delivery_item SET fulltext_basis = ${basis}, approved_by = CASE WHEN ${basis}::text IS NULL THEN NULL ELSE ${by}::uuid END, fulltext_files = NULL,
               status = ${item.status}, problems = ${item.problems}::text[]
         WHERE delivery_id = ${id} AND instance_id = ${instanceId}`);
      await tx.query(sql`UPDATE compliance.delivery SET fulltext_built_at = NULL, state = 'ready', error = NULL, version = version + 1 WHERE id = ${id}`);
      await audit(tx, by, basis === null ? 'compliance.delivery.fulltext_removed' : 'compliance.delivery.fulltext_chosen', id, { instance: instanceId });
      return (await readDeliveries(tx, id))[0]!;
    });
  }

  /** Giao worker chép toàn văn đã chọn ra thư mục riêng. API không có khoá đọc bản gốc. */
  build(id: string, body: Raw, by: string): Promise<Delivery> {
    return this.db.transaction(async (tx) => {
      const delivery = await lockDelivery(tx, id);
      if (delivery.version !== body.version) throw stale(delivery);
      if (delivery.state !== 'ready' && delivery.state !== 'failed') throw wrongState('Đợt này đang chép hoặc đã gửi.');
      if (!delivery.needsBuild) throw wrongState('Không có thay đổi nào về toàn văn cần chép.');
      await tx.query(sql`UPDATE compliance.delivery SET state = 'building', error = NULL, attempts = 0, lease_until = NULL, version = version + 1 WHERE id = ${id}`);
      await audit(tx, by, 'compliance.delivery.build', id, { fulltext: delivery.counts.fulltext });
      return (await readDeliveries(tx, id))[0]!;
    });
  }

  private async make(tx: Tx, delivery: Delivery, items: readonly Assessed[]) {
    const included = items.filter(({ status }) => status === 'included');
    const marc = await this.marc.of(tx, included.map((item) => item.id));
    const files = new Map((await tx.query<{ id: string; files: FulltextFile[] }>(sql`
      SELECT instance_id AS id, fulltext_files AS files FROM compliance.delivery_item WHERE delivery_id = ${delivery.id} AND fulltext_files IS NOT NULL`)).map((row) => [row.id, row.files]));
    return buildPackage({
      id: delivery.id, name: delivery.name, school: await schoolName(tx), createdAt: new Date(delivery.createdAt).toISOString(),
      records: included.map(({ id, record }) => ({ record, marc: marc.get(id)!, fulltext: files.get(id) ?? [] })),
    });
  }

  /**
   * Tải gói. Trước khi gửi: xét lại hạn chế rồi dựng mới. Đã gửi rồi: chỉ trả khi dựng lại ra đúng gói đã gửi; và biểu ghi vừa bị hạn chế
   * thì cũng không ra nữa vì gói sẽ khác.
   */
  async package(id: string, by: string): Promise<{ name: string; data: Buffer }> {
    const result = await this.db.transaction(async (tx) => {
      const delivery = await lockDelivery(tx, id);
      const sent = delivery.state === 'sent' || delivery.state === 'confirmed';
      if (sent) {
        const ids = (await tx.query<{ id: string }>(sql`SELECT instance_id AS id FROM compliance.delivery_item WHERE delivery_id = ${id} AND status = 'included'`)).map((row) => row.id);
        const made = await this.make(tx, delivery, await assess(tx, ids));
        if (made.sha256 !== delivery.packageSha256) throw wrongState('Dữ liệu đã đổi từ khi gửi nên không dựng lại được đúng gói cũ. Hãy dùng tệp đã tải lúc gửi.');
        await audit(tx, by, 'compliance.delivery.download', id, { sha256: made.sha256 });
        return made.data;
      }
      const { items, fulltextChanged } = await refreshItems(tx, id);
      // Không ném lỗi trong giao dịch: phần vừa xét lại phải được ghi.
      if (delivery.state === 'building') return 'Đang chép toàn văn. Hãy chờ xong rồi tải gói.';
      if (delivery.needsBuild || fulltextChanged) return 'Lựa chọn toàn văn đã đổi, hoặc có tài liệu vừa bị hạn chế. Hãy chép lại toàn văn rồi tải gói.';
      if (!items.some(({ status }) => status === 'included')) return 'Không còn biểu ghi nào đủ điều kiện trong đợt này.';
      const made = await this.make(tx, delivery, items);
      if (made.sha256 !== delivery.packageSha256) {
        await tx.query(sql`UPDATE compliance.delivery SET package_sha256 = ${Buffer.from(made.sha256, 'hex')}, version = version + 1 WHERE id = ${id}`);
      }
      await audit(tx, by, 'compliance.delivery.download', id, { sha256: made.sha256, records: items.filter(({ status }) => status === 'included').length });
      return made.data;
    });
    if (typeof result === 'string') throw wrongState(result);
    return { name: `goi-thu-vien-quoc-gia-${id.slice(-12)}.zip`, data: result };
  }

  /** Ghi nhận người phụ trách đã tự gửi gói vừa tải. Gói phải còn đúng như lúc tải. */
  async sent(id: string, body: Raw, by: string): Promise<Delivery> {
    const result = await this.db.transaction(async (tx) => {
      const delivery = await lockDelivery(tx, id);
      if (delivery.version !== body.version) throw stale(delivery);
      if (delivery.state !== 'ready' || !delivery.packageSha256) return 'Hãy tải gói về trước, rồi mới ghi nhận đã gửi.';
      const { items, fulltextChanged } = await refreshItems(tx, id);
      if (delivery.needsBuild || fulltextChanged || (await this.make(tx, delivery, items)).sha256 !== delivery.packageSha256) {
        return 'Dữ liệu đã đổi từ lần tải gần nhất. Hãy tải lại gói, kiểm tra, rồi gửi gói mới.';
      }
      await tx.query(sql`UPDATE compliance.delivery SET state = 'sent', sent_at = now(), sent_by = ${by}, version = version + 1 WHERE id = ${id}`);
      await audit(tx, by, 'compliance.delivery.sent', id, { sha256: delivery.packageSha256 });
      return (await readDeliveries(tx, id))[0]!;
    });
    if (typeof result === 'string') throw wrongState(result);
    return result;
  }

  confirm(id: string, body: Raw, by: string): Promise<Delivery> {
    const receipt = textOf(body.receiptNo);
    const fields: Record<string, string> = {};
    if (!receipt || receipt.length > 200) fields.receiptNo = 'Nhập số biên nhận, tối đa 200 ký tự';
    if (!isDay(body.confirmedOn) || body.confirmedOn > today()) fields.confirmedOn = 'Chọn ngày trên biên nhận, không sau hôm nay';
    if (Object.keys(fields).length) throw invalid(fields);
    return this.db.transaction(async (tx) => {
      const delivery = await lockDelivery(tx, id);
      if (delivery.version !== body.version) throw stale(delivery);
      if (delivery.state !== 'sent') throw wrongState('Chỉ ghi biên nhận cho đợt đã gửi và chưa có biên nhận.');
      await tx.query(sql`
        UPDATE compliance.delivery SET state = 'confirmed', receipt_no = ${receipt}, confirmed_on = ${body.confirmedOn as string}::date, version = version + 1 WHERE id = ${id}`);
      await audit(tx, by, 'compliance.delivery.confirmed', id, { on: body.confirmedOn });
      return (await readDeliveries(tx, id))[0]!;
    });
  }
}
