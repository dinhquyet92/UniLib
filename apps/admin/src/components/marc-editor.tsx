'use client';
import { type FormEvent, useEffect, useState } from 'react';
import type { Duplicate } from '../lib/cataloging';
import { explain, type Problem, send } from '../lib/send';
import { Duplicates } from './duplicates';
import { Field } from './field';

export function MarcEditor({ id, version, text: initial }: { id: string; version: number; text: string }) {
  const [text, setText] = useState(initial);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = text !== initial;
  useEffect(() => {
    if (!dirty || busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, busy]);

  async function save(acceptDuplicates = false) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const sent = await send('PUT', `records/${id}/marc`, { text, version, acceptDuplicates });
    if (sent.ok) {
      sessionStorage.setItem('unilib-loi-nhan', 'Đã lưu MARC và cập nhật biểu mẫu.');
      window.location.assign(`/bien-muc/${id}`);
      return;
    }
    setBusy(false);
    setProblem(sent.problem);
  }
  return (
    <form onSubmit={(event: FormEvent) => { event.preventDefault(); void save(); }}>
      {problem?.code === 'duplicate' && <Duplicates found={problem.duplicates as Duplicate[]} busy={busy} onAccept={() => void save(true)} />}
      {problem?.code === 'conflict' && (
        <div className="alert" role="alert">
          <h2>Người khác đã sửa biểu ghi này trong lúc bạn làm</h2>
          <p>Chưa lưu gì của bạn. Hãy sao chép phần bạn đã gõ, <a href={`/bien-muc/${id}/marc`} target="_blank" rel="noreferrer">mở bản mới nhất ở thẻ khác</a> rồi sửa tiếp trên đó.</p>
        </div>
      )}
      {problem && !problem.code && <p className="alert" role="alert">{explain(problem)}</p>}
      <Field id="marc" label="Nội dung MARC 21" error={problem?.fields?.marc}
        hint="Mỗi dòng một trường: =nhãn, hai dấu cách, hai chỉ thị, rồi $a, $b… Chỗ trống viết là \. Muốn viết dấu đô la trong nội dung thì gõ {dollar}.">
        {(aria) => <textarea {...aria} className="marc" rows={Math.min(40, text.split('\n').length + 4)} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />}
      </Field>
      <div className="actions">
        <button className="main" type="submit" disabled={busy || !dirty}>Lưu MARC</button>
        <p role="status" className="muted">{busy ? 'Đang lưu…' : dirty ? 'Có thay đổi chưa lưu' : ''}</p>
      </div>
    </form>
  );
}
