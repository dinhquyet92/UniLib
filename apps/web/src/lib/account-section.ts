import type { ReactNode } from 'react';
import type { Lang } from '../i18n';
import type { Me } from './auth';

export interface AccountSectionProps {
  readonly user: Me;
  /** Ngôn ngữ giao diện của yêu cầu (getLang()). */
  readonly lang: Lang;
  readonly query: Readonly<Record<string, string | string[] | undefined>>;
}

/**
 * Một phần của trang "Tài khoản của bạn", khai ở src/features/<tên>/account-section.tsx. scripts/gen-registry.mjs gom lại,
 * nên thêm phần mới là thêm tệp, không sửa trang tài khoản (docs/quy-trinh-song-song.md).
 */
export interface AccountSection {
  /** Thứ tự trên trang. Để cách nhau để chèn thêm được. */
  readonly order: number;
  readonly default: (props: AccountSectionProps) => ReactNode | Promise<ReactNode>;
}
