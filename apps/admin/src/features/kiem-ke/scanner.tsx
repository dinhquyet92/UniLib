'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useRef, useState } from 'react';
import { Field } from '../../components/field';
import { explain, sendTo } from '../../lib/send';
import { Camera } from './camera';
import styles from './kiem-ke.module.css';
import { Result } from './result';
import type { Scanned } from './types';

const BATCH = 500;
interface Waiting { readonly code: string; readonly shelf: string }

/**
 * Ô quét. Đầu đọc gõ rất nhanh nên mã vào hàng đợi và ô không bao giờ bị khoá; một vòng gửi lần lượt. Gửi hỏng thì mã vẫn ở
 * hàng đợi để gửi lại.
 */
export function Scanner({ sessionId, recent }: { sessionId: string; recent: readonly Scanned[] }) {
  const router = useRouter();
  const [shelf, setShelf] = useState('');
  const [code, setCode] = useState('');
  const [list, setList] = useState('');
  const [waiting, setWaiting] = useState(0);
  const [problem, setProblem] = useState('');
  const [latest, setLatest] = useState<readonly Scanned[]>([]);
  const [busy, setBusy] = useState(false);
  const queue = useRef<Waiting[]>([]);
  const sending = useRef(false);
  const shelfNow = useRef('');

  async function drain() {
    if (sending.current) return;
    sending.current = true;
    setProblem('');
    let sentAny = false;
    while (queue.current.length) {
      const { shelf: at } = queue.current[0]!;
      let n = 1;
      while (n < BATCH && queue.current[n]?.shelf === at) n++;
      const batch = queue.current.slice(0, n);
      const sent = await sendTo<{ results: Scanned[] }>('kiem-ke', 'POST', `${sessionId}/scans`, { shelf: at, codes: batch.map((one) => one.code) });
      if (!sent.ok) {
        setProblem(explain(sent.problem));
        break;
      }
      sentAny = true;
      queue.current.splice(0, n);
      setWaiting(queue.current.length);
      const results = sent.data.results;
      setLatest((before) => [...results, ...before.filter((old) => !results.some((one) => one.code === old.code))].slice(0, 30));
    }
    sending.current = false;
    if (sentAny) router.refresh(); // cập nhật số đã quét
  }
  function add(codes: readonly string[]) {
    queue.current.push(...codes.map((one) => ({ code: one, shelf: shelfNow.current })));
    setWaiting(queue.current.length);
    void drain();
  }
  function one(event: FormEvent) {
    event.preventDefault();
    const value = code.trim();
    setCode('');
    if (value) add([value.slice(0, 128)]);
  }
  function many(event: FormEvent) {
    event.preventDefault();
    const codes = list.split(/[\s,;]+/).map((value) => value.slice(0, 128)).filter(Boolean);
    setList('');
    if (codes.length) add(codes);
  }
  async function close() {
    if (queue.current.length) return setProblem('Còn mã chưa gửi được. Hãy gửi lại trước khi chốt.');
    if (!window.confirm('Chốt đợt kiểm kê? Sau khi chốt không quét thêm được.')) return;
    setBusy(true);
    const sent = await sendTo('kiem-ke', 'POST', `${sessionId}/close`);
    setBusy(false);
    if (!sent.ok) return setProblem(explain(sent.problem));
    router.refresh();
  }

  async function cancel() {
    if (!window.confirm('Huỷ đợt này? Các mã đã quét bị xoá, không tính chênh lệch.')) return;
    setBusy(true);
    const sent = await sendTo('kiem-ke', 'DELETE', sessionId);
    if (sent.ok) return router.push('/kiem-ke');
    setBusy(false);
    setProblem(explain(sent.problem));
  }

  const shown = latest.length ? latest : recent;
  return (
    <>
      <section className="panel" aria-labelledby="quet">
        <h2 id="quet">Quét sách</h2>
        <Field id="ke" label="Đang đứng ở kệ" hint="Để trống thì không báo sai kệ">
          {(aria) => <input {...aria} value={shelf} maxLength={50} autoComplete="off" spellCheck={false} onChange={(event) => { setShelf(event.target.value); shelfNow.current = event.target.value.trim(); }} />}
        </Field>
        <form onSubmit={one}>
          <Field id="ma" label="Mã vạch hoặc mã thẻ RFID">
            {(aria) => (
              <span className="with-button">
                <input {...aria} value={code} maxLength={128} autoFocus autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="send" onChange={(event) => setCode(event.target.value)} />
                <button type="submit" className="main">Ghi</button>
              </span>
            )}
          </Field>
        </form>
        <Camera onCode={(value) => add([value])} />
        <details>
          <summary>Dán cả danh sách từ đầu đọc cầm tay</summary>
          <form onSubmit={many}>
            <Field id="danh-sach" label="Danh sách mã" hint="Mỗi dòng một mã">
              {(aria) => <textarea {...aria} rows={6} value={list} spellCheck={false} onChange={(event) => setList(event.target.value)} />}
            </Field>
            <button type="submit">Ghi cả danh sách</button>
          </form>
        </details>
        {waiting > 0 && !problem && <p role="status" className="muted">Đang gửi {waiting.toLocaleString('vi')} mã…</p>}
        {problem && (
          <div role="alert">
            <p className="bad">{problem}</p>
            {waiting > 0 && <button type="button" onClick={() => void drain()}>Gửi lại {waiting.toLocaleString('vi')} mã</button>}
          </div>
        )}
      </section>
      <section className="panel" aria-labelledby="vua-quet">
        <h2 id="vua-quet">Vừa quét</h2>
        {shown.length === 0 ? <p className="empty">Chưa quét cuốn nào.</p> : (
          <ul className="records" aria-live="polite">
            {shown.map((row) => <Result key={row.code} {...row} />)}
          </ul>
        )}
      </section>
      <div className={styles.close}>
        <button type="button" disabled={busy} onClick={() => void close()}>Chốt đợt</button>
        <button type="button" disabled={busy} onClick={() => void cancel()}>Huỷ đợt</button>
        <p className="muted">Chốt thì tính sách không thấy và giữ nguyên kết quả.</p>
      </div>
    </>
  );
}
