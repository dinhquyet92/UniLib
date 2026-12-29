'use client';

import { type FormEvent, useState } from 'react';
import { explain, type Problem, sendTo } from '../lib/send';
import { Field, Options } from './field';

export interface UnitReviewerList {
  readonly required: boolean;
  readonly units: {
    readonly code: string; readonly name: string; readonly open: boolean; readonly pending: number;
    readonly reviewers: { readonly id: string; readonly name: string; readonly email: string | null; readonly active: boolean }[];
  }[];
}

export function UnitReviewersEditor({ initial }: { initial: UnitReviewerList }) {
  const [view, setView] = useState(initial);
  const [values, setValues] = useState({ unitCode: '', person: '' });
  const [problem, setProblem] = useState<Problem | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const errors = problem?.fields ?? {};

  async function run(path: string, body: object, done: string): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setProblem(null);
    setMessage('');
    const sent = await sendTo<UnitReviewerList>('nguoi-duyet-khoa', 'POST', path, body);
    setBusy(false);
    if (!sent.ok) {
      setProblem(sent.problem);
      return false;
    }
    setView(sent.data);
    setMessage(done);
    return true;
  }
  async function add(event: FormEvent) {
    event.preventDefault();
    if (await run('new', values, 'Đã thêm người duyệt.')) setValues({ ...values, person: '' });
  }
  return (
    <>
      <p role="status" className="good">{message}</p>
      {problem && !problem.fields && <p className="alert" role="alert">{explain(problem)}</p>}
      {view.units.length === 0 ? <p className="empty">Trường chưa có danh mục khoa. Quản trị trường khai ở mục “Danh mục khoa”.</p> : (
        <ul className="records">
          {view.units.map((unit) => (
            <li key={unit.code}>
              <div>
                <h2>{unit.name}</h2>
                {unit.reviewers.length === 0 ? <p>Chưa có người duyệt.</p> : unit.reviewers.map((person) => (
                  <div key={person.id} className="row-buttons">
                    <p>{person.name}{person.email && ` · ${person.email}`}{!person.active && <strong className="bad"> Không còn công tác, không duyệt được.</strong>}</p>
                    <button type="button" disabled={busy} aria-label={`Bỏ ${person.name} khỏi ${unit.name}`} onClick={() => void run(`${person.id}/remove`, {}, `Đã bỏ ${person.name}.`)}>Bỏ</button>
                  </div>
                ))}
              </div>
              <div className="record-side">
                {!unit.open && <span className="tag">Đã ngừng dùng</span>}
                {unit.open && !unit.reviewers.some(({ active }) => active) && <span className={`tag ${view.required ? 'error' : ''}`}>{view.required ? 'Chưa nộp được' : 'Chưa có người duyệt'}</span>}
                {unit.pending > 0 && <span className="tag staff">{unit.pending} bản chờ khoa</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <section className="panel tinted" aria-labelledby="nd-them">
        <h2 id="nd-them">Thêm người duyệt</h2>
        <form onSubmit={add} noValidate>
          <div className="grid">
            <Field id="nd-khoa" label="Khoa" error={errors.unitCode}>
              {(aria) => (
                <select {...aria} value={values.unitCode} onChange={(e) => setValues({ ...values, unitCode: e.target.value })}>
                  <option value="">Chọn khoa</option>
                  <Options from={Object.fromEntries(view.units.filter(({ open }) => open).map(({ code, name }) => [code, name]))} />
                </select>
              )}
            </Field>
            <Field id="nd-nguoi" label="Email trường hoặc mã cán bộ" error={errors.person} hint="Giảng viên hoặc cán bộ đang công tác.">
              {(aria) => <input {...aria} value={values.person} maxLength={320} autoComplete="off" onChange={(e) => setValues({ ...values, person: e.target.value })} />}
            </Field>
          </div>
          <button type="submit" className="main" disabled={busy}>Thêm người duyệt</button>
        </form>
      </section>
    </>
  );
}
