import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { area, pick } from '../../i18n';
import { hocLieu } from '../../i18n/areas/hoc-lieu';
import { getLang } from '../../i18n/server';
import { callApi } from '../../lib/api';
import { accessToken, currentHost, me } from '../../lib/auth';
import { documentPath } from '../../lib/labels';
import styles from './hoc-lieu.module.css';

export async function generateMetadata(): Promise<Metadata> {
  return { title: area(await getLang(), hocLieu).title, robots: { index: false } };
}

type Requirement = 'textbook' | 'required' | 'recommended';
interface Item {
  readonly id: string;
  readonly requirement: Requirement;
  readonly week: number | null;
  readonly locator: string | null;
  readonly title: string;
  readonly authors: string[];
  readonly year: number | null;
  readonly instanceId: string | null;
  readonly online: boolean;
}
interface Section {
  readonly code: string;
  readonly title: Record<string, string>;
  readonly term: string;
  readonly from: string;
  readonly to: string;
  readonly teaching: boolean;
  readonly items: Item[];
}
const date = (iso: string) => iso.split('-').reverse().join('/');

/** Học liệu theo các lớp đang học hay đang dạy (docs/15, mục 15.9). */
export default async function MyReadings() {
  const lang = await getLang();
  const t = area(lang, hocLieu);
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/hoc-lieu');
  if (user.kind !== 'member') redirect('/tai-khoan');
  const sections = await callApi<Section[]>(await currentHost(), '/v1/me/courses', { token: (await accessToken()) ?? '' });
  return (
    <main className="wide">
      <h1>{t.title}</h1>
      {sections.length === 0 ? (
        <p>{t.none}</p>
      ) : (
        <p className="muted">{t.scope}</p>
      )}
      {sections.map((section) => {
        const weeks = [...new Set(section.items.map((item) => item.week))];
        return (
          <section key={section.code} className={styles.course} aria-labelledby={`lop-${section.code}`}>
            <h2 id={`lop-${section.code}`}>{pick(section.title, lang) ?? section.title.en}</h2>
            <p className="muted">
              {[section.code, section.term, `${date(section.from)} – ${date(section.to)}`, section.teaching ? t.teaching : null].filter(Boolean).join(' · ')}
            </p>
            {section.items.length === 0 ? <p>{t.noList}</p> : weeks.map((week) => (
              <div key={week ?? 'none'}>
                <h3 className={styles.week}>{week === null ? t.wholeCourse : t.week(week)}</h3>
                <ul className={styles.items}>
                  {section.items.filter((item) => item.week === week).map((item) => (
                    <li key={item.id}>
                      <span className="tag">{t.requirement[item.requirement]}</span>
                      <div>
                        <p className={styles.title}>
                          {item.instanceId ? <a href={documentPath(item.instanceId, item.title, lang)}>{item.title}</a> : item.title}
                        </p>
                        <p className="muted">{[item.authors.slice(0, 3).join('; '), item.year, item.locator && t.read(item.locator)].filter(Boolean).join(' · ')}</p>
                      </div>
                      {item.online ? <span className="tag good">{t.online}</span> : !item.instanceId && <span className="tag shelf">{t.acquiring}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        );
      })}
    </main>
  );
}
