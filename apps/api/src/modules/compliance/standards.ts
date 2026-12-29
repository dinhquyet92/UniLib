import { NotFoundException } from '@nestjs/common';
import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from '../catalog/public.js';
import { invalid, isDay, type Raw, stale, textOf } from './input.js';

export const INDICATOR_KEYS = [
  'textbook_copies', 'reference_copies', 'digitised', 'internal_digital', 'seats', 'seat_area', 'reading_area', 'closed_stack', 'open_stack', 'usage',
] as const;
export type IndicatorKey = (typeof INDICATOR_KEYS)[number];

interface Definition {
  readonly label: string;
  /** Đơn vị của ngưỡng. */
  readonly unit: string;
  readonly document: string;
  readonly clause: string;
  readonly threshold: number;
  readonly appliesFrom: string;
}
const TT14 = { document: 'Thông tư 14/2023/TT-BGDĐT', appliesFrom: '2023-09-01' };

/**
 * Giá trị nạp sẵn theo docs/dac-ta/phap-ly-vn.md, mục 3.7. CHƯA XÁC MINH: văn bản được đọc qua trang tổng hợp, chưa đối chiếu nguyên văn,
 * chưa biết còn hiệu lực cuối 2026 hay không. Vì vậy mọi dòng nạp sẵn đều chưa có người xác nhận; trường sửa được từng dòng.
 */
export const DEFINITIONS: Readonly<Record<IndicatorKey, Definition>> = {
  textbook_copies: { ...TT14, label: 'Bản mỗi tên giáo trình', unit: 'bản trên 1.000 người học', clause: 'Điều 4 khoản 2 điểm b', threshold: 50 },
  reference_copies: { ...TT14, label: 'Bản mỗi tên tài liệu tham khảo', unit: 'bản trên 1.000 người học', clause: 'Điều 4 khoản 2 điểm c', threshold: 20 },
  digitised: { ...TT14, label: 'Tài liệu đã số hoá', unit: '% định mức bản', clause: 'Điều 4 khoản 2 điểm d', threshold: 50 },
  internal_digital: { ...TT14, label: 'Tài liệu nội sinh đã số hoá', unit: '%', clause: 'Điều 4 khoản 2 điểm d', threshold: 100 },
  seats: { ...TT14, label: 'Chỗ ngồi trên người học', unit: '% người học', clause: 'Điều 5 khoản 3 điểm a', threshold: 5 },
  seat_area: { ...TT14, label: 'Diện tích mỗi chỗ ngồi', unit: 'm² mỗi chỗ', clause: 'Điều 5 khoản 3 điểm a', threshold: 2.4 },
  reading_area: { ...TT14, label: 'Tổng diện tích phòng đọc', unit: 'm²', clause: 'Điều 5 khoản 3 điểm a', threshold: 200 },
  closed_stack: { ...TT14, label: 'Diện tích kho đóng', unit: 'm² trên 1.000 bản', clause: 'Điều 5 khoản 4 điểm b', threshold: 2.5 },
  open_stack: { ...TT14, label: 'Diện tích kho mở', unit: 'm² trên 1.000 bản', clause: 'Điều 5 khoản 4 điểm b', threshold: 4.5 },
  usage: { label: 'Lượt sử dụng học liệu', unit: 'lượt mỗi người học mỗi năm', document: 'Thông tư 83/2026/TT-BGDĐT', clause: 'Tiêu chí 3.3', threshold: 10, appliesFrom: '2026-11-15' },
};

export interface Standard {
  readonly id: string;
  readonly indicator: IndicatorKey;
  readonly document: string;
  readonly clause: string;
  readonly threshold: number;
  readonly appliesFrom: string;
  /** null: chưa ai đối chiếu với văn bản gốc. */
  readonly confirmedAt: string | null;
  readonly confirmedBy: string | null;
  readonly confirmedById: string | null;
  readonly version: number;
}

/** Nạp sẵn giá trị đề xuất, một lần cho mỗi trường. Chỉ số đã có dòng nào rồi thì không thêm. */
async function seed(tx: Tx): Promise<void> {
  const rows = INDICATOR_KEYS.map((key) => ({ key, ...DEFINITIONS[key] }));
  await tx.query(sql`
    INSERT INTO compliance.standard (indicator, document, clause, threshold, applies_from)
    SELECT x.* FROM unnest(${rows.map((r) => r.key)}::text[], ${rows.map((r) => r.document)}::text[], ${rows.map((r) => r.clause)}::text[],
                           ${rows.map((r) => r.threshold)}::numeric[], ${rows.map((r) => r.appliesFrom)}::date[]) AS x(indicator, document, clause, threshold, applies_from)
     WHERE NOT EXISTS (SELECT FROM compliance.standard s WHERE s.indicator = x.indicator)
    ON CONFLICT DO NOTHING`);
}

