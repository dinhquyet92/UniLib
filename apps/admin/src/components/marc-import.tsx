'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { when } from '../lib/cataloging';
import { explain, send } from '../lib/send';
import { Field } from './field';

export interface ImportBatch {
  readonly id: string;
  readonly fileName: string;
  readonly createdAt: string;
  readonly undoneAt: string | null;
  readonly by: string;
  readonly records: number;
  readonly untouched: number;
  readonly format?: 'marc' | 'sheet';
}
interface Entry {
  readonly number: number;
  readonly status: 'new' | 'duplicate' | 'imported' | 'error';
  readonly title: string | null;
  readonly authors: string[];
  readonly publishedYear: number | null;
  readonly isbn: string[];
  readonly errors: string[];
  readonly warnings: string[];
  readonly duplicateOf: { id: string | null; title: string } | null;
}
const STATUS = { new: 'Sẵn sàng', duplicate: 'Có thể trùng', imported: 'Đã nhập trước đây', error: 'Lỗi' };

export function MarcImport({ recent }: { recent: ImportBatch[] }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ digest: string; entries: Entry[] } | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (preview) heading.current?.focus(); }, [preview]);

  async function open(next: File | null) {
    setFile(next);
    setPreview(null);
    setError('');
    setDone('');
    if (!next) return;
    if (next.size > 10 * 1024 * 1024) return setError('Tệp quá lớn. Mỗi lần nhập tối đa 10 MB.');
    setBusy('Đang đọc tệp…');
    const sent = await send<{ digest: string; entries: Entry[] }>('POST', 'imports/preview', next);
    setBusy('');
    if (!sent.ok) return setError(explain(sent.problem));
    setPreview(sent.data);
    setChosen(new Set(sent.data.entries.filter(({ status }) => status === 'new').map(({ number }) => number)));
  }
  async function run() {
    if (!file || !preview || busy) return;
    setBusy(`Đang nhập ${chosen.size} biểu ghi…`);
    setError('');
    const query = new URLSearchParams({ digest: preview.digest, name: file.name.slice(0, 200), numbers: [...chosen].join(',') });
    const sent = await send<{ created: number; skipped: number }>('POST', `imports?${query}`, file);
    setBusy('');
    if (!sent.ok) return setError(sent.problem.status === 0 ? 'Mất kết nối giữa chừng. Hãy chọn lại tệp: những biểu ghi đã vào sẽ được nhận ra, không bị trùng.' : explain(sent.problem));
    const { created, skipped } = sent.data;
    setPreview(null);
    setFile(null);
    setDone(`Đã nhập ${created} biểu ghi dưới dạng bản nháp${skipped ? `, bỏ qua ${skipped} biểu ghi đã có` : ''}. Xem lại rồi công bố từng biểu ghi ở danh sách.`);
    router.refresh();
  }
  async function undo(batch: ImportBatch) {
    if (busy || !window.confirm(`Xoá ${batch.untouched} bản nháp chưa ai sửa của lần nhập “${batch.fileName}”?`)) return;
    setBusy('Đang hoàn tác…');
    const sent = await send<{ removed: number; kept: number }>('POST', `imports/${batch.id}/undo`);
    setBusy('');
    if (!sent.ok) return setError(explain(sent.problem));
    setDone(`Đã xoá ${sent.data.removed} bản nháp${sent.data.kept ? `, giữ ${sent.data.kept} biểu ghi đã có người làm tiếp` : ''}.`);
    router.refresh();
  }
  const count = (status: Entry['status']) => preview?.entries.filter((entry) => entry.status === status).length ?? 0;
  const selectable = (entry: Entry) => entry.status === 'new' || entry.status === 'duplicate';
  return (
    <>
      <section className="panel">
        <Field id="tep" label="Chọn tệp MARC 21" error={error || undefined} hint="Tệp .mrc (ISO 2709) hoặc .xml (MARCXML), bảng mã UTF-8, tối đa 10 MB và 1.000 biểu ghi. Chưa ghi gì cho tới khi bạn xem trước và bấm nhập.">
          {(aria) => <input {...aria} type="file" accept=".mrc,.marc,.iso,.xml,.dat" disabled={busy !== ''} onClick={(e) => { e.currentTarget.value = ''; }} onChange={(e) => void open(e.target.files?.[0] ?? null)} />}
        </Field>
        <p role="status" className={done ? 'good' : 'muted'}>{busy || done}{done && <> <a href="/bien-muc?status=staff">Mở danh sách bản nháp</a></>}</p>
      </section>
      {preview && (
        <section className="panel">
          <h2 tabIndex={-1} ref={heading}>Xem trước {preview.entries.length} biểu ghi</h2>
          <p>{(Object.keys(STATUS) as Entry['status'][]).filter(count).map((status) => `${count(status)} ${STATUS[status].toLowerCase()}`).join(', ')}.</p>
          <div className="actions">
            <button type="button" className="main" disabled={!chosen.size || busy !== ''} onClick={() => void run()}>Nhập {chosen.size} biểu ghi đã chọn</button>
            <button type="button" onClick={() => setChosen(new Set(preview.entries.filter(({ status }) => status === 'new').map(({ number }) => number)))}>Chọn lại phần sẵn sàng</button>
            <button type="button" onClick={() => setChosen(new Set())}>Bỏ chọn hết</button>
          </div>
          <ul className="records preview">
            {preview.entries.map((entry) => (
              <li key={entry.number}>
                <label>
                  <input type="checkbox" disabled={!selectable(entry) || busy !== ''} checked={chosen.has(entry.number)}
                    onChange={(e) => { const next = new Set(chosen); if (e.target.checked) next.add(entry.number); else next.delete(entry.number); setChosen(next); }} />
                  <span>
                    <strong>{entry.number}. {entry.title ?? 'Không đọc được'}</strong>
                    <span>{[entry.authors.join('; '), entry.publishedYear, entry.isbn.join(', ')].filter(Boolean).join(' · ')}</span>
                  </span>
                </label>
                <div>
                  <span className={`tag ${entry.status}`}>{STATUS[entry.status]}</span>
                  {entry.errors.map((text) => <p key={text} className="error">{text}</p>)}
                  {entry.duplicateOf && (
                    <p>Giống {entry.duplicateOf.id ? <a href={`/bien-muc/${entry.duplicateOf.id}`} target="_blank" rel="noreferrer">{entry.duplicateOf.title}<span className="visually-hidden"> (mở thẻ mới)</span></a> : entry.duplicateOf.title}</p>
                  )}
                  {entry.warnings.map((text) => <p key={text} className="muted">{text}</p>)}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {recent.length > 0 && (
        <section className="panel">
          <h2>Các lần nhập gần đây</h2>
          <ul className="records">
            {recent.map((batch) => (
              <li key={batch.id}>
                <div>
                  <h3>{batch.fileName}</h3>
                  <p>{batch.by}, {when(batch.createdAt)} · còn {batch.records} biểu ghi{batch.undoneAt && ` · đã hoàn tác ${when(batch.undoneAt)}`}</p>
                </div>
                {batch.untouched > 0 && <button type="button" disabled={busy !== ''} aria-label={`Hoàn tác lần nhập ${batch.fileName}`} onClick={() => void undo(batch)}>Hoàn tác</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
