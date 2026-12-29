'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { area, type Lang } from '../i18n';
import { luanVan } from '../i18n/areas/luan-van';
import {
  checkFile, explain, type Problem, send, sizeOf, stateLabel, type SubmissionMetadata, type SubmissionView, TONES, transfer, type Upload, when,
} from '../lib/submissions';
import { PeriodStatus, SubmissionRestrictionPanel } from './submission-restriction';

interface Draft {
  title: string; subtitle: string; language: 'vi' | 'en'; year: string; orgUnit: string; program: string;
  keywords: string; vi: string; en: string; advisorEmail: string;
}
const toDraft = (view: SubmissionView): Draft => ({
  title: view.metadata.title, subtitle: view.metadata.subtitle ?? '', language: view.metadata.language, year: view.metadata.year?.toString() ?? '',
  orgUnit: view.metadata.orgUnit ?? '', program: view.metadata.program ?? '', keywords: view.metadata.keywords.join('; '),
  vi: view.metadata.abstract.vi ?? '', en: view.metadata.abstract.en ?? '', advisorEmail: view.advisor?.email ?? '',
});
const toMetadata = (d: Draft): SubmissionMetadata => ({
  title: d.title, subtitle: d.subtitle || null, language: d.language, year: /^\d{4}$/.test(d.year.trim()) ? Number(d.year) : null,
  abstract: { vi: d.vi || null, en: d.en || null }, keywords: d.keywords.split(/[;\n]/).map((k) => k.trim()).filter(Boolean),
  orgUnit: d.orgUnit || null, program: d.program || null,
});
const BUSY_UPLOADS: Upload['state'][] = ['receiving', 'queued', 'scanning', 'storing'];

