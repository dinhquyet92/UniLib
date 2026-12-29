'use client';
import { EmptyState, Notice, Stepper, Tag } from '@unilib/ui';
import { useEffect, useRef, useState } from 'react';
import { Field } from '../../components/field';
import { when } from '../../lib/cataloging';
import type { Upload } from '../../lib/online';
import { explain, send, sendTo } from '../../lib/send';
import { transfer } from '../../lib/transfer';
import { blocked, type CheckedItem, checkItem, groupItems, type PackageItem } from './saf-package';
import { EXPORT_STATUS, FILE_STATE, type Item, type Job, MAX_BROWSER_ITEMS, type Status } from './types';

const POLL_MS = 3_000;
type Step = 'choose' | 'preview' | 'run' | 'result';
interface Row { readonly checked: CheckedItem; readonly reason: string | null; readonly server: Item | null }
const SERVER_STATUS = { created: 'Sẵn sàng', duplicate: 'Đã nhập trước đây', error: 'Lỗi', undone: 'Đã hoàn tác' } as const;

/** Tab Nhập: chọn thư mục gói, kiểm trước, nhập thành bản nháp, gửi tệp, so SHA-256, hoàn tác. */
export function ImportPanel({ status, recent }: { status: Status; recent: Job[] }) {
  const [step, setStep] = useState<Step>('choose');
  const [items, setItems] = useState<PackageItem[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [results, setResults] = useState<Item[]>([]);
  const [job, setJob] = useState<Job | null>(null);
  const [past, setPast] = useState(recent);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const stop = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const off = !status.enabled;
  useEffect(() => { if (step === 'preview' || step === 'result') heading.current?.focus(); }, [step]);
  useEffect(() => () => stop.current?.abort(), []);

  const reset = () => { setStep('choose'); setRows([]); setResults([]); setJob(null); setError(''); setDone(''); setProgress(''); };

  function choose(list: FileList | null) {
    reset();
    const { items: found, problems: issues } = groupItems(list ? [...list] : []);
    setItems(found);
    setProblems(issues);
    if (found.length > MAX_BROWSER_ITEMS) setProblems([...issues, `Gói có ${found.length.toLocaleString('vi-VN')} mục, nhiều hơn ${MAX_BROWSER_ITEMS} mục của màn hình này. Hãy dùng lệnh bulk-import cho gói lớn.`]);
  }

  async function preview() {
    if (busy || !items.length || problems.length) return;
    setBusy(true);
    setError('');
    const next: Row[] = [];
    for (const [index, item] of items.entries()) {
      setProgress(`Đang kiểm mục ${index + 1}/${items.length}: ${item.name}`);
      const checked = await checkItem(item);
      const reason = blocked(checked);
      let server: Item | null = null;
      if (!reason) {
        const sent = await sendTo<Item>('nhap-xuat', 'POST', 'imports/preview-item', body(checked));
        if (!sent.ok) {
          setBusy(false);
          setProgress('');
          return setError(explain(sent.problem));
        }
        server = sent.data;
      }
      next.push({ checked, reason, server });
    }
    setRows(next);
    setProgress('');
    setBusy(false);
    setStep('preview');
  }

  async function run() {
    if (busy) return;
    const ready = rows.filter(({ reason, server }) => !reason && server && server.status !== 'error');
    if (!ready.length) return;
    setBusy(true);
    setError('');
    setStep('run');
    stop.current = new AbortController();
    const begun = await sendTo<Job>('nhap-xuat', 'POST', 'imports', { name: `goi-${new Date().toISOString().slice(0, 10)}` });
    if (!begun.ok) {
      setBusy(false);
      setStep('preview');
      return setError(explain(begun.problem));
    }
    setJob(begun.data);
    const added: Item[] = [];
    for (const [index, { checked }] of ready.entries()) {
      setProgress(`Đang nhập mục ${index + 1}/${ready.length}: ${checked.name}`);
      const sent = await sendTo<Item>('nhap-xuat', 'POST', `imports/${begun.data.id}/items`, body(checked));
      if (!sent.ok) {
        setError(`${checked.name}: ${explain(sent.problem)}`);
        break;
      }
      added.push(sent.data);
      const record = sent.data.instanceId;
      if (!record || sent.data.status === 'error') continue;
      for (const expected of sent.data.files) {
        if (expected.state !== 'waiting') continue; // đã có từ lần nhập trước
        const file = checked.files.find(({ name }) => name === expected.name)?.file;
        if (!file) continue;
        setProgress(`Đang gửi ${expected.name} (${index + 1}/${ready.length})`);
        // Quyền đọc: chưa cho ai đọc. Thủ thư đặt sau ở từng biểu ghi.
        const upload = await send<Upload>('POST', `records/${record}/uploads`, { fileName: file.name, size: file.size, label: expected.label, policy: { level: 'closed' } });
        if (!upload.ok) {
          setError(`${expected.name}: ${explain(upload.problem)}`);
          continue;
        }
        const outcome = await transfer(upload.data, file, stop.current.signal, () => undefined);
        if (outcome === 'aborted') break;
        if ('problem' in outcome) setError(`${expected.name}: ${explain(outcome.problem)}`);
      }
      if (stop.current.signal.aborted) break;
    }
    setResults(added);
    await settle(begun.data.id);
  }

  /** Chờ worker quét và cất tệp, rồi chốt lần nhập. Mỗi vòng đọc lại tình trạng từ máy chủ (SHA-256 trong kho so với gói). */
  async function settle(id: string) {
    setProgress('Máy chủ đang quét virus và cất tệp vào kho…');
    for (let round = 0; round < 200 && !stop.current?.signal.aborted; round++) {
      const sent = await sendTo<{ job: Job; items: Item[] }>('nhap-xuat', 'GET', `imports/${id}`);
      if (sent.ok) {
        setResults(sent.data.items);
        if (!sent.data.items.some(({ files }) => files.some(({ state }) => state === 'processing'))) break;
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    const finished = await sendTo<{ job: Job; summary: Record<string, number>; items: Item[] }>('nhap-xuat', 'POST', `imports/${id}/finish`);
    setBusy(false);
    setProgress('');
    if (!finished.ok) return setError(explain(finished.problem));
    setResults(finished.data.items);
    setJob(finished.data.job);
    setPast((all) => [finished.data.job, ...all.filter((j) => j.id !== id)]);
    const { summary } = finished.data;
    setDone(`Đã nhập ${summary.created} biểu ghi nháp${summary.duplicate ? `, ${summary.duplicate} mục đã có từ trước` : ''}; ${summary.verified} tệp đúng SHA-256${summary.mismatch ? `, ${summary.mismatch} tệp SAI SHA-256` : ''}.`);
    setStep('result');
  }

  async function undo(target: Job) {
    if (busy || !window.confirm(`Hoàn tác lần nhập “${target.name}”? Bản nháp chưa ai sửa và chưa có tệp số sẽ bị xoá; phần còn lại được giữ.`)) return;
    setBusy(true);
    const sent = await sendTo<{ removed: number; kept: number }>('nhap-xuat', 'POST', `imports/${target.id}/undo`);
    setBusy(false);
    if (!sent.ok) return setError(explain(sent.problem));
    setDone(`Đã xoá ${sent.data.removed} bản nháp${sent.data.kept ? `, giữ ${sent.data.kept} biểu ghi đã có tệp số hoặc đã có người làm tiếp` : ''}.`);
    setPast((all) => all.map((j) => (j.id === target.id ? { ...j, status: 'undone' } : j)));
    if (job?.id === target.id) setJob({ ...job, status: 'undone' });
  }

  const steps = [
    { label: 'Chọn gói', state: step === 'choose' ? 'now' : 'done' },
    { label: 'Xem trước', state: step === 'preview' ? 'now' : step === 'choose' ? 'todo' : 'done' },
    { label: 'Nhập và gửi tệp', state: step === 'run' ? 'now' : step === 'result' ? 'done' : 'todo' },
    { label: 'Kết quả', state: step === 'result' ? 'now' : 'todo' },
  ] as const;
  const okCount = rows.filter(({ reason, server }) => !reason && server && server.status !== 'error').length;

  return (
    <>
      {off && <Notice tone="warn">Tính năng nhập/xuất hàng loạt đang tắt. Quản trị trường bật ở mục Tính năng.</Notice>}
      <Stepper label="Các bước nhập" steps={steps} />
      <section className="panel" aria-labelledby="nhap-chon">
        <h2 id="nhap-chon">Chọn gói</h2>
        <Field id="goi" label="Thư mục gói UniLib SAF" hint={`Chọn thư mục gói (thư mục chứa bagit.txt). Tối đa ${MAX_BROWSER_ITEMS} mục; gói lớn hơn dùng lệnh bulk-import. Gói không gửi nguyên khối: trình duyệt đọc tại chỗ và gửi từng tệp.`}>
          {(aria) => (
            // webkitdirectory chưa có trong kiểu chuẩn của React.
            <input {...aria} type="file" multiple disabled={busy || off} onChange={(e) => choose(e.target.files)}
              {...({ webkitdirectory: '' } as Record<string, string>)} />
          )}
        </Field>
        {problems.map((text) => <p key={text} className="error" role="alert">{text}</p>)}
        {items.length > 0 && !problems.length && <p className="muted">Tìm thấy {items.length.toLocaleString('vi-VN')} mục.</p>}
        <div className="row-buttons">
          <button type="button" className="main" disabled={!items.length || problems.length > 0 || busy || off} onClick={() => void preview()}>Kiểm trước</button>
          {busy && step === 'run' && <button type="button" onClick={() => stop.current?.abort()}>Dừng gửi tệp</button>}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <p role="status" className={done ? 'good' : 'muted'}>{progress || done}</p>
      </section>

      {step === 'preview' && (
        <section className="panel" aria-labelledby="nhap-xem">
          <h2 id="nhap-xem" tabIndex={-1} ref={heading}>Xem trước {rows.length} mục</h2>
          <p>{okCount} mục nhập được, {rows.length - okCount} mục bị loại. Mục vào ở dạng <strong>bản nháp</strong>, tệp PDF vào ở chế độ chưa cho ai đọc; handle trong gói không được nhập.</p>
          <div className="actions">
            <button type="button" className="main" disabled={!okCount || busy || off} onClick={() => void run()}>Nhập {okCount} mục</button>
            <button type="button" onClick={reset}>Chọn gói khác</button>
          </div>
          <ul className="records preview">
            {rows.map(({ checked, reason, server }) => (
              <li key={checked.name}>
                <div>
                  <h3>{checked.name}. {server?.title ?? 'Chưa đọc được nhan đề'}</h3>
                  <p>{checked.files.map(({ name }) => name).join(', ') || 'Không có tệp'}</p>
                  {reason && <p className="error">{reason}</p>}
                  {server?.errors.map((text) => <p key={text} className="error">{text}</p>)}
                  {server?.warnings.map((text) => <p key={text} className="muted">{text}</p>)}
                </div>
                {reason ? <Tag tone="bad">Loại</Tag> : <Tag tone={server?.status === 'error' ? 'bad' : server?.status === 'duplicate' ? 'warn' : 'ok'}>{SERVER_STATUS[server?.status ?? 'error']}</Tag>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {(step === 'run' || step === 'result') && (
        <section className="panel" aria-labelledby="nhap-ket-qua" aria-busy={step === 'run'}>
          <h2 id="nhap-ket-qua" tabIndex={-1} ref={heading}>{step === 'run' ? 'Đang nhập…' : 'Kết quả'}</h2>
          {results.length === 0
            ? <EmptyState title="Chưa có mục nào được nhập">Các mục sẽ hiện ở đây ngay khi máy chủ nhận.</EmptyState>
            : (
              <ul className="records" aria-live="polite">
                {results.map((item) => (
                  <li key={item.seq}>
                    <div>
                      <h3>{item.instanceId ? <a href={`/bien-muc/${item.instanceId}`}>{item.name}. {item.title}</a> : `${item.name}. ${item.title ?? ''}`}</h3>
                      {item.files.map((file) => (
                        <p key={file.name}>{file.name}: <Tag tone={FILE_STATE[file.state].tone}>{FILE_STATE[file.state].label}</Tag>{file.problem && ` ${file.problem}`}</p>
                      ))}
                      {item.errors.map((text) => <p key={text} className="error">{text}</p>)}
                    </div>
                    <Tag tone={item.status === 'error' ? 'bad' : item.status === 'duplicate' ? 'warn' : 'ok'}>{SERVER_STATUS[item.status]}</Tag>
                  </li>
                ))}
              </ul>
            )}
          {step === 'result' && job && job.status !== 'undone' && (
            <div className="row-buttons">
              <button type="button" disabled={busy} onClick={() => void undo(job)}>Hoàn tác lần nhập này</button>
              <a className="ul-btn" href="/bien-muc?status=staff">Mở danh sách bản nháp</a>
            </div>
          )}
        </section>
      )}

      <section className="panel" aria-labelledby="nhap-gan-day">
        <h2 id="nhap-gan-day">Các lần nhập gần đây</h2>
        {past.length === 0
          ? <EmptyState title="Chưa có lần nhập nào">Chọn một gói ở trên để bắt đầu.</EmptyState>
          : (
            <ul className="records">
              {past.map((item) => (
                <li key={item.id}>
                  <div>
                    <h3>{item.name} <Tag tone={EXPORT_STATUS[item.status].tone}>{EXPORT_STATUS[item.status].label}</Tag></h3>
                    <p>{item.by}, {when(item.createdAt)} · {item.total} mục</p>
                  </div>
                  {item.status !== 'undone' && <button type="button" disabled={busy} aria-label={`Hoàn tác lần nhập ${item.name}`} onClick={() => void undo(item)}>Hoàn tác</button>}
                </li>
              ))}
            </ul>
          )}
      </section>
    </>
  );
}

const body = ({ name, dublinCore, contents, unilib, files }: CheckedItem) =>
  ({ name, dublinCore, contents, unilib, files: files.flatMap(({ name: file, sha256 }) => (sha256 ? [{ name: file, sha256 }] : [])) });
