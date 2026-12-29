import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { SuggestForm, WithdrawButton } from '../../../features/de-nghi-mua/suggest-form';
import { mySuggestions } from '../../../features/de-nghi-mua/data';
import '../../../features/de-nghi-mua/de-nghi-mua.css';
import { area, locale } from '../../../i18n';
import { deNghiMua } from '../../../i18n/areas/de-nghi-mua';
import { getLang } from '../../../i18n/server';
import { me } from '../../../lib/auth';
import { documentPath } from '../../../lib/labels';

export async function generateMetadata(): Promise<Metadata> {
  return { title: area(await getLang(), deNghiMua).title };
}

export default async function Suggestions({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const lang = await getLang();
  const t = area(lang, deNghiMua);
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/tai-khoan/de-nghi-mua');
  if (user.kind !== 'member') redirect('/tai-khoan');
  const mine = await mySuggestions();
  const day = (iso: string) => new Intl.DateTimeFormat(locale(lang), { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short' }).format(new Date(iso));
  const justSent = (await searchParams)['da-gui'] === '1';
  return (
    <main className="wide dn">
      <p><a href="/tai-khoan">{t.account}</a></p>
      <h1>{t.title}</h1>
      {!mine?.enabled ? <p className="notice">{t.notOpen}</p> : (
        <>
          {justSent && <p role="status" className="notice">{t.sent}</p>}
          {mine.quota && <p className="muted">{t.quota(mine.quota.pending, mine.quota.pendingLimit, mine.quota.recent, mine.quota.windowLimit, mine.quota.windowDays)}</p>}
          <SuggestForm lang={lang} />
          <section aria-labelledby="dn-cua-toi">
            <h2 id="dn-cua-toi">{t.mine}</h2>
            {mine.suggestions.length === 0 ? <p className="muted">{t.none}</p> : (
              <ul className="dn-list">
                {mine.suggestions.map((s) => (
                  <li key={s.id}>
                    <div>
                      <strong>{s.title}</strong>
                      <span className="muted">{[t.kinds[s.kind], s.author, s.identifier].filter(Boolean).join(' · ')}. {t.sentOn(day(s.createdAt))}</span>
                      <span>{t.status[s.status]}</span>
                      {s.status === 'declined' && s.declineReason && <span className="dn-note">{t.libraryNote}: {s.declineReason}</span>}
                      {s.status === 'duplicate' && s.instanceId && s.instanceTitle && <a href={documentPath(s.instanceId, s.instanceTitle, lang)}>{t.seeRecord}: {s.instanceTitle}</a>}
                    </div>
                    {s.status === 'submitted' && <WithdrawButton id={s.id} lang={lang} />}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}
