'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, sendTo } from '../../lib/send';
import { day, type Format, type Imported, type Line, REASONS, type Transfer, type Transfers, vnd } from './types';
import styles from './thu-phi.module.css';

const COLUMNS: [keyof Format, string][] = [['ref', 'Cột số bút toán'], ['date', 'Cột ngày giao dịch'], ['amount', 'Cột số tiền vào'], ['content', 'Cột nội dung']];

/** Tải sao kê (xem trước rồi mới ghi), xử lý khoản không tự khớp được và tiền chuyển thừa. */
export function Reconcile({ format, transfers: { pending, excess, recent } }: { format: Format; transfers: Transfers }) {
  return (
    <>
      <Upload format={format} />
      <section className="panel" aria-labelledby="cho">
        <h2 id="cho">Chờ xử lý{pending.length > 0 && ` (${pending.length})`}</h2>
        {pending.length === 0 ? <p className="muted">Không có khoản nào đang chờ.</p> : (
          <ul className={styles.transfers}>{pending.map((t) => <Pending key={t.id} transfer={t} />)}</ul>
        )}
      </section>
      {excess.length > 0 && (
        <section className="panel" aria-labelledby="thua">
          <h2 id="thua">Tiền thừa ({excess.length})</h2>
          <p className="muted">Bạn đọc chuyển nhiều hơn số nợ. Hoàn trả theo quy định của trường rồi ghi lại cách xử lý.</p>
          <ul className={styles.transfers}>{excess.map((t) => <Excess key={t.id} transfer={t} />)}</ul>
        </section>
      )}
      <section className="panel" aria-labelledby="xong">
        <h2 id="xong">Đã xử lý gần đây</h2>
        {recent.length === 0 ? <p className="muted">Chưa có khoản nào.</p> : (
          <div className={styles.scroll} tabIndex={0} role="region" aria-labelledby="xong">
            <table>
              <thead><tr><th scope="col">Ngày</th><th scope="col">Số bút toán</th><th scope="col">Số tiền</th><th scope="col">Kết quả</th></tr></thead>
              <tbody>
                {recent.map((t) => (
                  <tr key={t.id}>
                    <td>{day(t.occurredOn)}</td>
                    <td>{t.bankRef}</td>
                    <td>{vnd(t.amount)}</td>
                    <td>
                      {t.status === 'ignored' ? `Bỏ qua: ${t.note}` : `Ghi ${vnd(t.posted!)} cho ${t.name} (${t.code ?? 'chưa có mã'})`}
                      {t.excessNote && `. Tiền thừa: ${t.excessNote}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function Upload({ format }: { format: Format }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<Imported | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [columns, setColumns] = useState(format);
  const [saved, setSaved] = useState('');

  const send = async (dry: boolean) => {
    if (!file) return setProblem('Hãy chọn tệp sao kê.');
    setBusy(true);
    setProblem('');
    const reply = await sendTo<Imported>('thu-phi', 'POST', `statements${dry ? '?dry=1' : ''}`, file);
    setBusy(false);
    if (!reply.ok) {
      setResult(null);
      return setProblem(explain(reply.problem));
    }
    setResult(reply.data);
    if (!dry) router.refresh();
  };
  const saveColumns = async (event: FormEvent) => {
    event.preventDefault();
    setSaved('');
    setProblem('');
    const reply = await sendTo('thu-phi', 'PUT', 'format', columns);
    if (!reply.ok) return setProblem(explain(reply.problem));
    setResult(null);
    setSaved('Đã lưu tên cột.');
  };
  const writable = result?.dry ? result.lines.filter((l) => l.result === 'posted' || l.result === 'pending').length : 0;

  return (
    <section className="panel" aria-labelledby="tai">
      <h2 id="tai">Tải sao kê</h2>
      <Field id="sao-ke" label="Tệp sao kê (CSV)" hint="Tệp Excel thì lưu dưới dạng “CSV UTF-8” trước khi tải lên.">
        {(aria) => <input {...aria} type="file" accept=".csv,.txt,.tsv,text/csv" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); setProblem(''); }} />}
      </Field>
      <p className="row-buttons">
        <button type="button" disabled={busy || !file} onClick={() => send(true)}>Xem trước</button>
        {writable > 0 && <button type="button" className="main" disabled={busy} onClick={() => send(false)}>Ghi {writable} khoản</button>}
      </p>
      {problem && <p className="bad" role="alert">{problem}</p>}
      {result && <Report result={result} />}
      <details>
        <summary>Tên cột trong sao kê</summary>
        <form onSubmit={saveColumns}>
          <p className="muted">Ghi đúng tên ở dòng tiêu đề của tệp ngân hàng.</p>
          <div className={styles.columns}>
            {COLUMNS.map(([key, label]) => (
              <Field key={key} id={`cot-${key}`} label={label}>
                {(aria) => <input {...aria} value={columns[key]} maxLength={100} onChange={(e) => setColumns({ ...columns, [key]: e.target.value })} />}
              </Field>
            ))}
          </div>
          <button type="submit">Lưu tên cột</button>
          <p role="status" className="good">{saved}</p>
        </form>
      </details>
    </section>
  );
}

const describe = (line: Line, dry: boolean) => {
  if (line.result === 'already') return 'Đã nhập từ trước';
  if (line.result === 'conflict') return 'Số bút toán đã nhập với số tiền khác, không ghi';
  if (line.result === 'pending') return `Chờ xử lý: ${REASONS[line.reason!] ?? line.reason}`;
  const who = `${line.patron?.name} (${line.patron?.code ?? 'chưa có mã'})`;
  return `${dry ? 'Sẽ ghi' : 'Đã ghi'} ${vnd(line.posted)} cho ${who}${line.excess ? `, thừa ${vnd(line.excess)}` : ''}`;
};

function Report({ result: { dry, lines, errors, skipped } }: { result: Imported }) {
  const count = (kind: Line['result']) => lines.filter((l) => l.result === kind).length;
  return (
    <div role="status">
      <p><strong>
        {dry ? 'Xem trước, chưa ghi gì: ' : 'Đã ghi xong: '}
        {count('posted')} khoản khớp, {count('pending')} chờ xử lý, {count('already')} đã có
        {count('conflict') > 0 && `, ${count('conflict')} lệch số tiền`}.
      </strong>{skipped > 0 && ` Bỏ qua ${skipped} dòng không phải tiền vào.`}</p>
      {errors.length > 0 && <ul className="bad">{errors.map((e) => <li key={e.line}>Dòng {e.line}: {e.message}</li>)}</ul>}
      {lines.length > 0 && (
        <div className={styles.scroll} tabIndex={0} role="region" aria-label="Các dòng trong tệp">
          <table>
            <thead><tr><th scope="col">Ngày</th><th scope="col">Số bút toán</th><th scope="col">Số tiền</th><th scope="col">Nội dung</th><th scope="col">Xử lý</th></tr></thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.line}>
                  <td>{day(line.occurredOn)}</td><td>{line.bankRef}</td><td>{vnd(line.amount)}</td><td>{line.content}</td><td>{describe(line, dry)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function useAct(id: string) {
  const router = useRouter();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (path: 'assign' | 'ignore' | 'excess', body: object) => {
    setBusy(true);
    setProblem('');
    const reply = await sendTo<{ posted?: number; reason?: string | null }>('thu-phi', 'POST', `transactions/${id}/${path}`, body);
    setBusy(false);
    if (!reply.ok) return setProblem(explain(reply.problem));
    if (reply.data.reason) setProblem(`Chưa ghi được: ${REASONS[reply.data.reason] ?? reply.data.reason}.`);
    router.refresh();
  };
  return { act, problem, busy };
}

const Heading = ({ transfer: t }: { transfer: Transfer }) => (
  <>
    <p><strong>{vnd(t.amount)}</strong> · {day(t.occurredOn)} · {t.bankRef}</p>
    <p className="muted">{t.content || 'Không có nội dung'}</p>
  </>
);

function Pending({ transfer }: { transfer: Transfer }) {
  const { act, problem, busy } = useAct(transfer.id);
  const [code, setCode] = useState(transfer.code ?? '');
  const [note, setNote] = useState('');
  const submit = (path: 'assign' | 'ignore', body: object) => (event: FormEvent) => {
    event.preventDefault();
    void act(path, body);
  };
  return (
    <li aria-label={`Khoản ${transfer.bankRef}`}>
      <Heading transfer={transfer} />
      <p>{REASONS[transfer.reason ?? ''] ?? 'Chưa xử lý'}{transfer.name && `: ${transfer.name} (${transfer.code})`}</p>
      <form className={styles.act} onSubmit={submit('assign', { patronCode: code })}>
        <label>Mã sinh viên, cán bộ <input value={code} required onChange={(e) => setCode(e.target.value)} /></label>
        <button type="submit" disabled={busy}>Ghi cho người này</button>
      </form>
      <form className={styles.act} onSubmit={submit('ignore', { note })}>
        <label>Lý do bỏ qua <input value={note} required maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
        <button type="submit" disabled={busy}>Bỏ qua</button>
      </form>
      {problem && <p className="bad" role="alert">{problem}</p>}
    </li>
  );
}

function Excess({ transfer }: { transfer: Transfer }) {
  const { act, problem, busy } = useAct(transfer.id);
  const [note, setNote] = useState('');
  return (
    <li aria-label={`Khoản ${transfer.bankRef}`}>
      <Heading transfer={transfer} />
      <p>Đã ghi {vnd(transfer.posted!)} cho {transfer.name} ({transfer.code}), thừa <strong>{vnd(transfer.amount - transfer.posted!)}</strong>.</p>
      <form className={styles.act} onSubmit={(e) => { e.preventDefault(); void act('excess', { note }); }}>
        <label>Đã xử lý thế nào <input value={note} required maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
        <button type="submit" disabled={busy}>Ghi nhận</button>
      </form>
      {problem && <p className="bad" role="alert">{problem}</p>}
    </li>
  );
}
