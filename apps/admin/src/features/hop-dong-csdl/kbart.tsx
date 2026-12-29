'use client';
import { EmptyState, Tag } from '@unilib/ui';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { day, type KbartData, type KbartResource } from './types';
import { Result, useAction } from './use-action';

/** Nén gzip trước khi gửi nếu trình duyệt hỗ trợ: tệp 20 MB sau khi nén lọt giới hạn 10 MB của thân yêu cầu. */
async function pack(file: File): Promise<Blob> {
  if (typeof CompressionStream === 'undefined') return file;
  return new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).blob();
}

export function Kbart({ data }: { data: KbartData }) {
  if (data.resources.length === 0) return <EmptyState title="Chưa có cơ sở dữ liệu">Khai cơ sở dữ liệu ở trang “CSDL mua” trước khi nhập KBART.</EmptyState>;
  return (
    <>
      <p className="muted">Nhập tệp KBART dạng TSV (UTF-8), tối đa 20 MB và 200.000 dòng. Mỗi lần nhập thay toàn bộ nhan đề của cơ sở dữ liệu đó. Dòng lỗi được báo và bỏ qua.</p>
      {data.resources.map((resource) => <Panel key={resource.id} resource={resource} maxBytes={data.maxBytes} />)}
    </>
  );
}

function Panel({ resource, maxBytes }: { resource: KbartResource; maxBytes: number }) {
  const { busy, problem, errors, done, run } = useAction();
  const [file, setFile] = useState<File | null>(null);
  const [picked, setPicked] = useState(0);
  const [tooBig, setTooBig] = useState('');
  const [result, setResult] = useState<{ rowsOk: number; rowsBad: number; errors: { line: number; message: string }[] } | null>(null);
  const upload = async (event: FormEvent) => {
    event.preventDefault();
    if (!file) return;
    if (file.size > maxBytes) { setTooBig(`Tệp ${(file.size / 1048576).toFixed(1)} MB, quá 20 MB`); return; }
    setTooBig('');
    const reply = await run<NonNullable<typeof result>>('POST', `kbart/${resource.id}?name=${encodeURIComponent(file.name)}`, await pack(file), (r) => `Đã nhập ${r.rowsOk.toLocaleString('vi')} nhan đề, ${r.rowsBad.toLocaleString('vi')} dòng lỗi.`);
    if (reply) { setResult(reply); setFile(null); setPicked(picked + 1); }
  };
  const shown = result ? result.errors : (resource.errors ?? []);
  const bad = result ? result.rowsBad : (resource.rowsBad ?? 0);
  return (
    <section className="panel" aria-labelledby={`kb-${resource.id}`}>
      <h2 id={`kb-${resource.id}`}>{resource.name}</h2>
      <p className="muted">
        {resource.titles.toLocaleString('vi')} nhan đề
        {resource.importedAt && `, nhập lần cuối ${day(resource.importedAt.slice(0, 10))}`}
        {bad > 0 && <> <Tag tone="warn">{bad.toLocaleString('vi')} dòng lỗi</Tag></>}
      </p>
      <form onSubmit={upload} noValidate>
        <Field id={`kb-f-${resource.id}`} label="Tệp KBART (.tsv hoặc .txt)" error={errors.file ?? (tooBig || undefined)}>
          {(aria) => <input key={picked} {...aria} type="file" accept=".tsv,.txt,text/tab-separated-values,text/plain" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
        </Field>
        <button type="submit" className="main" disabled={busy || !file}>Nhập KBART</button>
      </form>
      <Result done={done} problem={problem} />
      {shown.length > 0 && (
        <details>
          <summary>Dòng lỗi ({shown.length === 200 ? 'hiện 200 dòng đầu' : shown.length})</summary>
          <div className="scroll">
            <table>
              <caption className="ul-vh">Dòng lỗi KBART của {resource.name}</caption>
              <thead><tr><th scope="col">Dòng</th><th scope="col">Lỗi</th></tr></thead>
              <tbody>{shown.map((e) => <tr key={e.line}><td>{e.line}</td><td>{e.message}</td></tr>)}</tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
