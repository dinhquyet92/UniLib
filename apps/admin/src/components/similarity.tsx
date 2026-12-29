'use client';

import { type FormEvent, useState } from 'react';
import { when } from '../lib/cataloging';
import { day } from '../lib/restrictions';
import { explain, type Problem, sendTo } from '../lib/send';
import type { Similarity, SubmissionView } from '../lib/submissions';
import { Field } from './field';

const percent = (value: number) => `${value.toLocaleString('vi-VN', { maximumFractionDigits: 2 })}%`;

export function SimilarityList({ checks }: { checks: readonly Similarity[] }) {
  if (checks.length === 0) return <p className="muted">Chưa có kết quả nào.</p>;
  return (
    <ul className="online">
      {checks.map((check) => (
        <li key={check.id}>
          <h3>{percent(check.percent)} theo {check.tool}{check.outdated && <> <span className="tag staff">Toàn văn đã thay sau lần kiểm</span></>}</h3>
          <p style={{ whiteSpace: 'pre-wrap' }}>{check.conclusion}</p>
          <p className="muted">Kiểm ngày {day(check.checkedOn)}{check.reportRef && ` · Báo cáo số ${check.reportRef}`} · {check.by} nhập {when(check.at)}</p>
        </li>
      ))}
    </ul>
  );
}

const empty = { tool: '', reportRef: '', percent: '', conclusion: '', checkedOn: '' };

/** Phần "Trùng lặp": thủ thư chạy công cụ của trường ở ngoài rồi nhập kết quả. Không gửi tệp đi đâu. */
export function SimilarityPanel({ view, onSaved }: { view: SubmissionView; onSaved: (next: SubmissionView) => void }) {
  const [values, setValues] = useState(empty);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const errors = problem?.fields ?? {};
  const set = (change: Partial<typeof empty>) => setValues({ ...values, ...change });
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setSaved(false);
    const share = values.percent.trim().replace(',', '.');
    const sent = await sendTo<SubmissionView>('luan-van', 'POST', `${view.id}/similarity`, { ...values, percent: share ? Number(share) : null });
    setBusy(false);
    if (!sent.ok) return setProblem(sent.problem);
    setValues(empty);
    setSaved(true);
    onSaved(sent.data);
  }
  const blocked = view.restriction && ['proposed', 'confirmed', 'active'].includes(view.restriction.state);
  return (
    <section className="panel" aria-labelledby="lv-trung-lap">
      <h2 id="lv-trung-lap">Trùng lặp</h2>
      <p className="muted">Tỷ lệ chỉ để người duyệt xem xét. Hệ thống không tự từ chối bản nộp nào vì tỷ lệ cao.</p>
      <SimilarityList checks={view.similarity ?? []} />
      <p role="status" className="good">{saved && 'Đã lưu kết quả kiểm trùng lặp.'}</p>
      {blocked && <p className="notice">Đề tài có hạn chế công bố hoặc đang đề nghị hạn chế, nên không đưa ra công cụ kiểm trùng lặp bên ngoài và không nhập kết quả tại đây.</p>}
      {view.can.recordSimilarity && (
        <details>
          <summary>Nhập kết quả</summary>
          <form onSubmit={save} noValidate>
            <div className="grid">
              <Field id="tl-cong-cu" label="Tên công cụ" error={errors.tool}>
                {(aria) => <input {...aria} value={values.tool} maxLength={200} onChange={(e) => set({ tool: e.target.value })} />}
              </Field>
              <Field id="tl-so" label="Số báo cáo" error={errors.reportRef} hint="Để trống nếu không có.">
                {(aria) => <input {...aria} value={values.reportRef} maxLength={200} autoComplete="off" onChange={(e) => set({ reportRef: e.target.value })} />}
              </Field>
              <Field id="tl-ty-le" label="Tỷ lệ trùng (%)" error={errors.percent}>
                {(aria) => <input {...aria} value={values.percent} inputMode="decimal" maxLength={6} autoComplete="off" onChange={(e) => set({ percent: e.target.value })} />}
              </Field>
              <Field id="tl-ngay" label="Ngày kiểm" error={errors.checkedOn}>
                {(aria) => <input {...aria} type="date" max={view.limits.today} value={values.checkedOn} onChange={(e) => set({ checkedOn: e.target.value })} />}
              </Field>
              <div className="full">
                <Field id="tl-ket-luan" label="Kết luận của người xem báo cáo" error={errors.conclusion} hint="Ví dụ phần trùng nằm ở đâu, có trích nguồn không.">
                  {(aria) => <textarea {...aria} rows={3} maxLength={2000} value={values.conclusion} onChange={(e) => set({ conclusion: e.target.value })} />}
                </Field>
              </div>
            </div>
            {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
            <button type="submit" disabled={busy}>Lưu kết quả</button>
          </form>
        </details>
      )}
    </section>
  );
}
