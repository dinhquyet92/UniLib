'use client';

import { type FormEvent, useState } from 'react';
import { area, type Lang } from '../../i18n';
import { troLy } from '../../i18n/areas/tro-ly';
import { documentPath, kindLabel, languageLabel } from '../../lib/labels';
import styles from './tro-ly.module.css';
import { type Answer, type AssistantState, type Course, type Found } from './types';

const courseName = (course: Course) => `${course.code} · ${course.title.vi ?? course.title.en ?? ''}`;

/** Gọi qua route của web: mã truy cập ở lại phía máy chủ. Ném Error với lời báo cho người dùng. */
async function send<T>(lang: Lang, method: 'POST' | 'PUT', path: string, body: object): Promise<T> {
  const response = await fetch(`/api/tro-ly/${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-unilib': '1' },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (response?.ok) return (await response.json()) as T;
  if (response?.status === 401) throw new Error(area(lang, troLy).sessionExpired);
  const problem = response && response.status < 500 ? ((await response.json().catch(() => null)) as { message?: unknown } | null) : null;
  throw new Error(typeof problem?.message === 'string' ? problem.message : area(lang, troLy).failed);
}

/** Một lượt hỏi: đang chờ, lỗi, hay câu trả lời. */
function useRequest<T>() {
  const [state, setState] = useState<{ busy: boolean; data?: T; error?: string }>({ busy: false });
  const run = async (work: () => Promise<T>) => {
    setState({ busy: true });
    try {
      setState({ busy: false, data: await work() });
    } catch (error) {
      setState({ busy: false, error: (error as Error).message });
    }
  };
  return [state, run] as const;
}

export function Assistant({ budget, courses: initial, lang }: Pick<AssistantState, 'budget' | 'courses'> & { lang: Lang }) {
  const t = area(lang, troLy);
  const [courses, setCourses] = useState(initial);
  const spent = !budget.ok && budget.reason ? t.refused[budget.reason] : null;
  const teaching = courses.filter((course) => course.teaching);
  const setOff = (id: string, off: boolean) => setCourses((list) => list.map((c) => (c.id === id ? { ...c, off } : c)));
  return (
    <>
      {spent && <p className="notice" role="status">{spent}</p>}
      <p className="muted">{t.privacy}</p>
      <Ask courses={courses} blocked={!budget.ok} lang={lang} />
      <Find blocked={!budget.ok} lang={lang} />
      {teaching.length > 0 && (
        <section className={styles.part} aria-labelledby="hoc-phan-day">
          <h2 id="hoc-phan-day">{t.teachingHeading}</h2>
          <p className="muted">{t.teachingHelp}</p>
          {teaching.map((course) => <Toggle key={course.id} course={course} onChange={setOff} lang={lang} />)}
        </section>
      )}
    </>
  );
}

function Ask({ courses, blocked, lang }: { courses: readonly Course[]; blocked: boolean; lang: Lang }) {
  const t = area(lang, troLy);
  const [courseId, setCourseId] = useState('');
  const [{ busy, data, error }, run] = useRequest<Answer>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const question = String(new FormData(event.currentTarget).get('question'));
    void run(() => send<Answer>(lang, 'POST', 'ask', { question, ...(courseId && { courseId }) }));
  };
  return (
    <section className={styles.part} aria-labelledby="hoi">
      <h2 id="hoi">{t.askHeading}</h2>
      <form className={styles.form} onSubmit={submit}>
        <label>{t.course}
          <select value={courseId} onChange={(event) => setCourseId(event.target.value)}>
            <option value="">{t.allCourses}</option>
            {courses.map((course) => (
              <option key={course.id} value={course.id} disabled={course.off}>
                {courseName(course)}{course.off && t.courseOff}
              </option>
            ))}
          </select>
        </label>
        <label>{t.question}
          <textarea name="question" rows={3} required minLength={3} maxLength={500} />
        </label>
        <button type="submit" className="button primary" disabled={busy || blocked}>{t.ask}</button>
      </form>
      <div role="status" aria-atomic="false">
        {busy && <p className="muted">{t.searchingAnswer}</p>}
        {error && <p className="notice">{error}</p>}
        {data?.status === 'refused' && <p className="notice">{t.refused[data.reason]}</p>}
        {data?.status === 'unknown' && <p className="notice">{t.noAnswer}</p>}
        {data?.status === 'answered' && (
          <div className={styles.answer}>
            <p className="tag shelf">{t.aiNote}</p>
            <ol>
              {data.claims.map((claim, i) => (
                <li key={i}>
                  <p>{claim.text}</p>
                  {claim.citations.map((cite, n) => (
                    <figure key={n}>
                      <blockquote>“{cite.quote}”</blockquote>
                      <figcaption>
                        <a href={`/${lang}/doc/${cite.objectId}?trang=${cite.page}`}>
                          {cite.title}{cite.label && cite.label !== cite.title && ` (${cite.label})`}, {t.page} {cite.page}
                        </a>
                      </figcaption>
                    </figure>
                  ))}
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </section>
  );
}

function Find({ blocked, lang }: { blocked: boolean; lang: Lang }) {
  const t = area(lang, troLy);
  const [{ busy, data, error }, run] = useRequest<Found>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const question = String(new FormData(event.currentTarget).get('question'));
    void run(() => send<Found>(lang, 'POST', 'find', { question }));
  };
  return (
    <section className={styles.part} aria-labelledby="tim">
      <h2 id="tim">{t.findHeading}</h2>
      <form className={styles.form} onSubmit={submit}>
        <label>{t.findLabel}
          <input type="text" name="question" required minLength={3} maxLength={200} />
        </label>
        <button type="submit" className="button primary" disabled={busy || blocked}>{t.find}</button>
      </form>
      <div role="status" aria-atomic="false">
        {busy && <p className="muted">{t.searchingDocs}</p>}
        {error && <p className="notice">{error}</p>}
        {data?.status === 'refused' && <p className="notice">{t.refused[data.reason]}</p>}
        {data?.status === 'unknown' && <p className="notice">{t.noDocs}</p>}
        {data?.status === 'found' && (
          <div className={styles.found}>
            {data.queries.length > 0 && <p className="muted">{t.searchedBy} {data.queries.join(', ')}</p>}
            {data.results.some((result) => result.reason) && <p className="tag shelf">{t.aiNote}</p>}
            <ul>
              {data.results.map((result) => (
                <li key={result.id}>
                  <a href={documentPath(result.id, result.title, lang)}>{result.title}</a>
                  <p className="muted">
                    {[result.authors.slice(0, 3).join('; '), result.publishedYear, kindLabel(result.kind, lang), languageLabel(result.language, lang)].filter(Boolean).join(' · ')}
                  </p>
                  {result.reason && <p><strong>{t.why}</strong> {result.reason}</p>}
                  {result.quote && <blockquote>“{result.quote}”</blockquote>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function Toggle({ course, onChange, lang }: { course: Course; onChange: (id: string, off: boolean) => void; lang: Lang }) {
  const t = area(lang, troLy);
  const [{ busy, error }, run] = useRequest<void>();
  const toggle = (enabled: boolean) =>
    void run(async () => {
      const { off } = await send<{ off: boolean }>(lang, 'PUT', `courses/${course.id}`, { enabled });
      onChange(course.id, off);
    });
  return (
    <div>
      <label className={styles.toggle}>
        <input type="checkbox" role="switch" checked={!course.off} disabled={busy} onChange={(event) => toggle(event.target.checked)} />
        <span>{courseName(course)}: {course.off ? t.stateOff : t.stateOn}</span>
      </label>
      {error && <p className="notice" role="alert">{error}</p>}
    </div>
  );
}
