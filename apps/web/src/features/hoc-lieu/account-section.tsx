import type { AccountSectionProps } from '../../lib/account-section';
import { area } from '../../i18n';
import { taiKhoan } from '../../i18n/areas/tai-khoan';

export const order = 100;

export default function Courses({ lang }: AccountSectionProps) {
  const t = area(lang, taiKhoan);
  return <p><a href="/hoc-lieu">{t.readingsLink}</a>{t.readingsAfter}</p>;
}
