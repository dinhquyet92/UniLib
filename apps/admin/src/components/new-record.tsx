'use client';
import { type FormEvent, useState } from 'react';
import type { RecordForm } from '../lib/cataloging';
import { explain, send } from '../lib/send';
import { Field } from './field';
import { RecordEditor } from './record-editor';

interface Found {
  readonly source: string;
  readonly error: string | null;
  readonly records: { form: RecordForm; marcText: string; warnings: string[] }[];
}

/** Tìm biểu ghi có sẵn theo ISBN trước, rồi mới tới biểu mẫu. Trường chưa khai máy chủ nào thì chỉ có biểu mẫu. */
export function NewRecord({ sources }: { sources: string[] }) {
  const [isbn, setIsbn] = useState('');
  const [found, setFound] = useState<Found[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [start, setStart] = useState<{ key: number; form?: RecordForm; marcText?: string; source?: string }>({ key: 0 });

  async function search(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setFound(null);
    const sent = await send<Found[]>('GET', `sources/search?isbn=${encodeURIComponent(isbn.trim().slice(0, 40))}`);
    setBusy(false);
    if (sent.ok) setFound(sent.data);
    else setError(sent.problem.fields?.isbn ?? explain(sent.problem));
  }
  const records = found?.flatMap(({ source, records }) => records.map((record) => ({ source, ...record }))) ?? [];
  return (
    <>
      {sources.length > 0 && (
        <section className="panel tinted">
          <form onSubmit={search}>
            <Field id="tra-isbn" label="Sách có ISBN? Quét hoặc gõ để lấy thông tin có sẵn" error={error || undefined} hint={`Hỏi: ${sources.join(', ')}`}>
              {(aria) => (
                <div className="with-button">
                  <input {...aria} value={isbn} onChange={(e) => setIsbn(e.target.value)} inputMode="numeric" autoComplete="off" />
                  <button type="submit" disabled={busy}>Lấy thông tin</button>
                </div>
              )}
            </Field>
          </form>
          <div role="status">
            {busy && <p>Đang hỏi các thư viện khác…</p>}
            {found && records.length === 0 && <p>Không thư viện nào có sẵn cuốn này. Hãy nhập tay ở biểu mẫu bên dưới.</p>}
            {start.source && <p className="good">Đã điền thông tin từ {start.source}. Hãy xem lại trước khi lưu.</p>}
          </div>
          {found?.filter(({ error: problem }) => problem).map(({ source, error: problem }) => <p key={source} className="muted">{source}: {problem}</p>)}
          {records.length > 0 && (
            <ul className="records">
              {records.map(({ source, form, marcText }, i) => (
                <li key={i}>
                  <div>
                    <h3>{form.title}{form.subtitle && `: ${form.subtitle}`}</h3>
                    <p>{[form.contributors.map(({ name }) => name).join('; '), form.publisher, form.publishedYear, source].filter(Boolean).join(' · ')}</p>
                  </div>
                  <button type="button" onClick={() => { setStart({ key: start.key + 1, form, marcText, source }); setFound(null); }}>Dùng biểu ghi này</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <RecordEditor key={start.key} record={null} start={start.form} marcText={start.marcText} />
    </>
  );
}
