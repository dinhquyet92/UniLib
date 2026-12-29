import type { AccountSectionProps } from '../../lib/account-section';
import { area } from '../../i18n';
import { taiKhoan } from '../../i18n/areas/tai-khoan';

export const order = 200;

export default function Theses({ lang }: AccountSectionProps) {
  return <p><a href="/tai-khoan/luan-van">{area(lang, taiKhoan).thesesLink}</a></p>;
}
