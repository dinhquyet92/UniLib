'use client';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { AFFILIATIONS, date, deskSend, LEDGER, money, nameOf, STATUS, when } from '../../lib/desk-client';
import { explain, type Problem } from '../../lib/send';
import { LendByCard, WAITING } from '../../lib/offline/lend-by-card';
import { QueuePanel } from '../../lib/offline/queue-panel';
import { PATIENCE_MS, unreachable } from '../../lib/offline/sync';
import { type DeskMode, recorder, useDeskMode, useQueue } from '../../lib/offline/use-offline';
import { Field } from '../field';
import { ScanBox } from './scan-box';

export { ScanBox };

export interface Library { id: string; code: string; name: Record<string, string>; desk: boolean }
interface Found { id: string; fullName: string; code: string | null; email: string | null; status: string }
interface Loan {
  id: string; barcode: string; title: string; dueAt: string; overdue: boolean; renewals: number; maxRenewals: number; lostFee: number; library: Record<string, string>;
}
interface Patron {
  person: { id: string; fullName: string; code: string | null; email: string | null; status: string };
  affiliations: string[];
  balance: number;
  blocks: { code: string; message: string }[];
  /** Thẻ đang bị chặn (trạm tự mượn báo giữ thẻ hoặc thủ thư chặn); chỉ thủ thư gỡ được. */
  cardBlock: { id: string; reason: string; retained: boolean; at: string; library: string | null; byMachine: boolean } | null;
  loans: Loan[];
  holds: { id: string; title: string; state: string; pickupUntil: string | null; library: Record<string, string>; position: number | null; inTransit: boolean }[];
  ledger: { id: string; kind: string; amount: number; note: string | null; receipt: string | null; createdAt: string; title: string | null }[];
  clearance: { clear: boolean; openLoans: number; balance: number };
}
/** `override`: mã bạn đọc lúc quét, khi bị chặn vì tình trạng của người đó nên xin duyệt ghi đè được. */
interface Scan { key: number; barcode: string; ok: boolean; waiting?: boolean; text: string; override?: string }
const OVERRIDABLE = ['has_debt', 'has_overdue', 'limit_reached'];

const STORE = 'unilib.quay.co-so';

