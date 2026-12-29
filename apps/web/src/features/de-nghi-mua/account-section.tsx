import type { AccountSectionProps } from '../../lib/account-section';
import { area } from '../../i18n';
import { deNghiMua } from '../../i18n/areas/de-nghi-mua';
import { mySuggestions } from './data';

export const order = 320; // sau mượn trả (300) và nộp phí (310)

/** Lối vào trang đề nghị mua. Trường chưa bật tính năng thì không hiện. */
export default async function MySuggestions({ lang }: AccountSectionProps) {
  const mine = await mySuggestions();
  if (!mine?.enabled) return null;
  const t = area(lang, deNghiMua);
  return (
    <section id="de-nghi-mua" aria-labelledby="de-nghi-mua-ten">
      <h2 id="de-nghi-mua-ten">{t.title}</h2>
      <p className="muted">{t.sectionHelp} {t.pending(mine.quota?.pending ?? 0)}</p>
      <p><a href="/tai-khoan/de-nghi-mua">{t.open}</a></p>
    </section>
  );
}
