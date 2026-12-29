import { createHash } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { Cell } from '../analytics/public/report-kit.js';
import { audit } from '../catalog/public.js';
import { type AnnualRow, annualRows, HIDDEN_NOTE } from './annual.js';
import { gather } from './facts.js';
import { evaluate, type Indicator, type Status } from './indicators.js';
import { invalid, type Raw, textOf } from './input.js';
import { effective, listStandards } from './standards.js';
import { xlsx } from './xlsx.js';

/** Nội dung một báo cáo. Bản chốt lưu nguyên văn JSON của đối tượng này; đổi hình dạng thì tăng `format`. */
export interface ReportBody {
  readonly format: 1;
  readonly year: number;
  /** Số tính tới ngày này. */
  readonly until: string;
  readonly takenOn: string;
  readonly indicators: readonly Indicator[];
  readonly annual: readonly AnnualRow[];
}
export interface ClosedReport {
  readonly id: string;
  readonly year: number;
  readonly revision: number;
  readonly sha256: string;
  readonly reason: string | null;
  readonly closedBy: string;
  readonly closedAt: string;
}

export const STATUS: Record<Status, string> = {
  met: 'Đạt', short: 'Chưa đạt', unverified: 'Ngưỡng chưa đối chiếu', no_data: 'Chưa có số liệu', not_applicable: 'Chưa có ngưỡng áp dụng',
};
const PROVISIONAL = { met: 'Tạm tính: từ ngưỡng trở lên', short: 'Tạm tính: dưới ngưỡng' } as const;
export const DISCLAIMER = 'Hệ thống chỉ tính số. Ngưỡng và cách tính chưa được xác minh với văn bản gốc trừ dòng ghi rõ đã xác nhận; người có thẩm quyền kết luận.';

@Injectable()
export class Reports {
  constructor(@Inject(Database) private readonly db: Database) {}

  /** Bản nháp tính lại mỗi lần xem, kèm các bản đã chốt của năm. */
  view(year: number) {
    return this.db.transaction(async (tx) => ({ report: await this.compute(tx, year), closed: await this.closedOf(tx, year) }));
  }

  private async compute(tx: Tx, year: number): Promise<ReportBody> {
    const standards = effective(await listStandards(tx), `${year}-12-31`);
    const facts = await gather(tx, year);
    return { format: 1, year, until: facts.until, takenOn: facts.today, indicators: evaluate(facts, standards), annual: annualRows(facts) };
  }

  private closedOf(tx: Tx, year: number): Promise<ClosedReport[]> {
    return tx.query<ClosedReport & Record<string, unknown>>(sql`
      SELECT r.id, r.year, r.revision, encode(r.sha256, 'hex') AS sha256, r.reason, p.full_name AS "closedBy", r.closed_at AS "closedAt"
        FROM compliance.report r JOIN iam.person p ON (p.tenant_id, p.id) = (r.tenant_id, r.closed_by)
       WHERE r.year = ${year} ORDER BY r.revision DESC`);
  }

