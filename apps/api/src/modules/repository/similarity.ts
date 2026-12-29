import { ConflictException } from '@nestjs/common';
import type { Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { today } from '../access/public.js';
import { audit, invalid } from '../catalog/public.js';
import { dateOf } from './restrictions.js';

/** Thứ duy nhất nhà cung cấp nhận: mã, không có nhan đề hay tên người. Nối dịch vụ thật thì bản nối tự đọc tệp theo mã. */
export interface SimilarityDocument {
  readonly submissionId: string;
}
export interface SimilarityReport {
  readonly tool: string;
  readonly reportRef: string | null;
  readonly percent: number;
}
/**
 * Dịch vụ kiểm trùng lặp. submit() gửi bản nộp đi và trả về mã theo dõi, null khi không gửi gì; fetch() lấy kết quả, null khi chưa có.
 * Không gọi thẳng: mọi lời gọi đi qua SimilarityGate.
 */
export interface SimilarityProvider {
  readonly key: string;
  submit(document: SimilarityDocument): Promise<string | null>;
  fetch(reference: string): Promise<SimilarityReport | null>;
}
/** Bản duy nhất hiện có: thủ thư chạy công cụ của trường ở ngoài rồi nhập kết quả. Không gửi gì đi đâu. */
export const MANUAL: SimilarityProvider = { key: 'manual', submit: async () => null, fetch: async () => null };

export interface SimilarityView {
  readonly id: string;
  readonly provider: string;
  readonly tool: string;
  readonly reportRef: string | null;
  readonly percent: number;
  readonly conclusion: string;
  readonly checkedOn: string;
  readonly by: string;
  readonly at: string;
  /** Toàn văn đã được thay sau lần kiểm này. */
  readonly outdated: boolean;
}

/** Cổng tới nhà cung cấp: tài liệu hạn chế, hay đang chờ quyết việc hạn chế, thì không bao giờ ra ngoài. */
export class SimilarityGate {
  constructor(private readonly provider: SimilarityProvider = MANUAL) {}

  get key(): string {
    return this.provider.key;
  }

  /** Bên gọi đã khoá dòng bản nộp, nên không ai đề nghị hạn chế chen vào giữa. */
  async submit(tx: Tx, { id, instanceId }: { readonly id: string; readonly instanceId: string }): Promise<string | null> {
    const [restricted] = await tx.query(sql`
      SELECT 1 FROM repository.restriction WHERE instance_id = ${instanceId} AND state IN ('proposed','confirmed','active') LIMIT 1`);
    if (restricted) {
      throw new ConflictException({ code: 'restricted', message: 'Đề tài có hạn chế công bố hoặc đang đề nghị hạn chế: không đưa ra công cụ kiểm trùng lặp bên ngoài.' });
    }
    return this.provider.submit({ submissionId: id });
  }

  fetch(reference: string): Promise<SimilarityReport | null> {
    return this.provider.fetch(reference);
  }
}

/** Ghi một kết quả nhập tay. Tỷ lệ chỉ để người xem xét: không đổi trạng thái, không chặn bước nào. */
export async function recordSimilarity(tx: Tx, provider: string, submissionId: string, body: Record<string, unknown>, me: string): Promise<void> {
  const errors: Record<string, string> = {};
  const tool = clean(body.tool);
  if (!tool || tool.length > 200) errors.tool = 'Hãy ghi tên công cụ, tối đa 200 ký tự';
  const reportRef = clean(body.reportRef) || null;
  if (reportRef && reportRef.length > 200) errors.reportRef = 'Tối đa 200 ký tự';
  const { percent } = body;
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) errors.percent = 'Hãy nhập tỷ lệ từ 0 đến 100';
  const conclusion = clean(body.conclusion);
  if (!conclusion || conclusion.length > 2000) errors.conclusion = 'Hãy ghi kết luận của người xem báo cáo, tối đa 2.000 ký tự';
  const checkedOn = dateOf(body.checkedOn);
  if (!checkedOn || checkedOn > today()) errors.checkedOn = 'Hãy nhập ngày kiểm, không sau hôm nay';
  if (Object.keys(errors).length) throw invalid(errors);
  const [row] = await tx.query<{ id: string }>(sql`
    INSERT INTO repository.similarity_check (submission_id, provider, tool, report_ref, percent, conclusion, checked_on, created_by)
    VALUES (${submissionId}, ${provider}, ${tool}, ${reportRef}, round(${percent as number}::numeric, 2), ${conclusion}, ${checkedOn}, ${me}) RETURNING id`);
  await audit(tx, me, 'repository.submission.similarity', submissionId, { checkId: row!.id, provider });
}

/** Mới nhất trước. */
export function similarityOf(tx: Tx, submissionId: string): Promise<SimilarityView[]> {
  return tx.query<SimilarityView & Record<string, unknown>>(sql`
    SELECT c.id, c.provider, c.tool, c.report_ref AS "reportRef", c.percent::float8 AS percent, c.conclusion, c.checked_on::text AS "checkedOn",
           p.full_name AS by, c.created_at AS at,
           EXISTS (SELECT FROM repository.submission s
                     JOIN repository.digital_object o ON (o.tenant_id, o.instance_id) = (s.tenant_id, s.instance_id)
                     JOIN repository.file f ON (f.tenant_id, f.digital_object_id) = (o.tenant_id, o.id)
                    WHERE (s.tenant_id, s.id) = (c.tenant_id, c.submission_id) AND f.role = 'reading' AND f.created_at > c.created_at) AS outdated
      FROM repository.similarity_check c JOIN iam.person p ON (p.tenant_id, p.id) = (c.tenant_id, c.created_by)
     WHERE c.submission_id = ${submissionId} ORDER BY c.created_at DESC, c.id DESC`);
}

const clean = (raw: unknown) => (typeof raw === 'string' ? raw.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim() : '');
