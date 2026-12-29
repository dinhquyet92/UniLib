import { SearchBox } from '../components/search-box';
import { dict } from '../i18n';
import { getLang } from '../i18n/server';

export default async function NotFound() {
  const lang = await getLang();
  const t = dict(lang).notFound;
  return (
    <main>
      <section className="band">
        <div className="wide">
          <SearchBox lang={lang} />
        </div>
      </section>
      <div className="wide">
        <h1>{t.title}</h1>
        <p>{t.body}</p>
      </div>
    </main>
  );
}