  /**
   * Chốt: tính lại rồi lưu ảnh chụp. `revision` là số bản đã chốt mà người bấm đang thấy, để hai người không cùng chốt một lần sửa.
   * Bản đã chốt không sửa được (CSDL chặn); chốt lại là bản mới, phải nêu lý do.
   */
  close(year: number, body: Raw, by: string): Promise<ClosedReport> {
    const reason = textOf(body.reason);
    if (reason && reason.length > 1000) throw invalid({ reason: 'Tối đa 1.000 ký tự' });
    return this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`compliance.report:${tx.tenantId}:${year}`}, 0))`);
      const [last] = await this.closedOf(tx, year);
      const seen = last?.revision ?? 0;
      if (body.revision !== seen) throw new ConflictException({ code: 'conflict', message: 'Người khác vừa chốt báo cáo năm này. Hãy xem bản mới trước.', current: last ?? null });
      if (seen > 0 && !reason) throw invalid({ reason: 'Nêu lý do chốt lại' });
      const snapshot = JSON.stringify(await this.compute(tx, year));
      const hash = createHash('sha256').update(snapshot, 'utf8').digest();
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO compliance.report (year, revision, snapshot, sha256, reason, closed_by)
        VALUES (${year}, ${seen + 1}, ${snapshot}, ${hash}, ${reason}, ${by}) RETURNING id`);
      await audit(tx, by, 'compliance.report.close', row!.id, { year, revision: seen + 1, sha256: hash.toString('hex') });
      return (await this.closedOf(tx, year))[0]!;
    });
  }

  /** Bản đã chốt, đúng nguyên văn lúc chốt; băm lại để người xem biết ảnh chụp chưa bị đổi. */
  closed(id: string): Promise<{ report: ReportBody; closed: ClosedReport }> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ year: number; snapshot: string }>(sql`SELECT year, snapshot FROM compliance.report WHERE id = ${id}`);
      if (!row) throw new NotFoundException();
      const closed = (await this.closedOf(tx, row.year)).find((r) => r.id === id)!;
      if (createHash('sha256').update(row.snapshot, 'utf8').digest('hex') !== closed.sha256) throw new Error(`Ảnh chụp báo cáo ${id} không khớp SHA-256`);
      return { report: JSON.parse(row.snapshot) as ReportBody, closed };
    });
  }

  async export(source: { readonly year: number } | { readonly id: string }): Promise<{ name: string; data: Buffer }> {
    const { report, closed } = 'id' in source ? await this.closed(source.id) : { report: (await this.view(source.year)).report, closed: null };
    const school = await this.db.transaction(schoolName);
    return {
      name: closed ? `bao-cao-thu-vien-${report.year}-ban-${closed.revision}.xlsx` : `bao-cao-thu-vien-${report.year}-nhap.xlsx`,
      data: workbook(school, report, closed),
    };
  }
}

export async function schoolName(tx: Tx): Promise<string> {
  const [row] = await tx.query<{ name: string }>(sql`SELECT name FROM tenancy.my_tenant`);
  return row!.name;
}

export function workbook(school: string, report: ReportBody, closed: ClosedReport | null): Buffer {
  const indicators: Cell[][] = [
    ['Chỉ số', 'Số đo', 'Đơn vị', 'Mức cần đạt', 'Kết quả', 'Tạm tính', 'Ngưỡng', 'Đơn vị ngưỡng', 'Văn bản', 'Điều khoản', 'Áp dụng từ', 'Đối chiếu văn bản gốc', 'Cách tính', 'Nguồn', 'Ghi chú'],
    ...report.indicators.map((i): Cell[] => [
      i.label, i.value ?? 'Chưa có số liệu', i.valueUnit, i.required, STATUS[i.status], i.status === 'unverified' && i.provisional ? PROVISIONAL[i.provisional] : null,
      i.standard?.threshold ?? null, i.thresholdUnit, i.standard?.document ?? null, i.standard?.clause ?? null, i.standard?.appliesFrom ?? null,
      i.standard ? (i.standard.confirmedAt ? `Đã xác nhận ${new Date(i.standard.confirmedAt).toISOString().slice(0, 10)}` : 'Chưa đối chiếu') : null,
      i.detail, i.source, i.notes.join(' '),
    ]),
  ];
  const annual: Cell[][] = [
    ['Phần', 'Nội dung', 'Số liệu', 'Đơn vị', 'Nguồn'],
    ...report.annual.map((r): Cell[] => [r.section, r.label, r.hidden ? HIDDEN_NOTE : r.value ?? 'Chưa có số liệu', r.unit, r.source]),
  ];
  const about: Cell[][] = [
    ['Mục', 'Nội dung'], ['Trường', school], ['Năm', report.year], ['Số tính tới ngày', report.until], ['Lập ngày', report.takenOn],
    ['Tình trạng', closed ? `Đã chốt, bản ${closed.revision}` : 'Nháp, chưa chốt'],
    ...(closed ? [['Người chốt', closed.closedBy], ['Lúc chốt', new Date(closed.closedAt).toISOString()], ['SHA-256 của ảnh chụp', closed.sha256], ['Lý do chốt lại', closed.reason]] as Cell[][] : []),
    ['Lưu ý', DISCLAIMER], ['Lưu ý về báo cáo năm', 'Chưa tìm thấy mẫu chính thức; các cột là đề xuất.'],
  ];
  return xlsx([
    { name: 'Chỉ số', rows: indicators, widths: [34, 14, 22, 12, 24, 28, 10, 28, 30, 24, 12, 24, 48, 44, 60] },
    { name: 'Báo cáo năm (đề xuất)', rows: annual, widths: [20, 42, 22, 12, 60] },
    { name: 'Thông tin', rows: about, widths: [28, 100] },
  ]);
}
