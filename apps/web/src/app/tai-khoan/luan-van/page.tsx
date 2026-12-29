import './luan-van.css';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { NewSubmission } from '../../../components/new-submission';
import { callApi } from '../../../lib/api';
import { accessToken, currentHost, me } from '../../../lib/auth';
import { area, type Lang } from '../../../i18n';
import { luanVan } from '../../../i18n/areas/luan-van';
import { getLang } from '../../../i18n/server';
import { stateLabel, type SubmissionSummary, TONES, when } from '../../../lib/submissions';

export async function generateMetadata(): Promise<Metadata> {
  return { title: area(await getLang(), luanVan).listTitle };
}

export default async function Theses() {
  const lang = await getLang();
  const t = area(lang, luanVan);
  const [user, token] = await Promise.all([me(), accessToken()]);
  if (!user || !token) redirect('/api/auth/login?ve=/tai-khoan/luan-van');
  if (user.kind !== 'member') redirect('/tai-khoan');
  const host = await currentHost();
  const [{ submissions, reviewing }, targets, { askStateSecret }] = await Promise.all([
    callApi<{ submissions: SubmissionSummary[]; reviewing: SubmissionSummary[] }>(host, '/v1/submissions/mine', { token }),
    callApi<{ id: string; label: string }[]>(host, '/v1/submissions/targets', { token }),
    callApi<{ askStateSecret: boolean }>(host, '/v1/submissions/start', { token }),
  ]);
  const waiting = reviewing.filter(({ state }) => state === 'advisor_review').length;
  return (
    <main className="wide lv">
      <p className="lv-back"><a href="/tai-khoan">{t.account}</a></p>
      <h1>{t.theses}</h1>
      {reviewing.length > 0 && (
        <section>
          <h2>{t.awaitingMe}{waiting > 0 && t.awaitingCount(waiting)}</h2>
          <p className="muted">{t.youAreAdvisor}</p>
          <List rows={reviewing} lang={lang} withSubmitter />
        </section>
      )}
      <section>
        <h2>{t.mine}</h2>
        {submissions.length === 0 ? <p className="muted">{t.noneYet}</p> : <List rows={submissions} lang={lang} />}
      </section>
      <section>
        <h2>{t.submitNew}</h2>
        {targets.length === 0
          ? <p className="muted">{t.notOpen}</p>
          : <NewSubmission targets={targets} askSecret={askStateSecret} lang={lang} />}
      </section>
    </main>
  );
}

function List({ rows, lang, withSubmitter = false }: { rows: SubmissionSummary[]; lang: Lang; withSubmitter?: boolean }) {
  const t = area(lang, luanVan);
  return (
    <ul className="lv-list">
      {rows.map((row) => (
        <li key={row.id}>
          <div>
            <a href={`/tai-khoan/luan-van/${row.id}`}>{row.title}</a>
            <small>{[withSubmitter && row.submitter, row.target, t.updated(when(row.updatedAt, lang))].filter(Boolean).join(' · ')}</small>
          </div>
          <span className={`tag ${TONES[row.state] ?? ''}`}>{stateLabel(row.state, lang)}</span>
        </li>
      ))}
    </ul>
  );
}