export async function listStandards(tx: Tx): Promise<Standard[]> {
  await seed(tx);
  const rows = await tx.query<Standard & Record<string, unknown>>(sql`
    SELECT s.id, s.indicator, s.document, s.clause, s.threshold::float8 AS threshold, s.applies_from::text AS "appliesFrom",
           s.confirmed_at AS "confirmedAt", p.full_name AS "confirmedBy", s.confirmed_by AS "confirmedById", s.version
      FROM compliance.standard s LEFT JOIN iam.person p ON (p.tenant_id, p.id) = (s.tenant_id, s.confirmed_by)
     ORDER BY s.applies_from DESC, s.id`);
  return rows.sort((a, b) => INDICATOR_KEYS.indexOf(a.indicator) - INDICATOR_KEYS.indexOf(b.indicator));
}

/** Ngưỡng đang áp dụng vào ngày cuối kỳ của từng chỉ số. Chỉ số chưa có văn bản nào áp dụng tới ngày đó thì không có mặt. */
export function effective(standards: readonly Standard[], day: string): Map<IndicatorKey, Standard> {
  const found = new Map<IndicatorKey, Standard>();
  for (const standard of standards) {
    const known = found.get(standard.indicator);
    if (standard.appliesFrom <= day && (!known || standard.appliesFrom > known.appliesFrom)) found.set(standard.indicator, standard);
  }
  return found;
}

function parse(body: Raw) {
  const fields: Record<string, string> = {};
  const document = textOf(body.document);
  const clause = textOf(body.clause);
  const threshold = body.threshold;
  if (!document || document.length > 200) fields.document = 'Nhập tên văn bản, tối đa 200 ký tự';
  if (!clause || clause.length > 100) fields.clause = 'Nhập điều khoản, tối đa 100 ký tự';
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0 || threshold > 1_000_000 || Math.round(threshold * 100) / 100 !== threshold) {
    fields.threshold = 'Nhập số dương, tối đa hai chữ số thập phân';
  }
  if (!isDay(body.appliesFrom)) fields.appliesFrom = 'Chọn ngày áp dụng';
  if (Object.keys(fields).length) throw invalid(fields);
  return { document: document!, clause: clause!, threshold: threshold as number, appliesFrom: body.appliesFrom as string };
}

/** Văn bản mới thay văn bản cũ: thêm dòng với ngày áp dụng mới, báo cáo năm cũ vẫn dùng ngưỡng cũ. */
export async function addStandard(tx: Tx, body: Raw, by: string): Promise<Standard[]> {
  if (!INDICATOR_KEYS.includes(body.indicator as IndicatorKey)) throw invalid({ indicator: 'Chọn chỉ số' });
  const next = parse(body);
  await seed(tx);
  const [row] = await tx.query<{ id: string }>(sql`
    INSERT INTO compliance.standard (indicator, document, clause, threshold, applies_from, updated_by)
    VALUES (${body.indicator as string}, ${next.document}, ${next.clause}, ${next.threshold}, ${next.appliesFrom}::date, ${by})
    ON CONFLICT DO NOTHING RETURNING id`);
  if (!row) throw invalid({ appliesFrom: 'Chỉ số này đã có ngưỡng áp dụng từ ngày đó. Hãy sửa dòng đang có.' });
  await audit(tx, by, 'compliance.standard.add', row.id, { indicator: body.indicator, ...next });
  return listStandards(tx);
}

async function lock(tx: Tx, id: string, version: unknown): Promise<Standard> {
  await tx.query(sql`SELECT 1 FROM compliance.standard WHERE id = ${id} FOR UPDATE`);
  const found = (await listStandards(tx)).find((s) => s.id === id);
  if (!found) throw new NotFoundException();
  if (found.version !== version) throw stale(found);
  return found;
}

/** Sửa nội dung là mất xác nhận cũ: người xác nhận đã đối chiếu con số trước, không phải con số mới. */
export async function updateStandard(tx: Tx, id: string, body: Raw, by: string): Promise<Standard[]> {
  const next = parse(body);
  const before = await lock(tx, id, body.version);
  const [taken] = await tx.query(sql`
    SELECT 1 FROM compliance.standard WHERE indicator = ${before.indicator} AND applies_from = ${next.appliesFrom}::date AND id <> ${id}`);
  if (taken) throw invalid({ appliesFrom: 'Chỉ số này đã có ngưỡng áp dụng từ ngày đó' });
  await tx.query(sql`
    UPDATE compliance.standard SET document = ${next.document}, clause = ${next.clause}, threshold = ${next.threshold}, applies_from = ${next.appliesFrom}::date,
           confirmed_by = NULL, confirmed_at = NULL, updated_by = ${by}, updated_at = now(), version = version + 1 WHERE id = ${id}`);
  await audit(tx, by, 'compliance.standard.update', id, { indicator: before.indicator, from: before.threshold, to: next.threshold, wasConfirmed: before.confirmedAt !== null });
  return listStandards(tx);
}

/** Người này đã đối chiếu dòng này với văn bản gốc. */
export async function confirmStandard(tx: Tx, id: string, body: Raw, by: string): Promise<Standard[]> {
  const before = await lock(tx, id, body.version);
  if (before.confirmedAt === null) {
    await tx.query(sql`UPDATE compliance.standard SET confirmed_by = ${by}, confirmed_at = now(), version = version + 1 WHERE id = ${id}`);
    await audit(tx, by, 'compliance.standard.confirm', id, { indicator: before.indicator, threshold: before.threshold, document: before.document });
  }
  return listStandards(tx);
}
