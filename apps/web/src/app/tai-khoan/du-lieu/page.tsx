import '../../../features/du-lieu/du-lieu.css';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { DescriptionList, EmptyState, Notice, PageHead, Tag } from '@unilib/ui';
import { type DataRequest, type DataSource, MANUAL_KINDS, myData, OPEN_STATES, type Overview, PURPOSES } from '../../../features/du-lieu/data';
import { area, type Lang, locale } from '../../../i18n';
import { duLieu } from '../../../i18n/areas/du-lieu';
import { getLang } from '../../../i18n/server';
import { me } from '../../../lib/auth';

export async function generateMetadata(): Promise<Metadata> {
  return { title: area(await getLang(), duLieu).title };
}

const day = (iso: string, lang: Lang) => new Intl.DateTimeFormat(locale(lang), { dateStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));
const moment = (iso: string, lang: Lang) => new Intl.DateTimeFormat(locale(lang), { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));

export default async function MyData({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const lang = await getLang();
  const t = area(lang, duLieu);
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/tai-khoan/du-lieu');
  if (user.kind !== 'member') redirect('/tai-khoan');
  const mine = await myData();
  if (mine.kind === 'anonymous') redirect('/api/auth/login?ve=/tai-khoan/du-lieu');
  if (mine.kind === 'off') notFound();
  const { overview } = mine;
  const query = await searchParams;
  const code = query['ket-qua'];
  const outcome = typeof code === 'string' && Object.hasOwn(t.outcomes, code) ? t.outcomes[code]! : undefined;
  return (
    <main className="wide dl">
      <PageHead title={t.title} lead={t.lead} crumbs={[{ label: t.account, href: '/tai-khoan' }, { label: t.title }]} />
      {outcome && (
        <div id="ket-qua" style={{ marginTop: 'var(--s4)' }}>
          <Notice tone={outcome.tone}>
            {outcome.text}
            {code === 'dang-nhap-lai' && <a className="notice-link" href="/api/auth/login?ve=/tai-khoan/du-lieu">{t.signInAgain}</a>}
          </Notice>
        </div>
      )}
      <Kept sources={overview.sources} lang={lang} />
      <Download lang={lang} />
      <Holds holds={overview.holds} lang={lang} />
      <Consents overview={overview} lang={lang} />
      <Requests overview={overview} lang={lang} />
    </main>
  );
}

function Kept({ sources, lang }: { sources: readonly DataSource[]; lang: Lang }) {
  const t = area(lang, duLieu);
  return (
    <section id="giu" aria-labelledby="giu-ten">
      <h2 id="giu-ten">{t.keptTitle}</h2>
      <p className="dl-lead">{t.keptLead}</p>
      {sources.length === 0 ? <EmptyState title={t.keptNone} /> : (
        <ul className="dl-cards">
          {sources.map((source) => {
            const counts = Object.entries(source.counts).filter(([, n]) => n > 0);
            return (
              <li key={source.key} className="dl-card">
                <div className="dl-card-head">
                  <h3>{source.label[lang]}</h3>
                  <Tag tone="info">{t.basis[source.basis] ?? source.basis}</Tag>
                </div>
                <DescriptionList items={[[t.why, source.purpose[lang]], [t.keepUntil, source.keep[lang]]]} />
                {counts.length > 0 && (
                  <ul className="dl-counts" aria-label={t.counts}>
                    {counts.map(([name, n]) => <li key={name}>{name}: {n.toLocaleString(locale(lang))}</li>)}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Download({ lang }: { lang: Lang }) {
  const t = area(lang, duLieu);
  return (
    <section id="tai-ve" aria-labelledby="tai-ve-ten">
      <h2 id="tai-ve-ten">{t.downloadTitle}</h2>
      <div className="dl-card">
        <p>{t.downloadBody}</p>
        <p className="dl-small">{t.downloadLimit}</p>
        <form action="/api/du-lieu" method="post">
          <input type="hidden" name="viec" value="tai-ve" />
          <button type="submit" className="button primary">{t.download}</button>
        </form>
      </div>
    </section>
  );
}

function Holds({ holds, lang }: { holds: Overview['holds']; lang: Lang }) {
  const t = area(lang, duLieu);
  if (holds.length === 0) return null;
  return (
    <section id="nghia-vu" aria-labelledby="nghia-vu-ten">
      <h2 id="nghia-vu-ten">{t.holdsTitle}</h2>
      <Notice tone="warn">
        <p style={{ margin: 0 }}>{t.holdsBody}</p>
        <ul className="dl-holds">
          {holds.map((hold) => <li key={`${hold.source}-${hold.code}`}>{hold.message[lang]}</li>)}
        </ul>
      </Notice>
    </section>
  );
}

function Consents({ overview, lang }: { overview: Overview; lang: Lang }) {
  const t = area(lang, duLieu);
  return (
    <section id="dong-y" aria-labelledby="dong-y-ten">
      <h2 id="dong-y-ten">{t.consentTitle}</h2>
      <p className="dl-lead">{t.consentLead}</p>
      <ul className="dl-cards">
        {PURPOSES.map((purpose) => {
          const state = overview.consents.find((c) => c.purpose === purpose);
          const on = state?.granted === true;
          const copy = t.purposes[purpose]!;
          return (
            <li key={purpose} className="dl-card">
              <div className="dl-card-head">
                <h3 id={`dong-y-${purpose}`}>{copy.name}</h3>
                <Tag tone={on ? 'ok' : 'neutral'}>{on ? t.on : t.off}</Tag>
              </div>
              <p>{copy.what}</p>
              <p>{on ? copy.ifOff : copy.ifOn}</p>
              <p className="dl-small">{state?.at ? t.changedAt(moment(state.at, lang)) : t.neverChanged}</p>
              <form action="/api/du-lieu" method="post">
                <input type="hidden" name="viec" value="dong-y" />
                <input type="hidden" name="muc-dich" value={purpose} />
                <input type="hidden" name="bat" value={on ? 'khong' : 'co'} />
                <button type="submit" className="button" aria-describedby={`dong-y-${purpose}`}>{on ? t.turnOff : t.turnOn}</button>
              </form>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Requests({ overview, lang }: { overview: Overview; lang: Lang }) {
  const t = area(lang, duLieu);
  const open = new Set(overview.requests.filter((r) => r.closedAt === null).map((r) => r.kind));
  return (
    <section id="yeu-cau" aria-labelledby="yeu-cau-ten">
      <h2 id="yeu-cau-ten">{t.requestTitle}</h2>
      <p className="dl-lead">{t.requestLead}</p>
      <div className="dl-card">
        <form action="/api/du-lieu" method="post" className="dl-form">
          <input type="hidden" name="viec" value="yeu-cau" />
          <label className="row">{t.kindLabel}
            <select name="loai" required defaultValue="">
              <option value="" disabled>{t.kindPick}</option>
              {MANUAL_KINDS.map((kind) => <option key={kind} value={kind}>{t.kinds[kind]}{open.has(kind) ? ` (${t.alreadyOpen})` : ''}</option>)}
            </select>
          </label>
          <label className="row">{t.noteLabel}
            <textarea name="ghi-chu" maxLength={2000} aria-describedby="ghi-chu-goi-y" />
            <span id="ghi-chu-goi-y" className="dl-small" style={{ fontWeight: 400 }}>{t.noteHint}</span>
          </label>
          <button type="submit" className="button primary">{t.send}</button>
        </form>
      </div>
      <h3 style={{ margin: 'var(--s5) 0 var(--s3)', fontSize: 'var(--t-md)' }}>{t.listTitle}</h3>
      {overview.requests.length === 0 ? <EmptyState title={t.noRequests}>{t.noRequestsHint}</EmptyState> : (
        <ul className="dl-cards">
          {overview.requests.map((request) => <RequestCard key={request.id} request={request} lang={lang} />)}
        </ul>
      )}
    </section>
  );
}

const TONES: Readonly<Record<string, 'neutral' | 'ok' | 'warn' | 'bad' | 'info'>> = {
  received: 'info', responded: 'info', processing: 'warn', done: 'ok', partial: 'warn', refused: 'bad', cancelled: 'neutral',
};

function RequestCard({ request, lang }: { request: DataRequest; lang: Lang }) {
  const t = area(lang, duLieu);
  const cancellable = (OPEN_STATES as readonly string[]).includes(request.state);
  const items: [string, string][] = [[t.received, day(request.receivedAt, lang)]];
  if (request.closedAt === null) {
    items.push([t.dueBy, day(request.extendedUntil ?? request.dueAt, lang)]);
    if (request.extendedUntil) items.push([t.extended, t.extendedNote(day(request.dueAt, lang))]);
  } else {
    items.push([t.closed, day(request.closedAt, lang)]);
  }
  if (request.detail) items.push([t.yourNote, request.detail]);
  if (request.outcome) items.push([t.outcome, request.outcome]);
  return (
    <li className="dl-card">
      <div className="dl-card-head">
        <h3>{t.requestKinds[request.kind] ?? request.kind}</h3>
        <Tag tone={TONES[request.state] ?? 'neutral'}>{t.states[request.state] ?? request.state}</Tag>
      </div>
      <DescriptionList items={items} />
      {cancellable && (
        <form action="/api/du-lieu" method="post" style={{ marginTop: 'var(--s3)' }}>
          <input type="hidden" name="viec" value="huy" />
          <input type="hidden" name="ma" value={request.id} />
          <button type="submit" className="button danger">{t.cancel}</button>
        </form>
      )}
    </li>
  );
}
