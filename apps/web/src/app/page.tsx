import { SearchBox } from '../components/search-box';
import { getLang } from '../i18n/server';
import { dict, pick } from '../i18n';
import { brand } from '../lib/brand';

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[]>> }) {
  const [look, query, lang] = await Promise.all([brand(), searchParams, getLang()]);
  const t = dict(lang).home;
  const code = String(query['dang-nhap']);
  const notice = Object.hasOwn(t.notices, code) ? t.notices[code] : null;
  return (
    <main>
      {/* Ảnh của trường nằm dưới lớp phủ màu chính để chữ trắng vẫn đọc được trên mọi ảnh. */}
      <section
        className="band home"
        style={look.hero ? { backgroundImage: `linear-gradient(color-mix(in srgb, var(--primary) 85%, transparent), color-mix(in srgb, var(--primary) 85%, transparent)), url(/nhan-dien/${look.hero})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}
      >
        <div className="wide">
          <h1>{t.heading}</h1>
          <SearchBox lang={lang} />
        </div>
      </section>
      <div className="wide">
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
        <p>
          <a href={`/${lang}/tim-kiem?sort=newest`}>{t.latest(pick(look.libraryName, lang) ?? '')}</a>
        </p>
      </div>
    </main>
  );
}
