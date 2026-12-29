'use client';

import { useState } from 'react';
import { area, type Lang, locale } from '../i18n';
import { luanVan } from '../i18n/areas/luan-van';
import { type PeriodView, type Problem, send, type SubmissionView, when } from '../lib/submissions';

/** Người nộp đề nghị hoặc rút đề nghị hạn chế công bố; giảng viên hướng dẫn xác nhận. Không có gì để làm hay để xem thì không hiện. */
export function SubmissionRestrictionPanel({ view, lang, onDone, onProblem }: {
  view: SubmissionView; lang: Lang; onDone: (view: SubmissionView, text: string) => void; onProblem: (problem: Problem) => void;
}) {
  const t = area(lang, luanVan);
  const { restriction, can } = view;
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<'fulltext' | 'hidden'>('fulltext');
  const [basis, setBasis] = useState('');
  const [documentRef, setDocumentRef] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  if (!restriction && !can.proposeRestriction) return null;

  async function act(path: string, body: object, done: string) {
    setBusy(true);
    const sent = await send<SubmissionView>('POST', `${view.id}/restriction${path}`, body);
    setBusy(false);
    setErrors(sent.ok ? {} : (sent.problem.fields ?? {}));
    if (!sent.ok) return onProblem(sent.problem);
    setOpen(false);
    setNote('');
    onDone(sent.data, done);
  }
  const choice = (value: 'fulltext' | 'hidden', label: string, hint: string) => (
    <label className="lv-choice">
      <input type="radio" name="lv-han-che" checked={kind === value} onChange={() => setKind(value)} />
      <span><strong>{label}</strong><span className="muted">{hint}</span></span>
    </label>
  );
  const aria = (id: string, key: string, hint = false) => ({
    id, 'aria-invalid': errors[key] ? (true as const) : undefined,
    'aria-describedby': [errors[key] && `${id}-loi`, hint && `${id}-y`].filter(Boolean).join(' ') || undefined,
  });
  const wrong = (id: string, key: string) => errors[key] && <p className="lv-error" id={`${id}-loi`}>{errors[key]}</p>;

  return (
    <section aria-labelledby="lv-han-che">
      <h2 id="lv-han-che">{t.rTitle}</h2>
      {restriction && (
        <>
          <p>
            <strong>{t.rStates[restriction.state]}</strong> · {restriction.kind === 'hidden' ? t.rHidden : t.rFulltext}
            {restriction.reviewOn && ` · ${t.rReview(new Intl.DateTimeFormat(locale(lang), { timeZone: 'UTC' }).format(new Date(restriction.reviewOn)))}`}
          </p>
          {restriction.basis && <p style={{ whiteSpace: 'pre-wrap' }}>{t.rBasis}: {restriction.basis}</p>}
          {restriction.documentRef && <p>{t.rDocument}: {restriction.documentRef}</p>}
          {restriction.note && <p style={{ whiteSpace: 'pre-wrap' }}>{t.rNoteLabel}{restriction.note}</p>}
        </>
      )}
      {can.cancelRestriction && <button type="button" disabled={busy} onClick={() => void act('/cancel', {}, t.rCancelled)}>{t.rCancel}</button>}
      {can.confirmRestriction && (
        <>
          <div className="lv-field">
            <label htmlFor="lv-hc-ghi-chu">{t.rNote}</label>
            <textarea {...aria('lv-hc-ghi-chu', 'note')} rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
            {wrong('lv-hc-ghi-chu', 'note')}
          </div>
          <div className="lv-row">
            <button type="button" className="main" disabled={busy} onClick={() => void act('/confirm', { decision: 'confirm', note }, t.rConfirmed)}>{t.rConfirm}</button>
            <button type="button" disabled={busy} onClick={() => void act('/confirm', { decision: 'decline', note }, t.rDeclined)}>{t.rDecline}</button>
          </div>
        </>
      )}
      {can.proposeRestriction && <p className="muted">{t.rIntro}</p>}
      {can.proposeRestriction && !open && <button type="button" onClick={() => setOpen(true)}>{t.rOpen}</button>}
      {can.proposeRestriction && open && (
        <>
          <fieldset>
            <legend>{t.rKind}</legend>
            {choice('fulltext', t.rFulltext, t.rFulltextHint)}
            {choice('hidden', t.rHidden, t.rHiddenHint)}
          </fieldset>
          <div className="lv-field">
            <label htmlFor="lv-hc-can-cu">{t.rBasis}</label>
            <textarea {...aria('lv-hc-can-cu', 'basis', true)} rows={4} maxLength={2000} value={basis} onChange={(e) => setBasis(e.target.value)} />
            {wrong('lv-hc-can-cu', 'basis')}
            <p className="lv-hint" id="lv-hc-can-cu-y">{t.rBasisHint}</p>
          </div>
          <div className="lv-field">
            <label htmlFor="lv-hc-van-ban">{t.rDocument}</label>
            <input {...aria('lv-hc-van-ban', 'documentRef')} value={documentRef} maxLength={200} onChange={(e) => setDocumentRef(e.target.value)} />
            {wrong('lv-hc-van-ban', 'documentRef')}
          </div>
          <div className="lv-row">
            <button type="button" className="main" disabled={busy} onClick={() => void act('', { kind, basis, documentRef }, t.rSent)}>{t.rSend}</button>
            <button type="button" disabled={busy} onClick={() => { setOpen(false); setErrors({}); }}>{t.cancel}</button>
          </div>
        </>
      )}
    </section>
  );
}

/** Bộ đếm cho người nộp xem. */
export function PeriodStatus({ period, lang }: { period: PeriodView; lang: Lang }) {
  const t = area(lang, luanVan);
  return (
    <section aria-labelledby="lv-cong-khai">
      <h2 id="lv-cong-khai">{t.pTitle}</h2>
      <p><strong>{t.pStates[period.status]}.</strong> {t.pReasons[period.reason]}</p>
      {period.status === 'counting' && period.openedAt && period.dueAt && <p>{t.pDue(when(period.openedAt, lang), when(period.dueAt, lang), period.daysLeft ?? 0)}</p>}
      {period.metAt && <p>{t.pMet(when(period.metAt, lang))}</p>}
      {period.status !== 'not_applicable' && <p className="lv-hint">{t.pUnverified}</p>}
    </section>
  );
}
