import type { AccountSectionProps } from '../../lib/account-section';
import { area } from '../../i18n';
import { duLieu } from '../../i18n/areas/du-lieu';
import { myData } from './data';

export const order = 850;

/** Liên kết tới "Dữ liệu của tôi". Chỉ hiện khi API trả 200, tức trường đã bật tính năng này. */
export default async function MyDataLink({ lang }: AccountSectionProps) {
  const t = area(lang, duLieu);
  const mine = await myData();
  if (mine.kind !== 'ok') return null;
  return (
    <section id="du-lieu" aria-labelledby="du-lieu-ten">
      <h2 id="du-lieu-ten">{t.title}</h2>
      <p className="muted">{t.linkBody}</p>
      <p><a className="button" href="/tai-khoan/du-lieu">{t.linkOpen}</a></p>
    </section>
  );
}
