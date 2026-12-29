'use client';
import { type FormEvent, useState } from 'react';
import { explain, type Problem, sendTo } from '../lib/send';
import { Field, Options } from './field';

export interface Target { readonly id: string; readonly label: string; readonly degree: string; readonly collectionId: string; readonly open: boolean; readonly unitReview: boolean }
export interface TargetsView { readonly targets: Target[]; readonly collections: { readonly id: string; readonly name: string }[] }

const DEGREES: Record<string, string> = { bachelor: 'Đại học', master: 'Thạc sĩ', doctor: 'Tiến sĩ' };
const empty = { label: '', degree: '', collectionId: '', unitReview: false };

export function SubmissionTargetsEditor({ initial }: { initial: TargetsView }) {
  const [view, setView] = useState(initial);
  const [values, setValues] = useState(empty);
  const [editing, setEditing] = useState<Target | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const collection = (id: string) => view.collections.find((c) => c.id === id)?.name ?? '';

  async function run(method: 'POST' | 'PUT', path: string, body: object, done: string) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setMessage('');
    const sent = await sendTo<TargetsView>('loai-nop', method, path, body);
    setBusy(false);
    if (!sent.ok) return setProblem(sent.problem);
    setView(sent.data);
    setValues(empty);
    setEditing(null);
    setMessage(done);
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (editing) void run('PUT', editing.id, { ...values, open: editing.open }, `Đã sửa loại “${values.label}”.`);
    else void run('POST', 'new', { ...values, open: true }, `Đã thêm loại “${values.label}”.`);
  };
  const errors = problem?.fields ?? {};
  return (
    <>
      <section className="panel" aria-labelledby="loai-danh-sach">
        <h2 id="loai-danh-sach">{view.targets.length} loại</h2>
        <p role="status" className="good">{message}</p>
        {view.targets.length === 0 ? <p className="muted">Chưa có loại nào nên sinh viên chưa nộp được.</p> : (
          <ul className="records">
            {view.targets.map((target) => (
              <li key={target.id}>
                <div>
                  <h3>{target.label} {!target.open && <span className="tag">Đã đóng</span>}</h3>
                  <p>{DEGREES[target.degree]} · Bộ sưu tập: {collection(target.collectionId)}{target.unitReview && ' · Qua khoa duyệt'}</p>
                </div>
                <div className="row-buttons">
                  <button type="button" disabled={busy} aria-label={`Sửa loại ${target.label}`}
                    onClick={() => { setEditing(target); setValues(target); setProblem(null); document.getElementById('loai-ten')?.focus(); }}>
                    Sửa
                  </button>
                  <button type="button" disabled={busy} aria-label={`${target.open ? 'Đóng' : 'Mở lại'} loại ${target.label}`}
                    onClick={() => void run('PUT', target.id, { ...target, open: !target.open }, target.open ? `Đã đóng loại “${target.label}”.` : `Đã mở lại loại “${target.label}”.`)}>
                    {target.open ? 'Đóng' : 'Mở lại'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel tinted" aria-labelledby="loai-them">
        <h2 id="loai-them">{editing ? `Sửa loại ${editing.label}` : 'Thêm loại'}</h2>
        {view.collections.length === 0 && <p className="muted">Trường chưa có bộ sưu tập nào. Biên mục viên tạo bộ sưu tập trước, rồi quay lại đây.</p>}
        <form onSubmit={submit} noValidate>
          <div className="grid">
            <Field id="loai-ten" label="Tên loại" error={errors.label} hint="Ví dụ Luận văn thạc sĩ.">
              {(aria) => <input {...aria} value={values.label} maxLength={200} onChange={(e) => setValues({ ...values, label: e.target.value })} />}
            </Field>
            <Field id="loai-bac" label="Bậc" error={errors.degree}>
              {(aria) => (
                <select {...aria} value={values.degree} onChange={(e) => setValues({ ...values, degree: e.target.value })}>
                  <option value="">Chọn bậc</option>
                  <Options from={DEGREES} />
                </select>
              )}
            </Field>
            <Field id="loai-bst" label="Bộ sưu tập khi công bố" error={errors.collectionId}>
              {(aria) => (
                <select {...aria} value={values.collectionId} onChange={(e) => setValues({ ...values, collectionId: e.target.value })}>
                  <option value="">Chọn bộ sưu tập</option>
                  <Options from={Object.fromEntries(view.collections.map(({ id, name }) => [id, name]))} />
                </select>
              )}
            </Field>
            <div className="full checks">
              <label>
                <input type="checkbox" checked={values.unitReview} aria-describedby="loai-khoa-y" onChange={(e) => setValues({ ...values, unitReview: e.target.checked })} />
                Khoa duyệt trước khi tới thư viện
              </label>
              <p className="hint" id="loai-khoa-y">Hãy khai người duyệt ở mục “Người duyệt theo khoa” trước. Khoa chưa có người duyệt thì học viên của khoa không nộp được. Bản đang duyệt không đổi theo.</p>
            </div>
          </div>
          {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
          <div className="row-buttons">
            <button type="submit" className="main" disabled={busy}>{editing ? 'Lưu' : 'Thêm loại'}</button>
            {editing && <button type="button" onClick={() => { setEditing(null); setValues(empty); setProblem(null); }}>Thôi</button>}
          </div>
        </form>
      </section>
    </>
  );
}
