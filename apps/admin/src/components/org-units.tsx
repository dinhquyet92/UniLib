'use client';
import { type FormEvent, useState } from 'react';
import { configure, explain, type Problem } from '../lib/send';
import type { OrgUnit } from '../lib/settings';
import { Field } from './field';

type Values = { code: string; vi: string; en: string; position: string };
const empty: Values = { code: '', vi: '', en: '', position: '' };

/** Cấu hình > Danh mục khoa (docs/13, mục 13.2). Mã không đổi được; khoa không dùng nữa thì ngừng dùng, không xoá. */
export function OrgUnitsEditor({ initial }: { initial: OrgUnit[] }) {
  const [units, setUnits] = useState(initial);
  const [values, setValues] = useState<Values>(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(method: 'POST' | 'PUT', path: string, body: object, done: string) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const sent = await configure<OrgUnit[]>(method, path, body);
    setBusy(false);
    if (!sent.ok) return setProblem(sent.problem);
    setUnits(sent.data);
    setValues(empty);
    setEditing(null);
    setMessage(done);
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = { name: { vi: values.vi, en: values.en }, position: values.position.trim() ? Number(values.position) : units.length + 1 };
    if (editing) {
      const unit = units.find(({ code }) => code === editing)!;
      void run('PUT', `org-units/${encodeURIComponent(editing)}`, { ...body, active: unit.active }, `Đã sửa khoa ${editing}.`);
    } else void run('POST', 'org-units', { ...body, code: values.code }, `Đã thêm khoa ${values.code.trim()}.`);
  };
  const errors = problem?.fields ?? {};
  return (
    <>
      <section className="panel" aria-labelledby="khoa-danh-sach">
        <h2 id="khoa-danh-sach">{units.length} khoa</h2>
        <p role="status" className="good">{message}</p>
        {units.length === 0 ? <p className="muted">Chưa có khoa nào. Thêm khoa đầu tiên ở dưới.</p> : (
          <ul className="records">
            {units.map((unit) => (
              <li key={unit.code}>
                <div>
                  <h3>{unit.name.vi} {!unit.active && <span className="tag">Ngừng dùng</span>}</h3>
                  <p>Mã {unit.code}{unit.name.en && ` · ${unit.name.en}`} · thứ tự {unit.position}</p>
                </div>
                <div className="row-buttons">
                  <button type="button" aria-label={`Sửa khoa ${unit.name.vi}`} disabled={busy}
                    onClick={() => { setEditing(unit.code); setValues({ code: unit.code, vi: unit.name.vi, en: unit.name.en ?? '', position: String(unit.position) }); setProblem(null); document.getElementById('khoa-vi')?.focus(); }}>
                    Sửa
                  </button>
                  <button type="button" disabled={busy} aria-label={`${unit.active ? 'Ngừng dùng' : 'Dùng lại'} khoa ${unit.name.vi}`}
                    onClick={() => void run('PUT', `org-units/${encodeURIComponent(unit.code)}`, { name: unit.name, position: unit.position, active: !unit.active },
                      unit.active ? `Đã ngừng dùng khoa ${unit.code}. Tài liệu cũ vẫn giữ khoa này.` : `Đã dùng lại khoa ${unit.code}.`)}>
                    {unit.active ? 'Ngừng dùng' : 'Dùng lại'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel tinted" aria-labelledby="khoa-them">
        <h2 id="khoa-them">{editing ? `Sửa khoa ${editing}` : 'Thêm khoa'}</h2>
        <form onSubmit={submit} noValidate>
          <div className="grid">
            <Field id="khoa-ma" label="Mã khoa" error={errors.code} hint={editing ? 'Mã không đổi được sau khi tạo.' : 'Ví dụ CNTT. Chữ không dấu, số, dấu chấm hoặc gạch.'}>
              {(aria) => <input {...aria} value={values.code} maxLength={30} disabled={editing !== null} autoComplete="off" spellCheck={false} onChange={(e) => setValues({ ...values, code: e.target.value })} />}
            </Field>
            <Field id="khoa-vi" label="Tên tiếng Việt" error={errors.nameVi}>
              {(aria) => <input {...aria} value={values.vi} maxLength={200} onChange={(e) => setValues({ ...values, vi: e.target.value })} />}
            </Field>
            <Field id="khoa-en" label="Tên tiếng Anh" error={errors.nameEn}>
              {(aria) => <input {...aria} lang="en" value={values.en} maxLength={200} onChange={(e) => setValues({ ...values, en: e.target.value })} />}
            </Field>
            <Field id="khoa-thu-tu" label="Thứ tự trong danh sách" error={errors.position}>
              {(aria) => <input {...aria} inputMode="numeric" value={values.position} maxLength={5} onChange={(e) => setValues({ ...values, position: e.target.value })} />}
            </Field>
          </div>
          {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
          <div className="row-buttons">
            <button type="submit" className="main" disabled={busy}>{editing ? 'Lưu' : 'Thêm khoa'}</button>
            {editing && <button type="button" onClick={() => { setEditing(null); setValues(empty); setProblem(null); }}>Thôi</button>}
          </div>
        </form>
      </section>
    </>
  );
}
