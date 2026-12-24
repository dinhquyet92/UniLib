'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { when } from '../lib/cataloging';
import type { Upload } from '../lib/online';
import { explain, send } from '../lib/send';
import { transfer } from '../lib/transfer';
import { extract, listZip, match, type ZipFile, ZipProblem } from '../lib/zip-reader';
import { Field } from './field';
import type { ImportBatch } from './marc-import';

interface Entry {
  readonly number: number;
  readonly status: 'new' | 'duplicate' | 'imported' | 'error';
  readonly title: string | null;
  readonly authors: string[];
  readonly publishedYear: number | null;
  readonly isbn: string[];
  readonly unit: string | null;
  readonly collections: string[];
  readonly file: string | null;
  readonly label: string | null;
  readonly errors: string[];
  readonly warnings: string[];
  readonly duplicateOf: { id: string | null; title: string } | null;
}
interface Preview { readonly digest: string; readonly unknownColumns: string[]; readonly entries: Entry[] }
interface Created { readonly number: number; readonly id: string; readonly file: string | null; readonly label: string | null; readonly hasFile: boolean }
type Job = { number: number; id: string; title: string; file: string; state: 'waiting' | 'sending' | 'done' | 'failed' | 'skipped'; note: string; percent: number };

const STATUS = { new: 'Sẵn sàng', duplicate: 'Có thể trùng', imported: 'Đã nhập trước đây', error: 'Lỗi' };
const MAX_PDF = 200 * 1024 * 1024;

