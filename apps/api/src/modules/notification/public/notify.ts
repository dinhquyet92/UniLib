import type { FactoryProvider } from '@nestjs/common';
import type { Database } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import type { Features } from '../../events/public/features.js';

export const FEATURE = 'notification';
export const LANGS = ['vi', 'en'] as const;
export type Lang = (typeof LANGS)[number];
export type Data = Readonly<Record<string, unknown>>;
export interface Wording {
  readonly subject: string;
  /** Chữ thường, đoạn cách nhau một dòng trống. */
  readonly body: string;
}

export interface TemplateInfo {
  readonly key: string;
  /** Tên và mô tả cho thủ thư đọc. */
  readonly label: string;
  readonly about: string;
  /** Chỗ điền dùng được trong mẫu, ngoài {{thu_vien}} và {{lien_ket}} luôn có: tên và lời giải thích. */
  readonly vars: Readonly<Record<string, string>>;
  readonly wording: Readonly<Record<Lang, Wording>>;
  /** Giá trị các chỗ điền. items: các thông báo cùng mẫu của một người, cũ trước, gộp trong một thư. */
  readonly fill: (items: readonly Data[], lang: Lang) => Readonly<Record<string, string>>;
  /** Trang mở từ {{lien_ket}}, bắt đầu bằng /. */
  readonly path: (items: readonly Data[]) => string;
  /** Dữ liệu mẫu cho bản xem thử. */
  readonly sample: readonly Data[];
}
export class Template {
  constructor(readonly info: TemplateInfo) {}
}

/** Thêm vào `providers` của module có thư muốn gửi; không phải khai thêm ở đâu (docs/dac-ta/notification.md). */
export const declareTemplate = (info: TemplateInfo): FactoryProvider<Template> => ({
  provide: Symbol(`template:${info.key}`), useFactory: () => new Template(info),
});

export interface Notice {
  readonly personId: string;
  /** Khoá của mẫu đã khai bằng declareTemplate(). */
  readonly template: string;
  /** Không đưa nhan đề sách hay luận văn vào đây. */
  readonly data: Data;
  /** Đối tượng của thông báo, ví dụ loans/<mã>, để cancel() khi không còn đúng. */
  readonly ref: string;
}

/** Xếp thông báo vào hàng chờ, trong giao dịch đang mở nếu có. Worker gửi sau, theo lựa chọn của từng bạn đọc. */
export class Notifier {
  private readonly templates = new Map<string, TemplateInfo>();

  constructor(
    private readonly db: Database,
    private readonly features: Features,
  ) {}

  /** Chỉ NotificationModule gọi, lúc khởi động. */
  register({ info }: Template): void {
    if (this.templates.has(info.key)) throw new Error(`Hai module cùng khai mẫu thư "${info.key}"`);
    this.templates.set(info.key, info);
  }

  template(key: string): TemplateInfo | undefined {
    return this.templates.get(key);
  }

  all(): TemplateInfo[] {
    return [...this.templates.values()];
  }

  /** Trường chưa bật thông báo thì không ghi gì. Chờ 5 phút để gộp các thông báo cùng loại. */
  async send({ personId, template, data, ref }: Notice): Promise<void> {
    if (!this.templates.has(template)) throw new Error(`Chưa khai mẫu thư "${template}"`);
    if (!(await this.features.isOn(FEATURE))) return;
    await this.db.transaction((tx) =>
      tx.query(sql`
        INSERT INTO notification.message (person_id, template, data, ref, next_attempt_at)
        VALUES (${personId}, ${template}, ${JSON.stringify(data)}, ${ref}, now() + interval '5 minutes')`));
  }

  /** Bỏ các thông báo chưa gửi về đối tượng này. */
  async cancel(ref: string): Promise<void> {
    await this.db.transaction((tx) => tx.query(sql`DELETE FROM notification.message WHERE ref = ${ref} AND status = 'queued'`));
  }
}
