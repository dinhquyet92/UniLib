import type { AccountSectionProps } from '../../lib/account-section';
import { area } from '../../i18n';
import { thongBao } from '../../i18n/areas/thong-bao';
import { myPreference } from './preference';
import './thong-bao.css';

export const order = 800;

/** Bật tắt email, ngôn ngữ, giờ yên lặng. Biểu mẫu thường, không cần JavaScript. */
export default async function NotificationPreference({ query, lang }: AccountSectionProps) {
  const t = area(lang, thongBao);
  const mine = await myPreference();
  if (!mine) return null;
  const code = query['thong-bao'];
  const outcome = typeof code === 'string' && Object.hasOwn(t.outcomes, code) ? t.outcomes[code] : undefined;
  return (
    <section id="thong-bao" aria-labelledby="thong-bao-ten">
      <h2 id="thong-bao-ten">{t.title}</h2>
      {outcome && <p className={code === 'luu' ? 'notice good-notice' : 'notice'} role="status">{outcome}</p>}
      <p className="muted">
        {mine.address
          ? t.sentTo(mine.address)
          : t.noAddress}
      </p>
      <form action="/api/thong-bao" method="post" className="notify-form">
        <label className="check"><input type="checkbox" name="email" defaultChecked={mine.email} /> {t.receive}</label>
        <label className="check"><input type="checkbox" name="yen-lang" defaultChecked={mine.quiet !== null} /> {t.quiet}</label>
        <div className="pair">
          <label>{t.from} <input type="time" name="tu" defaultValue={mine.quiet?.from ?? '21:00'} /></label>
          <label>{t.to} <input type="time" name="den" defaultValue={mine.quiet?.to ?? '07:00'} /></label>
          <label>{t.mailLang}
            <select name="ngon-ngu" defaultValue={mine.lang}><option value="vi">Tiếng Việt</option><option value="en">English</option></select>
          </label>
        </div>
        <button type="submit" className="button">{t.save}</button>
      </form>
    </section>
  );
}