/** Nhập bảng tính Excel/CSV kèm ZIP các PDF (docs/13, mục 13.4). */
export function SheetImport({ recent }: { recent: ImportBatch[] }) {
  const router = useRouter();
  const [sheet, setSheet] = useState<File | null>(null);
  const [zip, setZip] = useState<File | null>(null);
  const [zipFiles, setZipFiles] = useState<ZipFile[] | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => { if (preview) heading.current?.focus(); }, [preview]);
  useEffect(() => () => stop.current?.abort(), []);

  const reset = () => { setPreview(null); setJobs([]); setError(''); setDone(''); };
  async function check() {
    if (!sheet || busy) return;
    reset();
    if (sheet.size > 10 * 1024 * 1024) return setError('Bảng tính quá lớn. Mỗi lần tối đa 10 MB.');
    setBusy('Đang đọc tệp…');
    let files: ZipFile[] | null = null;
    if (zip) {
      try {
        files = (await listZip(zip)).filter(({ name }) => /\.pdf$/i.test(name));
      } catch (problem) {
        setBusy('');
        return setError(problem instanceof ZipProblem ? problem.message : 'Không đọc được tệp ZIP.');
      }
    }
    const sent = await send<Preview>('POST', `sheet-imports/preview`, sheet);
    setBusy('');
    if (!sent.ok) return setError(explain(sent.problem));
    setZipFiles(files);
    setPreview(sent.data);
    // Dòng đã nhập lần trước mà có tệp: chọn sẵn, để tải nốt tệp còn thiếu.
    setChosen(new Set(sent.data.entries.filter(({ status, file }) => status === 'new' || (status === 'imported' && file)).map(({ number }) => number)));
  }

  /** Tệp ở cột tep có trong ZIP không. */
  const fileState = (entry: Entry): { found: ZipFile | null; note: string | null } => {
    if (!entry.file) return { found: null, note: null };
    if (!zipFiles) return { found: null, note: 'Chưa chọn ZIP: biểu ghi vào trước, tải tệp sau.' };
    const found = match(zipFiles, entry.file);
    if (!found) return { found: null, note: `Không thấy ${entry.file} trong ZIP: biểu ghi vẫn vào, chưa có tệp.` };
    if (found.encrypted) return { found: null, note: `${found.name} có mật khẩu, không tải được.` };
    if (found.size > MAX_PDF) return { found: null, note: `${found.name} lớn hơn 200 MB.` };
    return { found, note: null };
  };
  const unused = preview && zipFiles
    ? zipFiles.filter((f) => !preview.entries.some((e) => e.file && match(zipFiles, e.file) === f))
    : [];

  async function run() {
    if (!sheet || !preview || busy) return;
    setBusy(`Đang nhập ${chosen.size} dòng…`);
    setError('');
    const query = new URLSearchParams({ digest: preview.digest, name: sheet.name.slice(0, 200), numbers: [...chosen].join(',') });
    const sent = await send<{ importId: string; created: number; skipped: number; records: Created[] }>('POST', `sheet-imports?${query}`, sheet);
    if (!sent.ok) {
      setBusy('');
      return setError(sent.problem.status === 0 ? 'Mất kết nối giữa chừng. Hãy chọn lại hai tệp và nhập lại: dòng đã vào sẽ được nhận ra, không bị trùng.' : explain(sent.problem));
    }
    const { created, skipped, records } = sent.data;
    const titles = new Map(preview.entries.map((e) => [e.number, e.title ?? '']));
    const queue: Job[] = records.filter((r) => r.file).map((r) => ({
      number: r.number, id: r.id, title: titles.get(r.number) ?? '', file: r.file!, percent: 0,
      ...(r.hasFile ? { state: 'skipped', note: 'Đã có tệp từ lần trước' } : { state: 'waiting', note: '' }),
    }));
    setJobs(queue);
    const summary = `Đã nhập ${created} biểu ghi dưới dạng bản nháp${skipped ? `, ${skipped} dòng đã có từ lần trước` : ''}.`;
    setDone(summary);
    await uploadAll(queue, records);
    setBusy('');
    router.refresh();
  }

  async function uploadAll(queue: Job[], records: Created[]) {
    const update = (number: number, change: Partial<Job>) => setJobs((all) => all.map((j) => (j.number === number ? { ...j, ...change } : j)));
    stop.current = new AbortController();
    for (const job of queue) {
      if (job.state !== 'waiting' || stop.current.signal.aborted) continue;
      const entry = preview!.entries.find((e) => e.number === job.number)!;
      const { found, note } = fileState(entry);
      if (!found || !zip) {
        update(job.number, { state: 'skipped', note: note ?? 'Không có tệp' });
        continue;
      }
      setBusy(`Đang gửi ${found.name}…`);
      update(job.number, { state: 'sending', note: 'Đang giải nén' });
      let pdf: File;
      try {
        pdf = await extract(zip, found);
      } catch (problem) {
        update(job.number, { state: 'failed', note: problem instanceof ZipProblem ? problem.message : 'Không giải nén được' });
        continue;
      }
      const record = records.find((r) => r.number === job.number)!;
      // Quyền đọc mặc định: chưa cho ai đọc. Thủ thư đặt sau ở từng biểu ghi.
      const begun = await send<Upload>('POST', `records/${record.id}/uploads`, { fileName: pdf.name, size: pdf.size, label: record.label ?? 'Toàn văn', policy: { level: 'closed' } });
      if (!begun.ok) {
        update(job.number, { state: 'failed', note: explain(begun.problem) });
        continue;
      }
      update(job.number, { note: 'Đang gửi' });
      const outcome = await transfer(begun.data, pdf, stop.current.signal, (bytes) => update(job.number, { percent: Math.round((bytes / pdf.size) * 100) }));
      if (outcome === 'aborted') update(job.number, { state: 'failed', note: 'Đã dừng' });
      else if ('problem' in outcome) update(job.number, { state: 'failed', note: explain(outcome.problem) });
      else update(job.number, { state: 'done', percent: 100, note: 'Đã gửi, máy chủ đang quét virus và cất vào kho' });
    }
  }

  async function undo(batch: ImportBatch) {
    if (busy || !window.confirm(`Xoá ${batch.untouched} bản nháp chưa ai sửa của lần nhập “${batch.fileName}”?`)) return;
    setBusy('Đang hoàn tác…');
    const sent = await send<{ removed: number; kept: number }>('POST', `imports/${batch.id}/undo`);
    setBusy('');
    if (!sent.ok) return setError(explain(sent.problem));
    setDone(`Đã xoá ${sent.data.removed} bản nháp${sent.data.kept ? `, giữ ${sent.data.kept} biểu ghi đã có tệp số hoặc đã có người làm tiếp` : ''}.`);
    router.refresh();
  }

  const count = (status: Entry['status']) => preview?.entries.filter((e) => e.status === status).length ?? 0;
  const selectable = (e: Entry) => e.status === 'new' || e.status === 'duplicate' || e.status === 'imported';
  const sending = jobs.some(({ state }) => state === 'sending' || state === 'waiting');
  const finished = jobs.length > 0 && !sending;
  return (
    <>
      <section className="panel">
        <p className="links">
          <a href="/api/bien-muc/sheet-imports/template?format=xlsx" download>Tải tệp mẫu Excel (.xlsx)</a>
          <a href="/api/bien-muc/sheet-imports/template?format=csv" download>Tải tệp mẫu CSV</a>
        </p>
        <div className="grid">
          <Field id="bang-tinh" label="Bảng tính" hint="Tệp .xlsx hoặc .csv UTF-8, dòng đầu là tên cột như tệp mẫu. Tối đa 10 MB và 1.000 dòng.">
            {(aria) => <input {...aria} type="file" accept=".xlsx,.csv,.txt" disabled={busy !== ''} onChange={(e) => { setSheet(e.target.files?.[0] ?? null); reset(); }} />}
          </Field>
          <Field id="zip" label="Tệp ZIP chứa các PDF (không bắt buộc)" hint="Cột tep ghi tên PDF trong ZIP. Tệp mở ngay trên máy này, gửi lên từng PDF một.">
            {(aria) => <input {...aria} type="file" accept=".zip,application/zip" disabled={busy !== ''} onChange={(e) => { setZip(e.target.files?.[0] ?? null); reset(); }} />}
          </Field>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row-buttons">
          <button type="button" className="main" disabled={!sheet || busy !== ''} onClick={() => void check()}>Xem trước</button>
          {sending && <button type="button" onClick={() => stop.current?.abort()}>Dừng gửi tệp</button>}
        </div>
        <p role="status" className={done ? 'good' : 'muted'}>{busy || done}{done && !sending && <> <a href="/bien-muc?status=staff">Mở danh sách bản nháp</a></>}</p>
      </section>

      {jobs.length > 0 && (
        <section className="panel" aria-labelledby="gui-tep">
          <h2 id="gui-tep">Tệp PDF: {jobs.filter((j) => j.state === 'done').length} đã gửi, {jobs.filter((j) => j.state === 'failed').length} lỗi, {jobs.filter((j) => j.state === 'skipped').length} bỏ qua</h2>
          {finished && jobs.some((j) => j.state === 'failed') && (
            <p className="notice">Tệp lỗi có thể gửi lại: chọn lại đúng bảng tính và ZIP, bấm Xem trước rồi Nhập. Biểu ghi đã có tệp sẽ được bỏ qua.</p>
          )}
          <ul className="records">
            {jobs.map((job) => (
              <li key={job.number}>
                <div>
                  <h3><a href={`/bien-muc/${job.id}`}>{job.number}. {job.title}</a></h3>
                  <p>{job.file}{job.note && ` · ${job.note}`}</p>
                  {job.state === 'sending' && <progress max={100} value={job.percent} aria-label={`Đang gửi ${job.file}`} />}
                </div>
                <span className={`tag ${job.state === 'done' ? 'new' : job.state === 'failed' ? 'error' : ''}`}>
                  {{ waiting: 'Chờ', sending: `${job.percent}%`, done: 'Đã gửi', failed: 'Lỗi', skipped: 'Bỏ qua' }[job.state]}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {preview && jobs.length === 0 && (
        <section className="panel">
          <h2 tabIndex={-1} ref={heading}>Xem trước {preview.entries.length} dòng</h2>
          <p>{(Object.keys(STATUS) as Entry['status'][]).filter(count).map((s) => `${count(s)} ${STATUS[s].toLowerCase()}`).join(', ')}.</p>
          {preview.unknownColumns.length > 0 && <p className="notice">Cột không dùng, sẽ bỏ qua: {preview.unknownColumns.join(', ')}.</p>}
          {unused.length > 0 && <p className="notice">Tệp trong ZIP mà không dòng nào dùng: {unused.slice(0, 20).map(({ name }) => name).join(', ')}{unused.length > 20 && ` và ${unused.length - 20} tệp khác`}.</p>}
          <div className="actions">
            <button type="button" className="main" disabled={!chosen.size || busy !== ''} onClick={() => void run()}>Nhập {chosen.size} dòng đã chọn</button>
            <button type="button" onClick={() => setChosen(new Set(preview.entries.filter(({ status }) => status === 'new').map(({ number }) => number)))}>Chọn lại phần sẵn sàng</button>
            <button type="button" onClick={() => setChosen(new Set())}>Bỏ chọn hết</button>
          </div>
          <ul className="records preview">
            {preview.entries.map((entry) => {
              const { found, note } = fileState(entry);
              return (
                <li key={entry.number}>
                  <label>
                    <input type="checkbox" disabled={!selectable(entry) || busy !== ''} checked={chosen.has(entry.number)}
                      onChange={(e) => { const next = new Set(chosen); if (e.target.checked) next.add(entry.number); else next.delete(entry.number); setChosen(next); }} />
                    <span>
                      <strong>Dòng {entry.number}. {entry.title ?? 'Chưa có nhan đề'}</strong>
                      <span>{[entry.authors.join('; '), entry.publishedYear, entry.isbn.join(', '), entry.unit && `khoa ${entry.unit}`, entry.collections.join(', ')].filter(Boolean).join(' · ')}</span>
                      {entry.file && <span>{found ? `Tệp ${found.name}, ${(found.size / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `Tệp ${entry.file}`}</span>}
                    </span>
                  </label>
                  <div>
                    <span className={`tag ${entry.status}`}>{STATUS[entry.status]}</span>
                    {entry.errors.map((text) => <p key={text} className="error">{text}</p>)}
                    {entry.duplicateOf && (
                      <p>Giống {entry.duplicateOf.id ? <a href={`/bien-muc/${entry.duplicateOf.id}`} target="_blank" rel="noreferrer">{entry.duplicateOf.title}<span className="visually-hidden"> (mở thẻ mới)</span></a> : entry.duplicateOf.title}</p>
                    )}
                    {entry.status !== 'error' && note && <p className="muted">{note}</p>}
                    {entry.warnings.map((text) => <p key={text} className="muted">{text}</p>)}
                  </div>
                </li>
              );
            })}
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
                  <h3>{batch.fileName} <span className="tag">{batch.format === 'sheet' ? 'Bảng tính' : 'MARC'}</span></h3>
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