/** Người nộp soạn, tải tệp và nộp; giảng viên hướng dẫn đọc và quyết. Cùng một trang, phần dưới đổi theo người xem. */
export function SubmissionEditor({ initial, lang }: { initial: SubmissionView; lang: Lang }) {
  const t = area(lang, luanVan);
  const [view, setView] = useState(initial);
  const [draft, setDraft] = useState(() => toDraft(initial));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ good: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = JSON.stringify(draft) !== JSON.stringify(toDraft(view));
  const scanning = view.uploads.some(({ state }) => BUSY_UPLOADS.includes(state));

  // Tệp đang quét: hỏi lại máy chủ cho tới khi xong.
  useEffect(() => {
    if (!scanning) return;
    const timer = setInterval(async () => {
      const sent = await send<SubmissionView>('GET', view.id);
      if (sent.ok) setView((old) => ({ ...sent.data, version: Math.max(old.version, sent.data.version) }));
    }, 3_000);
    return () => clearInterval(timer);
  }, [scanning, view.id]);

  function took(problem: Problem) {
    if (problem.code === 'conflict' && problem.current) setView(problem.current as SubmissionView);
    setErrors(problem.fields ?? {});
    setMessage({ good: false, text: explain(problem, lang) });
  }

  async function save(): Promise<SubmissionView | null> {
    const sent = await send<SubmissionView>('PUT', view.id, { metadata: toMetadata(draft), advisorEmail: draft.advisorEmail.trim(), version: view.version });
    if (!sent.ok) {
      took(sent.problem);
      return null;
    }
    setView(sent.data);
    setDraft(toDraft(sent.data));
    setErrors({});
    return sent.data;
  }

  async function run(job: () => Promise<string | null>) {
    setBusy(true);
    setMessage(null);
    const text = await job();
    setBusy(false);
    if (text) setMessage({ good: true, text });
  }

  const field = (key: keyof Draft, label: string, options: { hint?: string; rows?: number; errorKey?: string; type?: string; full?: boolean } = {}) => {
    const id = `lv-${key}`;
    const error = errors[options.errorKey ?? key];
    const aria = { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': [error && `${id}-loi`, options.hint && `${id}-y`].filter(Boolean).join(' ') || undefined };
    return (
      <div className={`lv-field${options.full ? ' lv-full' : ''}`}>
        <label htmlFor={id}>{label}</label>
        {options.rows
          ? <textarea {...aria} rows={options.rows} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
          : <input {...aria} type={options.type ?? 'text'} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />}
        {error && <p className="lv-error" id={`${id}-loi`}>{error}</p>}
        {options.hint && <p className="lv-hint" id={`${id}-y`}>{options.hint}</p>}
      </div>
    );
  };
  const latest = view.events.find(({ note }) => note);

  return (
    <>
      <div className="lv-head">
        <h1>{view.metadata.title || t.untitled}</h1>
        <span className={`tag ${TONES[view.state] ?? ''}`}>{stateLabel(view.state, lang)}</span>
      </div>
      <p className="lv-state">{explainState(view, lang)}</p>
      {latest && (view.state === 'changes_requested' || view.state === 'rejected') && (
        <p className="lv-note" role="status"><strong>{t.noteBy(latest.by)}</strong>{'\n'}{latest.note}</p>
      )}

      {view.can.edit ? (
        <section aria-labelledby="lv-thong-tin">
          <h2 id="lv-thong-tin">{t.info}</h2>
          <div className="lv-grid">
            {field('title', t.fTitle, { full: true })}
            {field('subtitle', t.fSubtitle, { full: true, hint: t.optional })}
            <div className="lv-field">
              <label htmlFor="lv-language">{t.fLanguage}</label>
              <select id="lv-language" value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value as 'vi' | 'en' })}>
                <option value="vi">{t.langVi}</option>
                <option value="en">{t.langEn}</option>
              </select>
            </div>
            {field('year', t.fYear, { type: 'text' })}
            {view.units ? <UnitField units={view.units} value={draft.orgUnit} error={errors.orgUnit} lang={lang} onChange={(orgUnit) => setDraft({ ...draft, orgUnit })} /> : field('orgUnit', t.fUnit, { hint: t.unitHint })}
            {field('program', t.fProgram)}
            {field('keywords', t.fKeywords, { full: true, hint: t.keywordsHint })}
            {field('vi', t.fAbstractVi, { full: true, rows: 8, errorKey: 'abstract.vi' })}
            {field('en', t.fAbstractEn, { full: true, rows: 6, errorKey: 'abstract.en', hint: t.abstractEnHint })}
            {field('advisorEmail', t.fAdvisor, { full: true, type: 'email', hint: t.advisorHint })}
          </div>
          <div className="lv-row">
            <button type="button" disabled={busy || !changed} onClick={() => run(async () => ((await save()) ? t.draftSaved : null))}>{t.saveDraft}</button>
            {changed && <span className="muted">{t.unsaved}</span>}
          </div>
        </section>
      ) : (
        <section aria-labelledby="lv-thong-tin">
          <h2 id="lv-thong-tin">{t.info}</h2>
          <Read view={view} lang={lang} />
        </section>
      )}

      <section aria-labelledby="lv-tep">
        <h2 id="lv-tep">{t.fullText}</h2>
        <Files lang={lang} view={view} editable={view.can.edit} error={errors.files} onChange={setView} />
      </section>

      {view.can.submit && (
        <section aria-labelledby="lv-nop">
          <h2 id="lv-nop">{view.state === 'changes_requested' ? t.resubmit : t.submit}</h2>
          <label className="lv-agree">
            <input type="checkbox" id="lv-agree" aria-describedby={errors.agree ? 'lv-agree-loi' : undefined} />
            <span>{t.agree}</span>
          </label>
          {errors.agree && <p className="lv-error" id="lv-agree-loi">{errors.agree}</p>}
          <div className="lv-row">
            <button type="button" className="main" disabled={busy || scanning} onClick={() => run(async () => {
              const current = changed ? await save() : view;
              if (!current) return null;
              const agree = (document.getElementById('lv-agree') as HTMLInputElement).checked;
              const sent = await send<SubmissionView>('POST', `${view.id}/submit`, { agree, version: current.version });
              if (!sent.ok) {
                took(sent.problem);
                return null;
              }
              setView(sent.data);
              setDraft(toDraft(sent.data));
              setErrors({});
              return t.submitted(sent.data.advisor?.name ?? null);
            })}>{view.state === 'changes_requested' ? t.resubmit : t.submitThesis}</button>
            {scanning && <span className="muted">{t.waitScan}</span>}
          </div>
        </section>
      )}

      {view.can.advise && <Advise lang={lang} view={view} onDone={(next) => { setView(next); setMessage({ good: true, text: next.state === 'library_review' ? t.toLibrary : next.state === 'unit_review' ? t.toUnit : t.returnedToStudent }); }} onProblem={took} />}

      <SubmissionRestrictionPanel view={view} lang={lang} onDone={(next, text) => { setView(next); setMessage({ good: true, text }); }} onProblem={took} />
      {view.period && view.state === 'published' && <PeriodStatus period={view.period} lang={lang} />}

      {message && <p className={message.good ? 'lv-ok' : 'lv-alert'} role={message.good ? 'status' : 'alert'}>{message.text}</p>}

      <section aria-labelledby="lv-lich-su">
        <h2 id="lv-lich-su">{t.history}</h2>
        {view.events.length === 0 ? <p className="muted">{t.noHistory}</p> : (
          <ol className="lv-history">
            {view.events.map((event, i) => (
              <li key={i}>
                <strong>{event.by}</strong> · {stateLabel(event.to, lang)} <span className="muted">{when(event.at, lang)}</span>
                {event.note && <p>{event.note}</p>}
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

function explainState(view: SubmissionView, lang: Lang): ReactNode {
  const t = area(lang, luanVan);
  const advisor = view.advisor?.name ?? t.advisorFallback;
  const mine = view.viewer === 'submitter';
  switch (view.state) {
    case 'draft': return t.sDraft;
    case 'advisor_review': return mine ? t.sAdvisorMine(advisor) : t.sAdvisorTheirs;
    case 'unit_review': return mine ? t.sUnitMine(view.unit?.name ?? t.unitFallback) : t.sUnitTheirs;
    case 'library_review': return mine ? t.sLibraryMine : t.sLibraryTheirs;
    case 'changes_requested': return mine ? t.sChangesMine : t.sChangesTheirs;
    case 'approved': return t.sApproved;
    case 'published': return t.sPublished(view.publishedAt ? when(view.publishedAt, lang).split(' ')[0]! : null, view.handle);
    case 'rejected': return t.sRejected;
    default: return stateLabel(view.state, lang);
  }
}

/** Loại phải qua khoa: chọn khoa trong danh mục, chỉ các khoa đã có người duyệt. */
function UnitField({ units, value, error, lang, onChange }: { units: readonly { code: string; name: string }[]; value: string; error?: string; lang: Lang; onChange: (code: string) => void }) {
  const t = area(lang, luanVan);
  const known = units.some(({ code }) => code === value);
  return (
    <div className="lv-field">
      <label htmlFor="lv-orgUnit">{t.fUnit}</label>
      <select id="lv-orgUnit" value={value} aria-invalid={error ? true : undefined} aria-describedby={error ? 'lv-orgUnit-loi lv-orgUnit-y' : 'lv-orgUnit-y'} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t.chooseUnit}</option>
        {value && !known && <option value={value}>{t.unitNotReady(value)}</option>}
        {units.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
      </select>
      {error && <p className="lv-error" id="lv-orgUnit-loi">{error}</p>}
      <p className="lv-hint" id="lv-orgUnit-y">{t.unitReviewHint}</p>
    </div>
  );
}

function Read({ view, lang }: { view: SubmissionView; lang: Lang }) {
  const t = area(lang, luanVan);
  const { metadata: m } = view;
  const rows: [string, string | null][] = [
    [t.rAuthor, `${view.submitter.name}${view.submitter.code ? ` (${view.submitter.code})` : ''}`], [t.rType, view.target.label],
    [t.fSubtitle, m.subtitle], [t.fYear, m.year?.toString() ?? null], [t.fUnit, view.unit?.name ?? m.orgUnit], [t.rProgram, m.program],
    [t.fKeywords, m.keywords.join('; ') || null], [t.rAdvisor, view.advisor?.name ?? null],
    [t.fAbstractVi, m.abstract.vi], [t.fAbstractEn, m.abstract.en],
  ];
  return (
    <dl className="lv-read">
      {rows.filter(([, value]) => value).map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

function Files({ lang, view, editable, error, onChange }: { lang: Lang; view: SubmissionView; editable: boolean; error?: string; onChange: (view: SubmissionView) => void }) {
  const t = area(lang, luanVan);
  const [progress, setProgress] = useState<{ name: string; done: number; total: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const replacing = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const fresh = async () => {
    const sent = await send<SubmissionView>('GET', view.id);
    if (sent.ok) onChange(sent.data);
  };

  async function pick(file: File) {
    setProblem(null);
    const wrong = await checkFile(file, view.limits.maxBytes, lang);
    if (wrong) return setProblem(wrong);
    const objectId = replacing.current;
    const begun = await send<Upload>('POST', `${view.id}/uploads`, {
      fileName: file.name, size: file.size, ...(objectId ? { objectId } : { label: label.trim() || (view.files.length ? t.defaultAppendix : t.defaultFullText) }),
    });
    if (!begun.ok) return setProblem(begun.problem.fields ? Object.values(begun.problem.fields).join('. ') : explain(begun.problem, lang));
    setProgress({ name: file.name, done: 0, total: file.size });
    const outcome = await transfer(begun.data, file, (done) => setProgress({ name: file.name, done, total: file.size }));
    setProgress(null);
    setLabel('');
    if ('problem' in outcome) setProblem(explain(outcome.problem, lang));
    await fresh();
  }
  const choose = (objectId: string | null) => {
    replacing.current = objectId;
    input.current?.click();
  };
  const cancel = async (id: string) => {
    const sent = await send<Upload>('POST', `uploads/${id}/cancel`);
    if (!sent.ok) setProblem(explain(sent.problem, lang));
    await fresh();
  };

  return (
    <>
      {view.files.length === 0 && view.uploads.length === 0 && <p className="muted">{t.noFiles}</p>}
      <ul className="lv-files">
        {view.files.map((file) => {
          const [last] = file.versions;
          return (
            <li key={file.objectId}>
              <div>
                <strong>{file.label}</strong>
                {last && <p>{t.fileInfo(String(last.pages ?? '?'), sizeOf(last.size, lang), when(last.createdAt, lang))}{file.versions.length > 1 && t.fileVersion(last.version)}
                  {last.hasText === false && t.noTextLayer}</p>}
              </div>
              {editable && <button type="button" disabled={!!progress} onClick={() => choose(file.objectId)}>{t.replaceFile}</button>}
              {view.can.advise && <a href={`/${lang}/doc/${file.objectId}`} aria-label={t.readLabel(file.label)}>{t.readFull}</a>}
            </li>
          );
        })}
        {view.uploads.map((upload) => (
          <li key={upload.id}>
            <div>
              <strong>{upload.label}</strong>
              <p>{upload.fileName}: {uploadState(upload, lang)}</p>
            </div>
            {editable && (upload.problem || upload.cancellable) && (
              <button type="button" onClick={() => cancel(upload.id)}>{upload.problem ? t.dismiss : t.cancel}</button>
            )}
          </li>
        ))}
      </ul>
      {progress && (
        <div aria-live="polite">
          <p>{t.sending(progress.name, Math.round((progress.done / progress.total) * 100))}</p>
          <progress max={progress.total} value={progress.done} />
        </div>
      )}
      {editable && !progress && (
        <div className="lv-row">
          {view.files.length > 0 && (
            <div className="lv-field" style={{ flex: '1 1 240px', margin: 0 }}>
              <label htmlFor="lv-nhan">{t.extraName}</label>
              <input id="lv-nhan" value={label} maxLength={100} placeholder={t.defaultAppendix} onChange={(e) => setLabel(e.target.value)} />
            </div>
          )}
          <button type="button" onClick={() => choose(null)} style={{ alignSelf: 'flex-end' }}>{view.files.length ? t.addFile : t.uploadFull}</button>
          <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void pick(file);
          }} />
        </div>
      )}
      {editable && <p className="lv-hint">{t.pdfOnly(view.limits.maxBytes / 1024 / 1024)}</p>}
      {problem && <p className="lv-error" role="alert">{problem}</p>}
      {error && <p className="lv-error" role="alert">{error}</p>}
    </>
  );
}

function uploadState(upload: Upload, lang: Lang): string {
  const t = area(lang, luanVan);
  if (upload.problem) return upload.problem;
  switch (upload.state) {
    case 'receiving': return t.upReceiving;
    case 'queued': case 'scanning': case 'storing': return t.upScanning;
    default: return t.upFailed;
  }
}

function Advise({ lang, view, onDone, onProblem }: { lang: Lang; view: SubmissionView; onDone: (view: SubmissionView) => void; onProblem: (problem: Problem) => void }) {
  const t = area(lang, luanVan);
  const [decision, setDecision] = useState<'approve' | 'changes'>('approve');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    const sent = await send<SubmissionView>('POST', `${view.id}/advisor`, { decision, note, version: view.version });
    setBusy(false);
    if (sent.ok) return onDone(sent.data);
    setError(sent.problem.fields?.note ?? null);
    onProblem(sent.problem);
  }
  return (
    <section aria-labelledby="lv-duyet">
      <h2 id="lv-duyet">{t.adviceTitle}</h2>
      <fieldset>
        <legend className="visually-hidden">{t.decision}</legend>
        <label className="lv-choice">
          <input type="radio" name="lv-quyet" checked={decision === 'approve'} onChange={() => setDecision('approve')} />
          <span><strong>{t.approve}</strong><span className="muted">{t.approveHint}</span></span>
        </label>
        <label className="lv-choice">
          <input type="radio" name="lv-quyet" checked={decision === 'changes'} onChange={() => setDecision('changes')} />
          <span><strong>{t.changes}</strong><span className="muted">{t.changesHint}</span></span>
        </label>
      </fieldset>
      <div className="lv-field">
        <label htmlFor="lv-ghi-chu">{decision === 'changes' ? t.needFix : t.noteOptional}</label>
        <textarea id="lv-ghi-chu" rows={4} maxLength={4000} value={note} aria-invalid={error ? true : undefined} onChange={(e) => setNote(e.target.value)} />
        {error && <p className="lv-error">{error}</p>}
      </div>
      <button type="button" className="main" disabled={busy} onClick={go}>{decision === 'approve' ? t.approveBtn : t.returnBtn}</button>
    </section>
  );
}
