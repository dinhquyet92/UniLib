export const NOTIFICATION_ADMIN = 'notification_admin';

export interface Wording {
  readonly lang: 'vi' | 'en';
  readonly subject: string;
  readonly body: string;
  /** Trường đã sửa mẫu gốc. */
  readonly custom: boolean;
  readonly preview: { readonly subject: string; readonly text: string };
}
export interface Template {
  readonly key: string;
  readonly label: string;
  readonly about: string;
  readonly vars: readonly { readonly name: string; readonly about: string }[];
  readonly wordings: readonly Wording[];
}
export interface Status {
  readonly enabled: boolean;
  /** Người vận hành đã khai máy chủ thư. */
  readonly server: boolean;
  readonly week: { readonly waiting: number; readonly sent: number; readonly failed: number; readonly skipped: number };
  readonly errors: readonly { readonly message: string; readonly count: number; readonly lastAt: string }[];
}
export const LANG_NAMES = { vi: 'Tiếng Việt', en: 'Tiếng Anh' } as const;
