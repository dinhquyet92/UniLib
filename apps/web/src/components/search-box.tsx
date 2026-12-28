import { dict, type Lang } from '../i18n';
import { Suggest } from './suggest';

export function SearchBox({ defaultValue, id, lang = 'vi' }: { defaultValue?: string; id?: string; lang?: Lang }) {
  const t = dict(lang).searchBox;
  return (
    <form role="search" action={`/${lang}/tim-kiem`} className="search" id={id}>
      <label htmlFor="q" className="visually-hidden">
        {t.label}
      </label>
      <input id="q" name="q" type="search" maxLength={200} defaultValue={defaultValue} placeholder={t.placeholder} />
      <button type="submit">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M16.5 16.5 L21 21" />
        </svg>
        {t.button}
      </button>
      <Suggest input="q" lang={lang} />
    </form>
  );
}
