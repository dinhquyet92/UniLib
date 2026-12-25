'use client';

import { type FormEvent, useState } from 'react';
import { documentPath, kindLabel, languageLabel } from '../../lib/labels';
import styles from './tro-ly.module.css';
import { type Answer, type AssistantState, type Course, type Found, REFUSED } from './types';

const AI_NOTE = 'Nội dung do AI tạo, hãy mở nguồn để kiểm tra';
const courseName = (course: Course) => `${course.code} · ${course.title.vi ?? course.title.en ?? ''}`;

/** Gọi qua route của web: mã truy cập ở lại phía máy chủ. Ném Error với lời báo cho người dùng. */
async function send<T>(method: 'POST' | 'PUT', path: string, body: object): Promise<T> {
  const response = await fetch(`/api/tro-ly/${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-unilib': '1' },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (response?.ok) return (await response.json()) as T;
  if (response?.status === 401) throw new Error('Phiên đăng nhập đã hết. Hãy tải lại trang để đăng nhập.');
  const problem = response && response.status < 500 ? ((await response.json().catch(() => null)) as { message?: unknown } | null) : null;
  throw new Error(typeof problem?.message === 'string' ? problem.message : 'Chưa làm được, hãy thử lại sau ít phút.');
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

export function Assistant({ budget, courses: initial }: Pick<AssistantState, 'budget' | 'courses'>) {
  const [courses, setCourses] = useState(initial);
  const spent = !budget.ok && budget.reason ? REFUSED[budget.reason] : null;
  const teaching = courses.filter((course) => course.teaching);
  const setOff = (id: string, off: boolean) => setCourses((list) => list.map((c) => (c.id === id ? { ...c, off } : c)));
  return (
    <>
      {spent && <p className="notice" role="status">{spent}</p>}
      <p className="muted">Đừng gõ tên, mã số của bạn hay người khác vào câu hỏi.</p>
      <Ask courses={courses} blocked={!budget.ok} />
      <Find blocked={!budget.ok} />
      {teaching.length > 0 && (
        <section className={styles.part} aria-labelledby="hoc-phan-day">
          <h2 id="hoc-phan-day">Học phần bạn dạy</h2>
          <p className="muted">Bỏ chọn để tắt trợ lý AI trên học liệu của học phần. Tắt là tắt cho mọi lớp của học phần đó.</p>
          {teaching.map((course) => <Toggle key={course.id} course={course} onChange={setOff} />)}
        </section>
      )}
    </>
  );
}

function Ask({ courses, blocked }: { courses: readonly Course[]; blocked: boolean }) {
  const [courseId, setCourseId] = useState('');
  const [{ busy, data, error }, run] = useRequest<Answer>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const question = String(new FormData(event.currentTarget).get('question'));
    void run(() => send<Answer>('POST', 'ask', { question, ...(courseId && { courseId }) }));
  };
  return (
    <section className={styles.part} aria-labelledby="hoi">
      <h2 id="hoi">Hỏi trên học liệu của môn</h2>
      <form className={styles.form} onSubmit={submit}>
        <label>Học phần
          <select value={courseId} onChange={(event) => setCourseId(event.target.value)}>
            <option value="">Tất cả học phần của bạn</option>
            {courses.map((course) => (
              <option key={course.id} value={course.id} disabled={course.off}>
                {courseName(course)}{course.off && ' (trợ lý đang tắt)'}
              </option>
            ))}
          </select>
        </label>
        <label>Câu hỏi
          <textarea name="question" rows={3} required minLength={3} maxLength={500} />
        </label>
        <button type="submit" className="button primary" disabled={busy || blocked}>Hỏi</button>
      </form>
      <div role="status" aria-atomic="false">
        {busy && <p className="muted">Đang tìm câu trả lời…</p>}
        {error && <p className="notice">{error}</p>}
        {data?.status === 'refused' && <p className="notice">{REFUSED[data.reason]}</p>}
        {data?.status === 'unknown' && <p className="notice">Không tìm thấy câu trả lời trong học liệu. Bạn có thể hỏi thủ thư.</p>}
        {data?.status === 'answered' && (
          <div className={styles.answer}>
            <p className="tag shelf">{AI_NOTE}</p>
            <ol>
              {data.claims.map((claim, i) => (
                <li key={i}>
                  <p>{claim.text}</p>
                  {claim.citations.map((cite, n) => (
                    <figure key={n}>
                      <blockquote>“{cite.quote}”</blockquote>
                      <figcaption>
                        <a href={`/vi/doc/${cite.objectId}?trang=${cite.page}`}>
                          {cite.title}{cite.label && cite.label !== cite.title && ` (${cite.label})`}, trang {cite.page}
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

function Find({ blocked }: { blocked: boolean }) {
  const [{ busy, data, error }, run] = useRequest<Found>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const question = String(new FormData(event.currentTarget).get('question'));
    void run(() => send<Found>('POST', 'find', { question }));
  };
  return (
    <section className={styles.part} aria-labelledby="tim">
      <h2 id="tim">Tìm tài liệu bằng câu hỏi</h2>
      <form className={styles.form} onSubmit={submit}>
        <label>Bạn cần tài liệu về điều gì?
          <input type="text" name="question" required minLength={3} maxLength={200} />
        </label>
        <button type="submit" className="button primary" disabled={busy || blocked}>Tìm</button>
      </form>
      <div role="status" aria-atomic="false">
        {busy && <p className="muted">Đang tìm tài liệu…</p>}
        {error && <p className="notice">{error}</p>}
        {data?.status === 'refused' && <p className="notice">{REFUSED[data.reason]}</p>}
        {data?.status === 'unknown' && <p className="notice">Chưa tìm thấy tài liệu phù hợp. Hãy hỏi cách khác hoặc hỏi thủ thư.</p>}
        {data?.status === 'found' && (
          <div className={styles.found}>
            {data.queries.length > 0 && <p className="muted">Đã tìm theo: {data.queries.join(', ')}</p>}
            {data.results.some((result) => result.reason) && <p className="tag shelf">{AI_NOTE}</p>}
            <ul>
              {data.results.map((result) => (
                <li key={result.id}>
                  <a href={documentPath(result.id, result.title)}>{result.title}</a>
                  <p className="muted">
                    {[result.authors.slice(0, 3).join('; '), result.publishedYear, kindLabel(result.kind), languageLabel(result.language)].filter(Boolean).join(' · ')}
                  </p>
                  {result.reason && <p><strong>Vì sao phù hợp:</strong> {result.reason}</p>}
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

function Toggle({ course, onChange }: { course: Course; onChange: (id: string, off: boolean) => void }) {
  const [{ busy, error }, run] = useRequest<void>();
  const toggle = (enabled: boolean) =>
    void run(async () => {
      const { off } = await send<{ off: boolean }>('PUT', `courses/${course.id}`, { enabled });
      onChange(course.id, off);
    });
  return (
    <div>
      <label className={styles.toggle}>
        <input type="checkbox" role="switch" checked={!course.off} disabled={busy} onChange={(event) => toggle(event.target.checked)} />
        <span>{courseName(course)}: {course.off ? 'đang tắt' : 'đang bật'}</span>
      </label>
      {error && <p className="notice" role="alert">{error}</p>}
    </div>
  );
}