export function Checkout({ libraries, manager, mode }: { libraries: Library[]; manager: boolean; mode: DeskMode }) {
  const mine = libraries.filter(({ desk }) => desk);
  const [libraryId, setLibraryId] = useState(mine[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found[] | null>(null);
  const [patron, setPatron] = useState<Patron | null>(null);
  const [problem, setProblem] = useState('');
  const [scans, setScans] = useState<Scan[]>([]);
  /** Mã vạch chưa có trong hệ thống, chờ tạo nhanh lần lượt; nhớ người mượn lúc quét. */
  const [quick, setQuick] = useState<{ barcode: string; personId: string; borrower: string }[]>([]);
  /** Bạn đọc đang mở. Hồ sơ tải về muộn của người trước thì bỏ. */
  const viewing = useRef<string | null>(null);
  const [asking, setAsking] = useState<{ barcode: string; personId: string } | null>(null);
  const { active, unsupported } = useDeskMode(mode);
  const queue = useQueue(mode.staff);
  /** Mất mạng lúc tìm bạn đọc: ghi theo đúng mã vừa quét. */
  const [offlineCard, setOfflineCard] = useState<string | null>(null);
  const card = useRef<HTMLInputElement>(null);
  const scan = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const saved = localStorage.getItem(STORE);
    if (saved && mine.some(({ id }) => id === saved)) setLibraryId(saved);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (id: string) => {
    viewing.current = id;
    return load(id);
  };
  const load = async (id: string) => {
    if (viewing.current !== id) return;
    const reply = await deskSend<Patron>('GET', `patrons/${id}`);
    if (viewing.current !== id) return;
    if (!reply.ok) return setProblem(explain(reply.problem));
    setPatron(reply.data);
    setFound(null);
    setProblem('');
    requestAnimationFrame(() => scan.current?.focus());
  };
  const reload = () => patron && load(patron.person.id);

  // Gửi xong hàng đợi thì hồ sơ đang mở đã cũ.
  useEffect(() => { if (queue.waiting === 0) void reload(); }, [queue.waiting === 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const search = async (event: FormEvent) => {
    event.preventDefault();
    const q = query.trim();
    if (q.length < 2) return setProblem('Hãy quét thẻ hoặc gõ ít nhất 2 ký tự');
    const reply = await deskSend<Found[]>('GET', `patrons?q=${encodeURIComponent(q)}`, undefined, active ? AbortSignal.timeout(PATIENCE_MS) : undefined);
    if (!reply.ok) {
      if (!active || !unreachable(reply.problem)) return setProblem(explain(reply.problem));
      if (/[\s@]/.test(q)) return setProblem('Chưa nối được máy chủ. Lúc này chỉ ghi được theo mã thẻ, hãy quét thẻ bạn đọc.');
      viewing.current = null;
      setPatron(null);
      setFound(null);
      setScans([]);
      setProblem('');
      return setOfflineCard(q);
    }
    setOfflineCard(null);
    const exact = reply.data.filter(({ code }) => code === q);
    if (exact.length === 1) return open(exact[0]!.id);
    setFound(reply.data);
    setProblem(reply.data.length ? '' : 'Không tìm thấy bạn đọc nào. Kiểm tra lại mã thẻ hoặc tên.');
  };

  const lend = async (barcode: string) => {
    if (!patron) return;
    const { id: personId, code, fullName } = patron.person;
    const reply = active
      ? await recorder(mode.staff)<{ already: boolean; loan: Loan }>({ kind: 'checkout', barcode, personId, card: code, ...(!code && { name: fullName }) })
      : await deskSend<{ already: boolean; loan: Loan }>('POST', 'checkouts', { personId, barcode });
    const key = Date.now();
    if (!reply) {
      setScans((list) => [{ key, barcode, ok: true, waiting: true, text: WAITING }, ...list]);
    } else if (reply.ok) {
      const { loan, already } = reply.data;
      setScans((list) => [{ key, barcode, ok: true, text: `${already ? 'Đã mượn từ trước' : 'Đã cho mượn'}: ${loan.title}, hạn trả ${date(loan.dueAt)}` }, ...list]);
      await reload();
    } else if (reply.problem.code === 'unknown_barcode') {
      setQuick((list) => (list.some((one) => one.barcode === barcode) ? list : [...list, { barcode, personId: patron.person.id, borrower: patron.person.fullName }]));
    } else {
      setScans((list) => [{ key, barcode, ok: false, text: explain(reply.problem), override: OVERRIDABLE.includes(reply.problem.code ?? '') ? patron.person.id : undefined }, ...list]);
    }
  };

  const clear = () => {
    viewing.current = null;
    setPatron(null);
    setFound(null);
    setOfflineCard(null);
    setScans([]);
    setQuery('');
    requestAnimationFrame(() => card.current?.focus());
  };

  if (!mine.length) return <p className="alert" role="alert">Bạn chưa được giao quầy ở cơ sở nào.</p>;
  return (
    <>
      {unsupported && <p className="muted">Trình duyệt này chưa ghi được khi mất mạng. Hãy dùng bản mới của Chrome, Edge hoặc Firefox, qua HTTPS.</p>}
      <QueuePanel queue={queue} staff={mode.staff} />
      <div className="desk-bar">
        <Field id="co-so" label="Quầy tại">
          {(aria) => (
            <select {...aria} value={libraryId} onChange={(e) => { setLibraryId(e.target.value); localStorage.setItem(STORE, e.target.value); }}>
              {mine.map(({ id, name }) => <option key={id} value={id}>{nameOf(name)}</option>)}
            </select>
          )}
        </Field>
        <form role="search" className="search desk-card" onSubmit={search}>
          <label htmlFor="the" className="visually-hidden">Quét thẻ bạn đọc</label>
          <input id="the" ref={card} autoFocus autoComplete="off" maxLength={200} value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Quét thẻ, hoặc gõ mã, email, họ tên bạn đọc" />
          <button type="submit">Tìm</button>
        </form>
      </div>
      {problem && <p className="alert" role="alert">{problem}</p>}
      {found && found.length > 0 && (
        <ul className="records" aria-label="Bạn đọc tìm thấy">
          {found.map((row) => (
            <li key={row.id}>
              <div><strong>{row.fullName}</strong><p>{[row.code, row.email, STATUS[row.status]].filter(Boolean).join(' · ')}</p></div>
              <button type="button" onClick={() => open(row.id)}>Chọn</button>
            </li>
          ))}
        </ul>
      )}
      {offlineCard && <LendByCard key={offlineCard} card={offlineCard} record={recorder(mode.staff)} onDone={clear} />}
      {patron && (
        <>
          <section className="patron" aria-labelledby="ban-doc">
            <div>
              <h2 id="ban-doc">{patron.person.fullName}</h2>
              <p className="muted">
                {[patron.person.code, patron.affiliations.map((kind) => AFFILIATIONS[kind] ?? kind).join(', ') || 'Không thuộc nhóm nào', STATUS[patron.person.status]].filter(Boolean).join(' · ')}
              </p>
            </div>
            <dl className="patron-facts">
              <div><dt>Đang mượn</dt><dd>{patron.loans.length}</dd></div>
              <div><dt>Nợ</dt><dd className={patron.balance > 0 ? 'bad' : undefined}>{money(patron.balance)}</dd></div>
            </dl>
            <button type="button" onClick={clear}>Bạn đọc khác</button>
          </section>
          {patron.blocks.length > 0 && (
            <div className="alert" role="alert">
              <h2>Chưa cho mượn được</h2>
              <ul>{patron.blocks.map(({ code, message }) => <li key={code}>{message}</li>)}</ul>
            </div>
          )}
          {patron.cardBlock && <CardBlock patron={patron} onChange={reload} />}
          <ScanBox id="quet-sach" label="Quét sách để cho mượn" inputRef={scan} onScan={lend} />
          <ul className="scans" aria-live="polite" aria-label="Kết quả quét">
            {scans.map(({ key, barcode, ok, waiting, text, override }) => (
              <li key={key} className={waiting ? 'late' : ok ? 'ok' : 'no'}>
                <strong>{barcode}</strong> {text}
                {override && <button type="button" onClick={() => setAsking({ barcode, personId: override })} aria-label={`Xin duyệt cho mượn ${barcode}`}>Xin duyệt</button>}
              </li>
            ))}
          </ul>
          <Loans patron={patron} onChange={reload} />
          <Holds patron={patron} onChange={reload} />
          <PlaceHold key={patron.person.id} personId={patron.person.id} libraries={mine} onChange={reload} />
          <Fees patron={patron} manager={manager} onChange={reload} />
          <Clearance patron={patron} />
        </>
      )}
      {asking && (
        <OverrideDialog {...asking}
          onClose={() => { setAsking(null); scan.current?.focus(); }}
          onDone={(text) => { const { barcode } = asking; setAsking(null); setScans((list) => [{ key: Date.now(), barcode, ok: true, text }, ...list]); }} />
      )}
      {quick[0] && (
        <QuickRecord key={quick[0].barcode} {...quick[0]} libraryId={libraryId}
          onClose={() => { setQuick((list) => list.slice(1)); scan.current?.focus(); }}
          onDone={async (text) => { setQuick((list) => list.slice(1)); setScans((list) => [{ key: Date.now(), barcode: quick[0]!.barcode, ok: true, text }, ...list]); await reload(); }} />
      )}
    </>
  );
}

function Loans({ patron, onChange }: { patron: Patron; onChange: () => void }) {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [lost, setLost] = useState<Loan | null>(null);
  const renew = async (loan: Loan) => {
    const reply = await deskSend<Loan>('POST', `loans/${loan.id}/renew`);
    setMessage(reply.ok ? { ok: true, text: `Đã gia hạn “${loan.title}” tới ${date(reply.data.dueAt)}` } : { ok: false, text: explain(reply.problem) });
    if (reply.ok) onChange();
  };
  return (
    <section className="panel" aria-labelledby="dang-muon">
      <h2 id="dang-muon">Đang mượn ({patron.loans.length})</h2>
      {message && <p role="status" className={message.ok ? 'good' : 'bad'}>{message.text}</p>}
      {patron.loans.length === 0 ? <p className="muted">Không có sách nào đang mượn.</p> : (
        <div className="scroll" tabIndex={0} role="region" aria-label="Sách đang mượn">
          <table>
            <thead><tr><th scope="col">Mã vạch</th><th scope="col">Nhan đề</th><th scope="col">Hạn trả</th><th scope="col">Gia hạn</th><td /></tr></thead>
            <tbody>
              {patron.loans.map((loan) => (
                <tr key={loan.id} className={loan.overdue ? 'late' : undefined}>
                  <th scope="row">{loan.barcode}</th>
                  <td>{loan.title}</td>
                  <td>{date(loan.dueAt)}{loan.overdue && <small>Quá hạn</small>}</td>
                  <td>{loan.renewals}/{loan.maxRenewals}</td>
                  <td>
                    <div className="row-buttons">
                      <button type="button" onClick={() => renew(loan)} aria-label={`Gia hạn ${loan.title}`}>Gia hạn</button>
                      <button type="button" onClick={() => setLost(loan)} aria-label={`Báo mất ${loan.title}`}>Báo mất</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {lost && <LostDialog loan={lost} onClose={() => setLost(null)} onDone={(text) => { setLost(null); setMessage({ ok: true, text }); onChange(); }} />}
    </section>
  );
}

function LostDialog({ loan, onClose, onDone }: { loan: Loan; onClose: () => void; onDone: (text: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [amount, setAmount] = useState(String(loan.lostFee || ''));
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => ref.current?.showModal(), []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const reply = await deskSend<{ fine: number; lostFee: number }>('POST', `loans/${loan.id}/lost`, { amount: Number(amount || 0) });
    if (!reply.ok) return setProblem(reply.problem);
    onDone(`Đã ghi mất “${loan.title}”: phí mất ${money(reply.data.lostFee)}${reply.data.fine ? `, phạt quá hạn ${money(reply.data.fine)}` : ''}`);
  };
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="bao-mat">
      <h2 id="bao-mat">Báo mất sách</h2>
      <p>{loan.title} ({loan.barcode}). Lượt mượn sẽ đóng, bản in chuyển sang “Mất”. Tìm lại được thì biên mục viên sửa tình trạng.</p>
      <form onSubmit={submit}>
        <Field id="phi-mat" label="Phí mất sách (đồng)" hint="Thường theo giá bìa hoặc giá mua lại." error={problem?.fields?.amount}>
          {(aria) => <input {...aria} inputMode="numeric" pattern="[0-9]*" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />}
        </Field>
        {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
        <div className="row-buttons"><button type="submit" className="main">Ghi mất</button><button type="button" onClick={() => ref.current?.close()}>Thôi</button></div>
      </form>
    </dialog>
  );
}

function Holds({ patron, onChange }: { patron: Patron; onChange: () => void }) {
  const [message, setMessage] = useState('');
  if (patron.holds.length === 0) return null;
  const cancel = async (id: string) => {
    const reply = await deskSend('POST', `holds/${id}/cancel`);
    setMessage(reply.ok ? 'Đã huỷ đặt trước' : explain(reply.problem));
    if (reply.ok) onChange();
  };
  return (
    <section className="panel" aria-labelledby="dat-truoc">
      <h2 id="dat-truoc">Đặt trước ({patron.holds.length})</h2>
      <p role="status" className="good">{message}</p>
      <ul className="records">
        {patron.holds.map((hold) => (
          <li key={hold.id}>
            <div>
              <strong>{hold.title}</strong>
              <p>{hold.state === 'ready' ? `Sách đã về, giữ tại ${nameOf(hold.library)} đến hết ${date(hold.pickupUntil)}` : hold.inTransit ? `Đang chuyển từ cơ sở khác tới ${nameOf(hold.library)}` : `Đang chờ, thứ ${hold.position} trong hàng, nhận tại ${nameOf(hold.library)}`}</p>
            </div>
            <button type="button" onClick={() => cancel(hold.id)} aria-label={`Huỷ đặt trước ${hold.title}`}>Huỷ</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function CardBlock({ patron, onChange }: { patron: Patron; onChange: () => void }) {
  const block = patron.cardBlock!;
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => { if (open) ref.current?.showModal(); }, [open]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const reply = await deskSend('POST', `patrons/${patron.person.id}/card-block/release`, { reason });
    if (!reply.ok) return setProblem(reply.problem);
    setOpen(false);
    onChange();
  };
  return (
    <section className="alert" role="alert" aria-labelledby="chan-the">
      <h2 id="chan-the">Thẻ đang bị chặn</h2>
      <p>
        {block.byMachine ? `Trạm tự mượn${block.library ? ` ${block.library}` : ''} báo chặn lúc ${when(block.at)}` : `Chặn lúc ${when(block.at)}`}
        {block.retained ? ', thẻ đã bị giữ lại' : ''}. Lý do: {block.reason}
      </p>
      <button type="button" onClick={() => { setProblem(null); setOpen(true); }}>Gỡ chặn thẻ</button>
      {open && (
        <dialog ref={ref} onClose={() => setOpen(false)} aria-labelledby="go-chan">
          <h2 id="go-chan">Gỡ chặn thẻ của {patron.person.fullName}</h2>
          <form onSubmit={submit}>
            <Field id="ly-do-go-chan" label="Lý do gỡ chặn" hint="Ví dụ: bạn đọc đã xuất trình thẻ. Lý do được ghi vào nhật ký." error={problem?.fields?.reason}>
              {(aria) => <textarea {...aria} required maxLength={255} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}
            </Field>
            {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
            <div className="row-buttons"><button type="submit" className="main">Gỡ chặn</button><button type="button" onClick={() => ref.current?.close()}>Thôi</button></div>
          </form>
        </dialog>
      )}
    </section>
  );
}

function Fees({ patron, manager, onChange }: { patron: Patron; manager: boolean; onChange: () => void }) {
  const [form, setForm] = useState<'pay' | 'waive' | null>(null);
  const [message, setMessage] = useState('');
  if (patron.ledger.length === 0) return null;
  return (
    <section className="panel" aria-labelledby="phi">
      <div className="head">
        <h2 id="phi">Phí: còn nợ {money(patron.balance)}</h2>
        {patron.balance > 0 && (
          <div className="row-buttons">
            <button type="button" className="main" onClick={() => setForm('pay')}>Thu tiền</button>
            {manager && <button type="button" onClick={() => setForm('waive')}>Miễn giảm</button>}
          </div>
        )}
      </div>
      <p role="status" className="good">{message}</p>
      <div className="scroll" tabIndex={0} role="region" aria-label="Sổ phí">
        <table>
          <thead><tr><th scope="col">Ngày</th><th scope="col">Khoản</th><th scope="col">Số tiền</th><th scope="col">Ghi chú</th></tr></thead>
          <tbody>
            {patron.ledger.map((row) => (
              <tr key={row.id}>
                <td>{when(row.createdAt)}</td>
                <td>{LEDGER[row.kind] ?? row.kind}</td>
                <td className={row.amount > 0 ? 'bad' : 'good'}>{money(row.amount)}</td>
                <td>{[row.title, row.receipt && `Biên lai ${row.receipt}`, row.note].filter(Boolean).join(' · ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {form && (
        <FeeDialog kind={form} patron={patron} onClose={() => setForm(null)}
          onDone={(text) => { setForm(null); setMessage(text); onChange(); }} />
      )}
    </section>
  );
}

function FeeDialog({ kind, patron, onClose, onDone }: { kind: 'pay' | 'waive'; patron: Patron; onClose: () => void; onDone: (text: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [amount, setAmount] = useState(String(patron.balance));
  const [extra, setExtra] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => ref.current?.showModal(), []);
  const pay = kind === 'pay';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = pay ? { amount: Number(amount), receipt: extra } : { amount: Number(amount), note: extra };
    const reply = await deskSend<{ balance: number; already?: boolean }>('POST', `patrons/${patron.person.id}/${pay ? 'payments' : 'waivers'}`, body);
    if (!reply.ok) return setProblem(reply.problem);
    onDone(`${reply.data.already ? 'Biên lai này đã ghi từ trước' : pay ? `Đã thu ${money(Number(amount))}` : `Đã miễn giảm ${money(Number(amount))}`}. Còn nợ ${money(reply.data.balance)}.`);
  };
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="khoan-phi">
      <h2 id="khoan-phi">{pay ? 'Thu tiền tại quầy' : 'Miễn giảm phí'}</h2>
      <p>{patron.person.fullName} đang nợ {money(patron.balance)}.</p>
      <form onSubmit={submit}>
        <Field id="so-tien" label="Số tiền (đồng)" error={problem?.fields?.amount}>
          {(aria) => <input {...aria} inputMode="numeric" pattern="[0-9]*" required value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />}
        </Field>
        {pay ? (
          <Field id="bien-lai" label="Số biên lai" hint="Ghi đúng số trên biên lai thu tiền để phòng tài chính đối soát." error={problem?.fields?.receipt}>
            {(aria) => <input {...aria} required maxLength={64} autoComplete="off" value={extra} onChange={(e) => setExtra(e.target.value)} />}
          </Field>
        ) : (
          <Field id="ly-do" label="Lý do miễn giảm" error={problem?.fields?.note}>
            {(aria) => <textarea {...aria} required maxLength={500} rows={3} value={extra} onChange={(e) => setExtra(e.target.value)} />}
          </Field>
        )}
        {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
        <div className="row-buttons"><button type="submit" className="main">{pay ? 'Ghi khoản thu' : 'Miễn giảm'}</button><button type="button" onClick={() => ref.current?.close()}>Thôi</button></div>
      </form>
    </dialog>
  );
}

function Clearance({ patron }: { patron: Patron }) {
  const [result, setResult] = useState<{ clear: boolean; openLoans: number; balance: number; checkedAt: string } | null>(null);
  const [problem, setProblem] = useState('');
  const check = async () => {
    const reply = await deskSend<typeof result & object>('GET', `patrons/${patron.person.id}/clearance`);
    if (!reply.ok) return setProblem(explain(reply.problem));
    setResult(reply.data);
  };
  return (
    <section className="panel" aria-labelledby="khong-no">
      <div className="head"><h2 id="khong-no">Xác nhận không nợ</h2><button type="button" onClick={check}>Kiểm tra</button></div>
      {problem && <p className="bad" role="alert">{problem}</p>}
      {result && (
        <div className={`verdict${result.clear ? ' open' : ''} clearance`} role="status">
          <p><strong>{result.clear ? 'Không nợ thư viện' : 'Chưa hoàn tất với thư viện'}</strong></p>
          <p>{patron.person.fullName}{patron.person.code && `, mã ${patron.person.code}`}. Kiểm tra lúc {when(result.checkedAt)}.</p>
          {!result.clear && <p>Còn {result.openLoans} cuốn chưa trả, nợ {money(result.balance)}.</p>}
          {result.clear && <button type="button" onClick={() => window.print()}>In giấy xác nhận</button>}
        </div>
      )}
    </section>
  );
}

function QuickRecord({ barcode, personId, borrower, libraryId, onClose, onDone }: {
  barcode: string; personId: string; borrower: string; libraryId: string; onClose: () => void; onDone: (text: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [values, setValues] = useState({ title: '', author: '', year: '' });
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => ref.current?.showModal(), []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const reply = await deskSend<{ loan: Loan }>('POST', 'checkouts/quick', { personId, libraryId, barcode, ...values, year: values.year || null });
    if (!reply.ok) return setProblem(reply.problem);
    onDone(`Đã tạo nhanh và cho mượn: ${reply.data.loan.title}, hạn trả ${date(reply.data.loan.dueAt)}`);
  };
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="bien-muc-nhanh">
      <h2 id="bien-muc-nhanh">Mã vạch {barcode} chưa có</h2>
      <p>Nhập vài thông tin để tạo nhanh rồi cho {borrower} mượn ngay. Biểu ghi ở trạng thái chưa công bố để biên mục viên bổ sung sau.</p>
      <form onSubmit={submit}>
        <Field id="nhanh-nhan-de" label="Nhan đề" error={problem?.fields?.title}>
          {(aria) => <input {...aria} required maxLength={1000} value={values.title} onChange={(e) => setValues({ ...values, title: e.target.value })} />}
        </Field>
        <Field id="nhanh-tac-gia" label="Tác giả">
          {(aria) => <input {...aria} maxLength={300} value={values.author} onChange={(e) => setValues({ ...values, author: e.target.value })} />}
        </Field>
        <Field id="nhanh-nam" label="Năm xuất bản" error={problem?.fields?.year}>
          {(aria) => <input {...aria} inputMode="numeric" maxLength={4} value={values.year} onChange={(e) => setValues({ ...values, year: e.target.value.replace(/\D/g, '') })} />}
        </Field>
        {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
        <div className="row-buttons"><button type="submit" className="main">Tạo và cho mượn</button><button type="button" onClick={() => ref.current?.close()}>Thôi</button></div>
      </form>
    </dialog>
  );
}

function OverrideDialog({ barcode, personId, onClose, onDone }: { barcode: string; personId: string; onClose: () => void; onDone: (text: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => ref.current?.showModal(), []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const reply = await deskSend('POST', 'overrides', { personId, barcode, reason });
    if (!reply.ok) return setProblem(reply.problem);
    onDone('Đã gửi yêu cầu. Khi quản lý duyệt xong, hãy quét lại cuốn này.');
  };
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="xin-duyet">
      <h2 id="xin-duyet">Xin duyệt cho mượn {barcode}</h2>
      <p>Một quản lý mượn trả khác sẽ duyệt ở mục “Duyệt ghi đè”.</p>
      <form onSubmit={submit}>
        <Field id="ly-do-ghi-de" label="Lý do" error={problem?.fields?.reason}>
          {(aria) => <textarea {...aria} required maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
        <div className="row-buttons"><button type="submit" className="main">Gửi yêu cầu</button><button type="button" onClick={() => ref.current?.close()}>Thôi</button></div>
      </form>
    </dialog>
  );
}

interface Holdable { id: string; title: string; year: number | null; libraries: { id: string; name: Record<string, string>; copies: number; available: number }[] }

/** Đặt trước hộ: tìm tài liệu rồi chọn nơi nhận. Còn bản trên kệ thì không đặt, lấy sách cho bạn đọc luôn. */
function PlaceHold({ personId, libraries, onChange }: { personId: string; libraries: Library[]; onChange: () => void }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Holdable[] | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const search = async (event: FormEvent) => {
    event.preventDefault();
    const reply = await deskSend<Holdable[]>('GET', `instances?q=${encodeURIComponent(query.trim())}`);
    setFound(reply.ok ? reply.data : null);
    setMessage(reply.ok ? (reply.data.length ? null : { ok: false, text: 'Không thấy tài liệu nào có bản in cho mượn.' }) : { ok: false, text: explain(reply.problem) });
  };
  const place = async (instanceId: string, libraryId: string, title: string) => {
    const reply = await deskSend('POST', 'holds', { personId, instanceId, libraryId });
    setMessage(reply.ok ? { ok: true, text: `Đã đặt trước “${title}”` } : { ok: false, text: explain(reply.problem) });
    if (reply.ok) {
      setFound(null);
      setQuery('');
      onChange();
    }
  };
  return (
    <section className="panel" aria-labelledby="dat-ho">
      <h2 id="dat-ho">Đặt trước hộ</h2>
      <form role="search" className="search" onSubmit={search}>
        <label htmlFor="tim-dat-truoc" className="visually-hidden">Tìm tài liệu để đặt trước</label>
        <input id="tim-dat-truoc" autoComplete="off" required minLength={2} maxLength={200} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Nhan đề hoặc mã vạch" />
        <button type="submit">Tìm tài liệu</button>
      </form>
      {message && <p role="status" className={message.ok ? 'good' : 'bad'}>{message.text}</p>}
      {found && found.length > 0 && (
        <ul className="records" aria-label="Tài liệu tìm thấy">
          {found.map((row) => (
            <li key={row.id}>
              <div>
                <strong>{row.title}</strong>
                <p>{[row.year, ...row.libraries.map((l) => `${nameOf(l.name)}: còn ${l.available}/${l.copies}`)].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="row-buttons">
                {row.libraries.filter((l) => l.available === 0 && libraries.some(({ id }) => id === l.id)).map((l) => (
                  <button key={l.id} type="button" onClick={() => place(row.id, l.id, row.title)} aria-label={`Đặt trước ${row.title}, nhận tại ${nameOf(l.name)}`}>
                    Đặt, nhận tại {nameOf(l.name)}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
