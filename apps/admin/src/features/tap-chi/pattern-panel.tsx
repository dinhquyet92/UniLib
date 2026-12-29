'use client';
import { useEffect, useState } from 'react';
import { Field } from '../../components/field';
import { sendTo } from '../../lib/send';
import { FREQ_UNITS, type Pattern, type Predicted, showDate, todayVn } from './types';
import { Result, useAction } from './use-action';

const num = (value: string) => (value.trim() === '' ? null : /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

/** Biểu mẫu chu kỳ và ô "xem thử 5 số" cập nhật ngay khi sửa, kèm nút sinh số dự kiến (docs/dac-ta/serials-bo-sung.md, mục 4.1). */
export function PatternPanel({ id, pattern, hasIssues, active }: { id: string; pattern: Pattern | null; hasIssues: boolean; active: boolean }) {
  const save = useAction();
  const forecast = useAction();
  const [f, setF] = useState({
    freqUnit: pattern?.freqUnit ?? 'month',
    issuesPerUnit: String(pattern?.issuesPerUnit ?? 1),
    unitsPerIssue: String(pattern?.unitsPerIssue ?? 1),
    enum1Caption: pattern?.enum1Caption ?? 'v.',
    enum2Caption: pattern?.enum2Caption ?? 'no.',
    enum2PerEnum1: pattern?.enum2PerEnum1 ? String(pattern.enum2PerEnum1) : '',
    chronCaption: pattern?.chronCaption ?? '',
    skipMonths: [...(pattern?.skipMonths ?? [])],
    firstExpected: pattern?.firstExpected ?? todayVn(),
    firstEnum1: String(pattern?.firstEnum1 ?? 1),
    firstEnum2: String(pattern?.firstEnum2 ?? 1),
    leadDays: String(pattern?.leadDays ?? 0),
  });
  const [until, setUntil] = useState(addDays(todayVn(), 365));
  const [shown, setShown] = useState<readonly Predicted[]>([]);
  const [previewProblem, setPreviewProblem] = useState('');
  const set = <K extends keyof typeof f>(key: K, value: (typeof f)[K]) => setF((old) => ({ ...old, [key]: value }));

  const body = () => ({
    freqUnit: f.freqUnit, issuesPerUnit: num(f.issuesPerUnit), unitsPerIssue: num(f.unitsPerIssue), enum1Caption: f.enum1Caption || null,
    enum2Caption: f.enum2Caption || null, enum2PerEnum1: num(f.enum2PerEnum1), chronCaption: f.chronCaption || null, skipMonths: f.skipMonths,
    firstExpected: f.firstExpected, firstEnum1: num(f.firstEnum1), firstEnum2: num(f.firstEnum2), leadDays: num(f.leadDays),
  });

  // Xem thử 5 số ngay khi sửa, chờ một chút để không gọi API ở mỗi phím gõ.
  useEffect(() => {
    const timer = setTimeout(async () => {
      const reply = await sendTo<{ preview: Predicted[] }>('tap-chi', 'PUT', `subscriptions/${id}/pattern`, { ...body(), preview: true });
      if (reply.ok) {
        setShown(reply.data.preview);
        setPreviewProblem('');
      } else {
        setShown([]);
        setPreviewProblem(reply.problem.fields ? Object.values(reply.problem.fields).join('. ') : 'Chưa xem thử được chu kỳ này.');
      }
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(f), id]);

  return (
    <>
      <section className="panel" aria-labelledby="tc-chu-ky">
        <h2 id="tc-chu-ky">Chu kỳ phát hành</h2>
        {hasIssues && <p className="hint">Đã có số được sinh ra. Đổi chu kỳ chỉ sinh lại các số đang chờ nhận; số đã nhận, đã đòi hay thiếu giữ nguyên.</p>}
        <form noValidate onSubmit={(event) => { event.preventDefault(); void save.run('PUT', `subscriptions/${id}/pattern`, body(), 'Đã lưu chu kỳ.'); }} aria-label="Chu kỳ phát hành">
          <div className="grid">
            <Field id="ck-don-vi" label="Đơn vị tần suất" error={save.errors.freqUnit}>
              {(aria) => <select {...aria} value={f.freqUnit} onChange={(e) => set('freqUnit', e.target.value as typeof f.freqUnit)}>{Object.entries(FREQ_UNITS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
            </Field>
            <Field id="ck-so-moi" label="Số số mỗi đơn vị" error={save.errors.issuesPerUnit}>
              {(aria) => <input {...aria} inputMode="numeric" value={f.issuesPerUnit} onChange={(e) => set('issuesPerUnit', e.target.value)} />}
            </Field>
            <Field id="ck-don-moi" label="Số đơn vị mỗi số" error={save.errors.unitsPerIssue} hint="Ví dụ hai tháng một số: đơn vị Tháng, 1 số, 2 đơn vị.">
              {(aria) => <input {...aria} inputMode="numeric" value={f.unitsPerIssue} onChange={(e) => set('unitsPerIssue', e.target.value)} />}
            </Field>
            <Field id="ck-dau" label="Ngày dự kiến nhận số đầu" error={save.errors.firstExpected}>
              {(aria) => <input {...aria} type="date" value={f.firstExpected} onChange={(e) => set('firstExpected', e.target.value)} />}
            </Field>
            <Field id="ck-tre" label="Phát hành đến lúc nhận (ngày)" error={save.errors.leadDays}>
              {(aria) => <input {...aria} inputMode="numeric" value={f.leadDays} onChange={(e) => set('leadDays', e.target.value)} />}
            </Field>
            <Field id="ck-tap" label="Nhãn tập" error={save.errors.enum1Caption} hint="Ví dụ v.">
              {(aria) => <input {...aria} value={f.enum1Caption} onChange={(e) => set('enum1Caption', e.target.value)} />}
            </Field>
            <Field id="ck-so" label="Nhãn số" error={save.errors.enum2Caption} hint="Ví dụ no.">
              {(aria) => <input {...aria} value={f.enum2Caption} onChange={(e) => set('enum2Caption', e.target.value)} />}
            </Field>
            <Field id="ck-so-tap" label="Số số mỗi tập" error={save.errors.enum2PerEnum1} hint="Để trống nếu không chia tập.">
              {(aria) => <input {...aria} inputMode="numeric" value={f.enum2PerEnum1} onChange={(e) => set('enum2PerEnum1', e.target.value)} />}
            </Field>
            <Field id="ck-tap-dau" label="Tập của số đầu" error={save.errors.firstEnum1}>
              {(aria) => <input {...aria} inputMode="numeric" value={f.firstEnum1} onChange={(e) => set('firstEnum1', e.target.value)} />}
            </Field>
            <Field id="ck-so-dau" label="Số đầu" error={save.errors.firstEnum2}>
              {(aria) => <input {...aria} inputMode="numeric" value={f.firstEnum2} onChange={(e) => set('firstEnum2', e.target.value)} />}
            </Field>
          </div>
          <fieldset>
            <legend>Tháng không phát hành</legend>
            {MONTHS.map((month) => (
              <label key={month} style={{ marginRight: '1em' }}>
                <input type="checkbox" checked={f.skipMonths.includes(month)} onChange={(e) => set('skipMonths', e.target.checked ? [...f.skipMonths, month].sort((a, b) => a - b) : f.skipMonths.filter((m) => m !== month))} /> {month}
              </label>
            ))}
            {save.errors.skipMonths && <p className="error">{save.errors.skipMonths}</p>}
          </fieldset>
          <Result problem={save.problem} done={save.done} />
          <button type="submit" className="main" disabled={save.busy || !active}>Lưu chu kỳ</button>
        </form>
      </section>
      <section className="panel" aria-labelledby="tc-xem-thu" aria-live="polite">
        <h2 id="tc-xem-thu">Xem thử 5 số đầu</h2>
        {previewProblem ? <p className="bad">{previewProblem}</p> : (
          <ol>{shown.map((p) => <li key={p.seq}>{p.label}, dự kiến nhận {showDate(p.expectedOn)}</li>)}</ol>
        )}
      </section>
      <section className="panel" aria-labelledby="tc-sinh">
        <h2 id="tc-sinh">Sinh số dự kiến</h2>
        {!pattern ? <p className="empty">Hãy lưu chu kỳ trước, rồi mới sinh được số dự kiến.</p> : (
          <form noValidate onSubmit={(event) => { event.preventDefault(); void forecast.run<{ created: number }>('POST', `subscriptions/${id}/forecast`, { until }, '', (data) => forecast.setDone(data.created ? `Đã sinh ${data.created} số.` : 'Không có số mới: các số đến ngày này đã có.')); }} aria-label="Sinh số dự kiến">
            <Field id="ck-den-ngay" label="Sinh số dự kiến đến ngày" error={forecast.errors.until} hint="Gọi lại không sinh trùng số đã có.">
              {(aria) => <input {...aria} type="date" value={until} onChange={(e) => setUntil(e.target.value)} />}
            </Field>
            <Result problem={forecast.problem} done={forecast.done} />
            <button type="submit" disabled={forecast.busy || !active}>Sinh số</button>
          </form>
        )}
      </section>
    </>
  );
}
