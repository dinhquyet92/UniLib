'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { when } from '../lib/cataloging';
import { FEEDS, type FeedKind, sendReserves } from '../lib/reserves';
import { explain } from '../lib/send';
import { Field } from './field';
import styles from './reading-list.module.css';

export interface FeedBatch {
  readonly id: string;
  readonly kind: FeedKind;
  readonly fileName: string | null;
  readonly createdAt: string;
  readonly by: string | null;
  readonly summary: Record<string, number>;
}
interface Line {
  readonly line: number;
  readonly status: 'new' | 'update' | 'same' | 'skip' | 'error';
  readonly label: string;
  readonly errors: string[];
  readonly warnings: string[];
  readonly match?: { kind: 'found' | 'suggested' | 'missing' | 'taken' | 'kept'; title: string | null };
}
interface Plan {
  readonly digest: string;
  readonly lines: Line[];
  readonly ignoredColumns: string[];
  readonly summary: Record<string, number>;
  readonly sections?: { code: string; course: string; before: number; add: number; remove: number; removed: string[]; guarded: boolean }[];
  readonly absent?: { course: string; title: string }[];
  readonly needsConfirm: boolean;
}
const STATUS: Record<Line['status'], [string, string]> = {
  new: ['Thêm mới', 'new'], update: ['Cập nhật', 'staff'], same: ['Không đổi', ''], skip: ['Bỏ qua', ''], error: ['Lỗi', 'error'],
};
const MATCH: Record<NonNullable<Line['match']>['kind'], string> = {
  found: 'Đã có (trùng ISBN)', suggested: 'Gợi ý', missing: 'Chưa có', taken: 'Trùng dòng khác', kept: 'Giữ như trước',
};
const KIND_LABEL: Record<FeedKind, string> = { sections: 'Học phần, lớp', enrolments: 'Danh sách lớp', readings: 'Đề cương' };

