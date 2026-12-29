'use client';

import { type FormEvent, useEffect, useState } from 'react';
import { area, type Lang, locale } from '../../i18n';
import { deNghiMua } from '../../i18n/areas/de-nghi-mua';

type Fields = Record<string, string>;
interface Problem { status: number; code?: string; fields?: Fields; [key: string]: unknown }
interface Match { id: string; title: string; kind: string }

const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
const BLANK = { kind: 'book', title: '', author: '', publisher: '', publishedYear: '', identifier: '', url: '', reason: '' };

async function call(method: 'GET' | 'POST', path: string, body?: object): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; problem: Problem }> {
  try {
    const response = await fetch(`/api/de-nghi-mua${path}`, {
      method,
      headers: { 'x-unilib': '1', ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, data } : { ok: false, problem: { ...data, status: response.status } };
  } catch {
    return { ok: false, problem: { status: 0 } };
  }
}

/** Câu báo lỗi theo mã của API, viết theo ngôn ngữ giao diện (lời báo của API là tiếng Việt). */
function explain(problem: Problem, lang: Lang): string {
  const t = area(lang, deNghiMua);
  const day = (value: unknown) => new Intl.DateTimeFormat(locale(lang), { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short' }).format(new Date(String(value)));
  if (problem.status === 0) return t.errors.network;
  if (problem.status === 401) return t.errors.login;
  if (problem.code === 'limit_reached') {
    return problem.reason === 'pending'
      ? t.limitPending(Number(problem.pendingLimit))
      : t.limitWindow(Number(problem.windowLimit), Number(problem.windowDays), day(problem.nextAt));
  }
  if (problem.code === 'duplicate_recent') {
    const earlier = problem.earlier as { createdAt: string };
    return t.duplicateRecent(day(earlier.createdAt), day(problem.nextAt));
  }
  if (problem.code && problem.code in t.errors) return t.errors[problem.code as keyof typeof t.errors];
  return t.errors.other;
}

export function SuggestForm({ lang }: { lang: Lang }) {
  const t = area(lang, deNghiMua);
  const [form, setForm] = useState(BLANK);
  const [needCopies, setNeedCopies] = useState(false);
  const [key, setKey] = useState(newKey); // gửi lại cùng một lần bấm thì không tạo hai đề nghị
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Fields>({});
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState(false);
  const [matches, setMatches] = useState<Match[]>([]);

  // Gõ ISBN/ISSN hay nhan đề thì hỏi thư viện đã có chưa, sau khi ngừng gõ nửa giây.
  useEffect(() => {
    if (!form.identifier.trim() && form.title.trim().length < 6) { setMatches([]); return; }
    const timer = setTimeout(async () => {
      const query = new URLSearchParams({ kind: form.kind, identifier: form.identifier, title: form.title });
      const reply = await call('GET', `/check?${query}`);
      if (reply.ok) setMatches((reply.data.matches as Match[]) ?? []);
    }, 500);
    return () => clearTimeout(timer);
  }, [form.kind, form.identifier, form.title]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setDone(false);
    const reply = await call('POST', '', { ...form, publishedYear: form.publishedYear || null, needCopies, requestKey: key });
    setBusy(false);
    if (reply.ok) {
      setForm(BLANK); setNeedCopies(false); setErrors({}); setProblem(''); setMatches([]); setKey(newKey()); setDone(true);
      window.location.assign('/tai-khoan/de-nghi-mua?da-gui=1');
      return;
    }
    setErrors(reply.problem.fields ?? {});
    setProblem(reply.problem.fields ? '' : explain(reply.problem, lang));
  }

  const field = (name: keyof typeof BLANK, label: string, more: { hint?: string; inputMode?: 'numeric'; required?: boolean } = {}) => (
    <div className="dn-field">
      <label htmlFor={`dn-${name}`}>{label}</label>
      <input id={`dn-${name}`} value={form[name]} inputMode={more.inputMode} autoComplete="off" required={more.required}
        aria-invalid={errors[name] ? true : undefined} aria-describedby={[errors[name] && `dn-${name}-loi`, more.hint && `dn-${name}-y`].filter(Boolean).join(' ') || undefined}
        onChange={(e) => setForm({ ...form, [name]: e.target.value })} />
      {errors[name] && <p className="dn-error" id={`dn-${name}-loi`}>{errors[name]}</p>}
      {more.hint && <p className="muted" id={`dn-${name}-y`}>{more.hint}</p>}
    </div>
  );

  return (
    <form onSubmit={submit} noValidate className="dn-form" aria-labelledby="dn-form-ten">
      <h2 id="dn-form-ten">{t.formTitle}</h2>
      <div className="dn-field">
        <label htmlFor="dn-kind">{t.kind}</label>
        <select id="dn-kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
          {(Object.keys(t.kinds) as (keyof typeof t.kinds)[]).map((value) => <option key={value} value={value}>{t.kinds[value]}</option>)}
        </select>
      </div>
      {field('title', t.titleField, { required: true })}
      {field('author', t.author)}
      {field('publisher', t.publisher)}
      {field('publishedYear', t.year, { inputMode: 'numeric' })}
      {field('identifier', t.identifier, { hint: t.identifierHint })}
      {matches.length > 0 && (
        <div className="dn-have" role="status">
          <h3>{t.haveTitle}</h3>
          <p>{t.haveHelp}</p>
          <ul>{matches.map((m) => <li key={m.id}><a href={`/${lang}/tai-lieu/${m.id}`}>{m.title}</a></li>)}</ul>
          <label className="dn-check"><input type="checkbox" checked={needCopies} onChange={(e) => setNeedCopies(e.target.checked)} /> {t.needCopies}</label>
        </div>
      )}
      {field('url', t.link)}
      <div className="dn-field">
        <label htmlFor="dn-reason">{t.reason}</label>
        <textarea id="dn-reason" rows={4} maxLength={500} value={form.reason} aria-describedby="dn-reason-y" onChange={(e) => setForm({ ...form, reason: e.target.value })} />
        <p className="muted" id="dn-reason-y">{t.reasonHint}</p>
      </div>
      {problem && <p className="dn-error" role="alert">{problem}</p>}
      {done && <p role="status">{t.sent}</p>}
      <button type="submit" className="main" disabled={busy}>{busy ? t.sending : t.submit}</button>
    </form>
  );
}

export function WithdrawButton({ id, lang }: { id: string; lang: Lang }) {
  const t = area(lang, deNghiMua);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  async function withdraw() {
    setBusy(true);
    const reply = await call('POST', `/${id}/withdraw`, {});
    if (reply.ok) return window.location.reload();
    setBusy(false);
    setProblem(explain(reply.problem, lang));
  }
  return (
    <>
      <button type="button" disabled={busy} onClick={withdraw}>{t.withdraw}</button>
      {problem && <span className="dn-error" role="alert">{problem}</span>}
    </>
  );
}
