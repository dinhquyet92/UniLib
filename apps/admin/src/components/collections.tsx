'use client';
import { type FormEvent, useState } from 'react';
import { type Collection, flatten } from '../lib/cataloging';
import { explain, type Problem, send } from '../lib/send';
import { Field } from './field';

type Values = { code: string; vi: string; en: string; parentId: string };
const empty: Values = { code: '', vi: '', en: '', parentId: '' };

/** Danh sách bộ sưu tập dạng cây (docs/17, mục 17.6). Chỉ biên mục viên toàn trường được sửa. */
export function CollectionsEditor({ initial, editable }: { initial: Collection[]; editable: boolean }) {
  const [collections, setCollections] = useState(initial);
  const [values, setValues] = useState<Values>(empty);
  const [editing, setEditing] = useState<Collection | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = flatten(collections);

  async function run(method: 'POST' | 'PUT' | 'DELETE', path: string, body: object | undefined, done: string) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const sent = await send<Collection[]>(method, path, body);
    setBusy(false);
    if (!sent.ok) return setProblem(sent.problem);
    setCollections(sent.data);
    setValues(empty);
    setEditing(null);
    setMessage(done);
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = { name: { vi: values.vi, en: values.en }, parentId: values.parentId || null };
    if (editing) void run('PUT', `collections/${editing.id}`, body, `Đã sửa bộ “${values.vi.trim()}”.`);
    else void run('POST', 'collections', { ...body, code: values.code }, `Đã tạo bộ “${values.vi.trim()}”.`);
  };
  // Không chọn được chính nó hay bộ con của nó làm cha.
  const below = (id: string): Set<string> => {
    const out = new Set([id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const c of collections) if (c.parentId && out.has(c.parentId) && !out.has(c.id)) { out.add(c.id); grew = true; }
    }
    return out;
  };
  const blocked = editing ? below(editing.id) : new Set<string>();
  const errors = problem?.fields ?? {};
  return (
    <>
      <section className="panel" aria-labelledby="bst-danh-sach">
        <h2 id="bst-danh-sach">{collections.length} bộ sưu tập</h2>
        <p role="status" className="good">{message}</p>
        {problem && !problem.fields && !editing && <p className="error" role="alert">{explain(problem)}</p>}
        {rows.length === 0 ? <p className="muted">Chưa có bộ sưu tập nào.</p> : (
          <ul className="records tree">
            {rows.map(({ collection: c, depth }) => (
              <li key={c.id} style={{ paddingLeft: `${depth * 28}px` }}>
                <div>
                  <h3>{depth > 0 && <span aria-hidden="true">↳ </span>}{c.name.vi}</h3>
                  <p>Mã {c.code} · {c.records} tài liệu{c.children ? ` · ${c.children} bộ con` : ''}</p>
                </div>
                {editable && (
                  <div className="row-buttons">
                    <button type="button" disabled={busy} aria-label={`Sửa bộ ${c.name.vi}`}
                      onClick={() => { setEditing(c); setValues({ code: c.code, vi: c.name.vi, en: c.name.en ?? '', parentId: c.parentId ?? '' }); setProblem(null); setMessage(''); document.getElementById('bst-ten')?.focus(); }}>
                      Sửa
                    </button>
                    <button type="button" disabled={busy || c.records > 0 || c.children > 0} aria-label={`Xoá bộ ${c.name.vi}`}
                      title={c.records || c.children ? 'Chỉ xoá được bộ trống, không có bộ con' : undefined}
                      onClick={() => { if (window.confirm(`Xoá bộ sưu tập “${c.name.vi}”?`)) void run('DELETE', `collections/${c.id}`, undefined, `Đã xoá bộ “${c.name.vi}”.`); }}>
                      Xoá
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {editable ? (
        <section className="panel tinted" aria-labelledby="bst-them">
          <h2 id="bst-them">{editing ? `Sửa bộ “${editing.name.vi}”` : 'Tạo bộ sưu tập'}</h2>
          <form onSubmit={submit} noValidate>
            <div className="grid">
              <Field id="bst-ten" label="Tên tiếng Việt" error={errors.nameVi}>
                {(aria) => <input {...aria} value={values.vi} maxLength={200} onChange={(e) => setValues({ ...values, vi: e.target.value })} />}
              </Field>
              <Field id="bst-ten-en" label="Tên tiếng Anh" error={errors.nameEn}>
                {(aria) => <input {...aria} lang="en" value={values.en} maxLength={200} onChange={(e) => setValues({ ...values, en: e.target.value })} />}
              </Field>
              <Field id="bst-ma" label="Mã" error={errors.code} hint={editing ? 'Mã không đổi được: LMS và OAI-PMH đang dùng.' : 'Ví dụ luan-van-cntt. Chữ thường không dấu, số, dấu chấm, gạch.'}>
                {(aria) => <input {...aria} value={values.code} maxLength={50} disabled={editing !== null} spellCheck={false} autoComplete="off" onChange={(e) => setValues({ ...values, code: e.target.value })} />}
              </Field>
              <Field id="bst-cha" label="Nằm trong bộ" error={errors.parentId}>
                {(aria) => (
                  <select {...aria} value={values.parentId} onChange={(e) => setValues({ ...values, parentId: e.target.value })}>
                    <option value="">Không, đứng riêng</option>
                    {rows.filter(({ collection }) => !blocked.has(collection.id)).map(({ collection, path }) => <option key={collection.id} value={collection.id}>{path}</option>)}
                  </select>
                )}
              </Field>
            </div>
            {problem && !problem.fields && editing && <p className="error" role="alert">{explain(problem)}</p>}
            <div className="row-buttons">
              <button type="submit" className="main" disabled={busy}>{editing ? 'Lưu' : 'Tạo bộ sưu tập'}</button>
              {editing && <button type="button" onClick={() => { setEditing(null); setValues(empty); setProblem(null); }}>Thôi</button>}
            </div>
          </form>
        </section>
      ) : (
        <p className="muted">Bộ sưu tập dùng chung cho cả trường. Chỉ người phụ trách biên mục toàn trường tạo và sửa được.</p>
      )}
    </>
  );
}
