'use client';

import { type FormEvent, useState } from 'react';
import { day, type PublicationRule, type RuleList, spanOf } from '../lib/restrictions';
import { explain, type Problem, sendTo } from '../lib/send';
import { DEGREES } from '../lib/submissions';
import { Field, Options } from './field';

interface Draft { degree: string; effectiveFrom: string; months: string; minDays: string; basis: string; verified: boolean }
const empty: Draft = { degree: '', effectiveFrom: '', months: '1', minDays: '30', basis: '', verified: false };
const draftOf = (rule: PublicationRule): Draft => ({ ...rule, months: String(rule.months), minDays: String(rule.minDays) });
/** Chữ không phải số thì gửi -1 để API báo sai đúng ô. */
const count = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : -1);
const bodyOf = (draft: Draft) => ({
  degree: draft.degree, effectiveFrom: draft.effectiveFrom, months: count(draft.months), minDays: count(draft.minDays), basis: draft.basis, verified: draft.verified,
});

/** Quy tắc thời gian công khai theo bậc. Quy tắc nạp sẵn mang nhãn "Chưa xác minh" cho tới khi trường đối chiếu văn bản. */
export function PublicationRulesEditor({ initial }: { initial: RuleList }) {
  const [view, setView] = useState(initial);
  const [draft, setDraft] = useState(empty);
  const [editing, setEditing] = useState<PublicationRule | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(method: 'POST' | 'PUT', path: string, body: object, done: string) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setMessage('');
    const sent = await sendTo<RuleList>('quy-tac-cong-khai', method, path, body);
    setBusy(false);
    if (!sent.ok) return setProblem(sent.problem);
    setView(sent.data);
    setDraft(empty);
    setEditing(null);
    setMessage(done);
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (editing) void run('PUT', editing.id, { ...bodyOf(draft), enabled: editing.enabled, version: editing.version }, 'Đã sửa quy tắc.');
    else void run('POST', 'new', { ...bodyOf(draft), enabled: true }, 'Đã thêm quy tắc.');
  };
  const nameOf = (rule: PublicationRule) => `${DEGREES[rule.degree] ?? rule.degree} từ ${day(rule.effectiveFrom)}`;
  const errors = problem?.fields ?? {};
  const set = (change: Partial<Draft>) => setDraft({ ...draft, ...change });
  return (
    <>
      {view.rules.some((rule) => rule.enabled && !rule.verified) && (
        <p className="panel tinted">
          Có quy tắc chưa xác minh: số tháng, số ngày và ngày áp dụng chưa được đối chiếu với nguyên văn văn bản. Hãy đối chiếu trước khi
          dựa vào kết quả đếm, rồi sửa quy tắc và đánh dấu đã đối chiếu.
        </p>
      )}
      <section className="panel" aria-labelledby="qt-danh-sach">
        <h2 id="qt-danh-sach">{view.rules.length} quy tắc</h2>
        <p role="status" className="good">{message}</p>
        {view.rules.length === 0 ? <p className="muted">Chưa có quy tắc nào nên hệ thống không đếm.</p> : (
          <ul className="records">
            {view.rules.map((rule) => (
              <li key={rule.id}>
                <div>
                  <h3>
                    {nameOf(rule)} {!rule.verified && <span className="tag staff">Chưa xác minh</span>} {!rule.enabled && <span className="tag">Đã tắt</span>}
                  </h3>
                  <p>{spanOf(rule)} · Căn cứ: {rule.basis}</p>
                </div>
                <div className="row-buttons">
                  <button type="button" disabled={busy} aria-label={`Sửa quy tắc ${nameOf(rule)}`}
                    onClick={() => { setEditing(rule); setDraft(draftOf(rule)); setProblem(null); document.getElementById('qt-bac')?.focus(); }}>
                    Sửa
                  </button>
                  <button type="button" disabled={busy} aria-label={`${rule.enabled ? 'Tắt' : 'Bật'} quy tắc ${nameOf(rule)}`}
                    onClick={() => void run('PUT', rule.id, { ...rule, enabled: !rule.enabled }, rule.enabled ? 'Đã tắt quy tắc.' : 'Đã bật quy tắc.')}>
                    {rule.enabled ? 'Tắt' : 'Bật'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel tinted" aria-labelledby="qt-them">
        <h2 id="qt-them">{editing ? `Sửa quy tắc ${nameOf(editing)}` : 'Thêm quy tắc'}</h2>
        <form onSubmit={submit} noValidate>
          <div className="grid">
            <Field id="qt-bac" label="Bậc" error={errors.degree}>
              {(aria) => (
                <select {...aria} value={draft.degree} onChange={(e) => set({ degree: e.target.value })}>
                  <option value="">Chọn bậc</option>
                  <Options from={DEGREES} />
                </select>
              )}
            </Field>
            <Field id="qt-tu" label="Áp dụng cho khoá có thông báo tuyển sinh từ ngày" error={errors.effectiveFrom}>
              {(aria) => <input {...aria} type="date" value={draft.effectiveFrom} onChange={(e) => set({ effectiveFrom: e.target.value })} />}
            </Field>
            <Field id="qt-thang" label="Số tháng" error={errors.months}>
              {(aria) => <input {...aria} inputMode="numeric" maxLength={3} value={draft.months} onChange={(e) => set({ months: e.target.value })} />}
            </Field>
            <Field id="qt-ngay" label="Và ít nhất số ngày" error={errors.minDays} hint="Hệ thống lấy mốc muộn hơn.">
              {(aria) => <input {...aria} inputMode="numeric" maxLength={4} value={draft.minDays} onChange={(e) => set({ minDays: e.target.value })} />}
            </Field>
            <div className="full">
              <Field id="qt-can-cu" label="Căn cứ" error={errors.basis} hint="Số hiệu văn bản hoặc quy chế của trường.">
                {(aria) => <input {...aria} value={draft.basis} maxLength={500} onChange={(e) => set({ basis: e.target.value })} />}
              </Field>
            </div>
          </div>
          <div className="checks">
            <label>
              <input type="checkbox" checked={draft.verified} onChange={(e) => set({ verified: e.target.checked })} />
              <span>Đã đối chiếu với nguyên văn văn bản</span>
            </label>
          </div>
          {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
          <div className="row-buttons">
            <button type="submit" className="main" disabled={busy}>{editing ? 'Lưu' : 'Thêm quy tắc'}</button>
            {editing && <button type="button" onClick={() => { setEditing(null); setDraft(empty); setProblem(null); }}>Thôi</button>}
          </div>
        </form>
      </section>
    </>
  );
}
