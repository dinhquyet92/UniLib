'use client';
import { useEffect, useState } from 'react';
import { explain, type Problem, send } from '../lib/send';
import { Field } from './field';

interface Saved { rightsUri: string; statement: string; sharedWith: number }

/**
 * Địa chỉ giấy phép và câu bản quyền của một tài liệu số (docs/dac-ta/repo-chuan.md, mục 4.7). Lưu riêng bằng nút của
 * mục này, không đi chung với quyền đọc, nên đặt được cả khi quyền đọc không đổi. Tài liệu chưa có quyền đọc thì chưa khai được.
 */
export function RightsFields({ objectId, prefix }: { objectId: string; prefix: string }) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [uri, setUri] = useState('');
  const [statement, setStatement] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let current = true;
    void send<Saved>('GET', `digital-objects/${objectId}/licence-rights`).then((reply) => {
      if (!current) return;
      if (reply.ok) {
        setSaved(reply.data);
        setUri(reply.data.rightsUri);
        setStatement(reply.data.statement);
      } else setProblem(reply.problem);
    });
    return () => { current = false; };
  }, [objectId]);

  async function save() {
    if (busy) return;
    setBusy(true);
    setDone(false);
    const reply = await send<Saved>('PUT', `digital-objects/${objectId}/licence-rights`, { rightsUri: uri, statement });
    setBusy(false);
    if (reply.ok) {
      setSaved(reply.data);
      setProblem(null);
      setDone(true);
    } else setProblem(reply.problem);
  }
  const errors = problem?.fields ?? {};
  const dirty = saved !== null && (uri.trim() !== saved.rightsUri || statement.trim() !== saved.statement);

  return (
    <fieldset className="rights">
      <legend>Giấy phép công bố</legend>
      <Field id={`${prefix}-gp-dia-chi`} label="Địa chỉ giấy phép (Creative Commons…)" error={errors.rightsUri}
        hint="Ví dụ https://creativecommons.org/licenses/by/4.0/. Để trống nếu chưa có.">
        {(aria) => <input {...aria} type="url" value={uri} maxLength={500} autoComplete="off" disabled={saved === null} onChange={(e) => { setUri(e.target.value); setDone(false); }} />}
      </Field>
      <Field id={`${prefix}-gp-cau`} label="Câu bản quyền" error={errors.statement} hint="Hiện cho bạn đọc ở khối Giấy phép, ví dụ “Bản quyền thuộc tác giả”.">
        {(aria) => <textarea {...aria} value={statement} maxLength={2000} rows={2} disabled={saved === null} onChange={(e) => { setStatement(e.target.value); setDone(false); }} />}
      </Field>
      {saved && saved.sharedWith > 0 && <p className="hint">Giấy phép này đang dùng chung với {saved.sharedWith} tài liệu khác; sửa ở đây là sửa cho cả chúng.</p>}
      {problem && !problem.fields && !saved && <p className="muted">{problem.status === 422 ? 'Hãy đặt quyền đọc cho tài liệu này trước, rồi mới khai giấy phép công bố.' : explain(problem)}</p>}
      {problem && !problem.fields && saved && <p className="error" role="alert">{explain(problem)}</p>}
      <div className="row-buttons">
        <button type="button" disabled={busy || saved === null || !dirty} onClick={() => void save()}>Lưu giấy phép công bố</button>
      </div>
      <p role="status" className="good">{done ? 'Đã lưu giấy phép công bố.' : ''}</p>
    </fieldset>
  );
}