export function ReservesImport({ recent }: { recent: FeedBatch[] }) {
  const router = useRouter();
  const [kind, setKind] = useState<FeedKind>('sections');
  const [file, setFile] = useState<File | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (plan) heading.current?.focus(); }, [plan]);

  function pick(next: FeedKind) {
    setKind(next);
    setFile(null);
    setPlan(null);
    setError('');
    setDone('');
    if (input.current) input.current.value = '';
  }
  async function open(next: File | null) {
    setFile(next);
    setPlan(null);
    setConfirm(false);
    setError('');
    setDone('');
    if (!next) return;
    if (next.size > 5 * 1024 * 1024) return setError('Tệp quá lớn. Mỗi tệp tối đa 5 MB.');
    setBusy('Đang đọc và đối chiếu…');
    const sent = await sendReserves<Plan>('POST', `imports/preview?kind=${kind}`, next);
    setBusy('');
    if (!sent.ok) return setError(explain(sent.problem));
    setPlan(sent.data);
  }
  async function run() {
    if (!file || !plan || busy) return;
    setBusy('Đang nhập…');
    setError('');
    const query = new URLSearchParams({ kind, digest: plan.digest, name: file.name.slice(0, 200), ...(confirm && { confirm: '1' }) });
    const sent = await sendReserves<{ summary: Record<string, number> }>('POST', `imports?${query}`, file);
    setBusy('');
    if (!sent.ok) return setError(sent.problem.status === 0 ? 'Mất kết nối giữa chừng. Chưa có gì được ghi; hãy chọn lại tệp và nhập lần nữa.' : explain(sent.problem));
    const s = sent.data.summary;
    setPlan(null);
    setFile(null);
    if (input.current) input.current.value = '';
    setDone(`Đã nhập: ${s.new ?? 0} dòng mới, ${s.update ?? 0} dòng cập nhật${s.removed ? `, bỏ ${s.removed} người khỏi lớp` : ''}${s.error ? `, bỏ qua ${s.error} dòng lỗi` : ''}.`);
    router.refresh();
  }
  function sample() {
    const feed = FEEDS[kind];
    const text = `\ufeff${feed.columns.map(([name]) => name).join(',')}\r\n${feed.sample.join('\r\n')}\r\n`;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    link.download = `mau-${kind}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  const feed = FEEDS[kind];
  const shown = plan?.lines.filter((line) => line.status !== 'same' || line.warnings.length) ?? [];
  const blocked = !plan || busy !== '' || (plan.needsConfirm && !confirm) || !plan.lines.some((l) => l.status === 'new' || l.status === 'update' || (kind === 'enrolments' && l.status === 'same'));
  return (
    <>
      <ul className={styles.tabs} aria-label="Loại tệp">
        {(Object.keys(FEEDS) as FeedKind[]).map((value, i) => (
          <li key={value}>
            <button type="button" aria-pressed={value === kind} onClick={() => pick(value)}>{i + 1}. {FEEDS[value].label}</button>
          </li>
        ))}
      </ul>
      <section className="panel" aria-labelledby="loai-tep">
        <h2 id="loai-tep">{feed.label}</h2>
        <p>{feed.hint}</p>
        <details>
          <summary>Các cột của tệp</summary>
          <div className="scroll">
            <table className={styles.columns}>
              <thead><tr><th>Cột</th><th>Nội dung</th><th>Bắt buộc</th></tr></thead>
              <tbody>{feed.columns.map(([name, label, required]) => <tr key={name}><td>{name}</td><td>{label}</td><td>{required ? 'Có' : ''}</td></tr>)}</tbody>
            </table>
          </div>
          <p className="hint">Tiêu đề viết có dấu như “Mã học phần” cũng được. Ngày viết 2026-09-07 hoặc 07/09/2026.</p>
        </details>
        <p><button type="button" onClick={sample}>Tải tệp mẫu</button></p>
        <Field id="tep-hoc-lieu" label="Chọn tệp CSV" error={error || undefined}
          hint="CSV bảng mã UTF-8 (trong Excel: Lưu thành “CSV UTF-8”), tối đa 5 MB và 20.000 dòng. Chưa ghi gì cho tới khi bạn xem trước và bấm nhập.">
          {(aria) => <input {...aria} ref={input} type="file" accept=".csv,text/csv" disabled={busy !== ''} onChange={(e) => void open(e.target.files?.[0] ?? null)} />}
        </Field>
        <p role="status" className={done ? 'good' : 'muted'}>{busy || done}</p>
      </section>
      {plan && (
        <section className="panel" aria-labelledby="xem-truoc">
          <h2 id="xem-truoc" tabIndex={-1} ref={heading}>Xem trước {plan.lines.length.toLocaleString('vi')} dòng</h2>
          <ul className={styles.stats}>
            {(['new', 'update', 'same', 'skip', 'error'] as const).filter((s) => plan.summary[s]).map((s) => (
              <li key={s}><strong>{plan.summary[s]!.toLocaleString('vi')}</strong>{STATUS[s][0]}</li>
            ))}
            {kind === 'readings' && (['found', 'suggested', 'missing'] as const).map((s) => (
              <li key={s}><strong>{(plan.summary[s] ?? 0).toLocaleString('vi')}</strong>{MATCH[s]}</li>
            ))}
            {kind === 'enrolments' && <li><strong>{plan.summary.people ?? 0}</strong>Hồ sơ sẽ tạo mới</li>}
          </ul>
          {plan.ignoredColumns.length > 0 && <p className="muted">Bỏ qua các cột không dùng: {plan.ignoredColumns.join(', ')}.</p>}
          {plan.sections && plan.sections.length > 0 && (
            <div className="scroll">
              <table>
                <thead><tr><th>Lớp</th><th>Đang có</th><th>Thêm</th><th>Bỏ khỏi lớp</th></tr></thead>
                <tbody>
                  {plan.sections.map((s) => (
                    <tr key={s.code}>
                      <td>{s.code}<small>{s.course}</small></td>
                      <td>{s.before}</td>
                      <td>{s.add}</td>
                      <td className={s.guarded ? 'bad' : undefined}>
                        {s.remove}{s.removed.length > 0 && <small>{s.removed.join(', ')}{s.remove > s.removed.length && '…'}</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {plan.needsConfirm && (
            <div className="alert" role="alert">
              <h2>Lần nhập này bỏ nhiều người khỏi lớp</h2>
              <p>Ít nhất một lớp mất hơn 20% số người. Thường là do tệp xuất thiếu dòng. Hãy so với Quản lý đào tạo trước khi nhập.</p>
              <label><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> Tôi đã kiểm tra, danh sách này đúng</label>
            </div>
          )}
          {plan.absent && plan.absent.length > 0 && (
            <details>
              <summary>{plan.summary.absent} dòng đang có không thấy trong tệp; được giữ nguyên</summary>
              <ul>{plan.absent.map((a) => <li key={`${a.course}${a.title}`}>{a.course} · {a.title}</li>)}</ul>
            </details>
          )}
          <div className="actions">
            <button type="button" className="main" disabled={blocked} onClick={() => void run()}>Nhập tệp này</button>
            <p className="muted">Dòng lỗi được bỏ qua; các dòng khác vẫn vào. Sửa tệp rồi nhập lại thì không sinh dòng trùng.</p>
          </div>
          {shown.length === 0 ? <p className="muted">Mọi dòng đều không đổi so với lần trước.</p> : (
            <ul className="records preview">
              {shown.slice(0, 500).map((line) => (
                <li key={line.line}>
                  <div>
                    <strong>Dòng {line.line}. {line.label}</strong>
                    {line.errors.map((text) => <p key={text} className="error">{text}</p>)}
                    {line.warnings.map((text) => <p key={text}>{text}</p>)}
                  </div>
                  <div className="record-side">
                    <span className={`tag ${STATUS[line.status][1]}`}>{STATUS[line.status][0]}</span>
                    {line.match && <small>{MATCH[line.match.kind]}{line.match.title && `: ${line.match.title}`}</small>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {shown.length > 500 && <p className="muted">Chỉ hiện 500 dòng đầu có thay đổi hay có lỗi.</p>}
        </section>
      )}
      {recent.length > 0 && (
        <section className="panel">
          <h2>Các lần nhập gần đây</h2>
          <ul className="records">
            {recent.map((batch) => (
              <li key={batch.id}>
                <div>
                  <h3>{batch.fileName ?? 'Đồng bộ tự động'}</h3>
                  <p>{KIND_LABEL[batch.kind]} · {batch.by ?? 'hệ thống'}, {when(batch.createdAt)}</p>
                </div>
                <small className="muted">{batch.summary.new ?? 0} mới, {batch.summary.update ?? 0} cập nhật, {batch.summary.error ?? 0} lỗi</small>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
