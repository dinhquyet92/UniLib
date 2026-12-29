import { Inject, Injectable } from '@nestjs/common';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { today } from '../access/public.js';
import type { Cell } from '../analytics/public/report-kit.js';
import { AssistantProvider } from '../assistant/public/provider.js';
import { Features } from '../events/public/features.js';
import { PersonalDataRegistry } from '../privacy/public/registry.js';
import type { Basis } from '../privacy/public/source.js';
import { schoolName } from './reports.js';
import { xlsx } from './xlsx.js';

const BASIS: Record<Basis, string> = { service: 'Cung cấp dịch vụ thư viện', legal: 'Nghĩa vụ pháp luật', consent: 'Đồng ý của chủ thể', security: 'Bảo đảm an ninh hệ thống' };
export interface Recipient {
  readonly kind: 'webhook' | 'assistant' | 'smtp' | 'national_library';
  readonly name: string;
  /** Chỉ tên máy chủ: đường dẫn hay tham số có thể chứa khoá. */
  readonly host: string | null;
  readonly data: string;
  readonly active: boolean;
}
export interface Impact {
  readonly school: string;
  readonly takenOn: string;
  readonly sources: readonly { readonly key: string; readonly label: string; readonly purpose: string; readonly basis: string; readonly keep: string; readonly tables: readonly string[] }[];
  readonly recipients: readonly Recipient[];
  /** Hồ sơ người dùng chưa xoá của trường này. */
  readonly subjects: number;
  /** Mốc của NĐ 331/2026 Điều 12, 13 theo bản tóm tắt trong đặc tả, chưa xác minh. */
  readonly thresholds: readonly { readonly label: string; readonly count: number; readonly reached: boolean }[];
}
export const IMPACT_NOTES = [
  'Bảng kê tự động từ hệ thống, chưa phải hồ sơ. Đánh giá rủi ro, hợp đồng với bên nhận và kết luận do người phụ trách dữ liệu và pháp chế viết.',
  'Căn cứ xử lý và hạn lưu là giá trị phần mềm đang khai, chưa được pháp chế của trường xác nhận.',
  'Mốc 100.000 và 10.000 chủ thể dữ liệu chưa được đối chiếu với văn bản gốc. Nhiều trường dùng chung một cơ sở dữ liệu: tính gộp hay tính riêng là câu hỏi cho pháp chế; số ở đây chỉ của trường này.',
  'Hồ sơ cần xem lại định kỳ 6 tháng khi có thay đổi (chưa xác minh với văn bản gốc).',
];

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

/** Bảng kê cho hồ sơ đánh giá tác động (NĐ 356 Đ.19) và số chủ thể dữ liệu cho hồ sơ cấp độ (docs/mau/). */
@Injectable()
export class ImpactInventory {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(PersonalDataRegistry) private readonly registry: PersonalDataRegistry,
    @Inject(AssistantProvider) private readonly assistant: AssistantProvider | null,
    @Inject(Features) private readonly features: Features,
  ) {}

  async read(): Promise<Impact> {
    const assistantOn = await this.features.isOn('assistant');
    return this.db.transaction(async (tx) => {
      const [people] = await tx.query<{ n: number }>(sql`SELECT count(*)::int AS n FROM iam.person WHERE status <> 'erased'`);
      const subjects = people!.n;
      return {
        school: await schoolName(tx), takenOn: today(), subjects,
        sources: this.registry.list().map(({ key, label, purpose, basis, keep, tables }) => ({ key, label: label.vi, purpose: purpose.vi, basis: BASIS[basis], keep: keep.vi, tables })),
        recipients: await this.recipients(tx, assistantOn),
        thresholds: [
          { label: 'Dữ liệu cá nhân cơ bản', count: 100_000, reached: subjects >= 100_000 },
          { label: 'Dữ liệu cá nhân nhạy cảm', count: 10_000, reached: subjects >= 10_000 },
        ],
      };
    });
  }

  private async recipients(tx: Tx, assistantOn: boolean): Promise<Recipient[]> {
    const hooks = await tx.query<{ name: string; url: string; enabled: boolean; types: string[] }>(sql`SELECT name, url, enabled, types FROM platform.webhook_endpoint ORDER BY name, id`);
    const [mail] = await tx.query<{ host: string | null }>(sql`SELECT config->>'host' AS host FROM tenancy.my_integration WHERE kind = 'smtp'`);
    return [
      ...hooks.map(({ name, url, enabled, types }): Recipient => ({ kind: 'webhook', name, host: hostOf(url), data: `Sự kiện: ${types.join(', ')}`, active: enabled })),
      ...(this.assistant ? [{ kind: 'assistant', name: this.assistant.name, host: null, data: 'Câu hỏi và trích đoạn tài liệu, không kèm mã người hỏi', active: assistantOn } as const] : []),
      ...(mail ? [{ kind: 'smtp', name: 'Máy chủ thư', host: mail.host, data: 'Địa chỉ email và nội dung thư báo', active: true } as const] : []),
      { kind: 'national_library', name: 'Thư viện Quốc gia', host: null, data: 'Tên tác giả trong biểu ghi công khai; toàn văn luận án chỉ khi có căn cứ từng cuốn. Gửi tay.', active: true },
    ];
  }

  async export(): Promise<{ name: string; data: Buffer }> {
    const impact = await this.read();
    const sources: Cell[][] = [
      ['Khoá', 'Loại dữ liệu', 'Mục đích', 'Căn cứ (phần mềm khai)', 'Hạn lưu', 'Bảng trong CSDL', 'Đánh giá rủi ro (người viết điền)'],
      ...impact.sources.map((s): Cell[] => [s.key, s.label, s.purpose, s.basis, s.keep, s.tables.join(', '), null]),
    ];
    const recipients: Cell[][] = [
      ['Bên nhận', 'Máy chủ', 'Dữ liệu', 'Đang bật', 'Hợp đồng, thoả thuận (người viết điền)'],
      ...impact.recipients.map((r): Cell[] => [r.name, r.host, r.data, r.active ? 'Có' : 'Không', null]),
    ];
    const about: Cell[][] = [
      ['Mục', 'Nội dung'], ['Trường', impact.school], ['Lập ngày', impact.takenOn], ['Số chủ thể dữ liệu', impact.subjects],
      ...impact.thresholds.map((t): Cell[] => [`Mốc ${t.count.toLocaleString('vi-VN')}: ${t.label}`, t.reached ? 'Số hồ sơ đã tới mốc' : 'Số hồ sơ chưa tới mốc']),
      ...IMPACT_NOTES.map((note): Cell[] => ['Lưu ý', note]),
    ];
    return {
      name: `bang-ke-danh-gia-tac-dong-${impact.takenOn}.xlsx`,
      data: xlsx([
        { name: 'Dữ liệu cá nhân', rows: sources, widths: [16, 30, 60, 26, 60, 40, 40] },
        { name: 'Bên nhận', rows: recipients, widths: [30, 30, 60, 10, 40] },
        { name: 'Thông tin', rows: about, widths: [44, 100] },
      ]),
    };
  }
}
