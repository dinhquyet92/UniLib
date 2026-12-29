'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { AWAY, CONDITIONS, type Item, type Library, LOAN_TYPES } from '../lib/cataloging';
import { explain, type Problem, send } from '../lib/send';
import { Field, Options } from './field';

type Values = { libraryId: string; shelf: string; callNumber: string; loanType: string; condition: string };
const nameOf = (name: Record<string, string>) => name.vi ?? Object.values(name)[0] ?? '';

export function ItemList({ recordId, items: initial, libraries }: { recordId: string; items: Item[]; libraries: Library[] }) {
  const router = useRouter();
  const [items, setItems] = useState(initial);
  const [editing, setEditing] = useState<Item | null>(null);
  const [message, setMessage] = useState('');
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  useEffect(() => setItems(initial), [initial]);
  // In nhãn: mặc định chọn hết, bỏ tích những bản không cần.
  const chosen = items.filter(({ id }) => !unticked.has(id));
  const tick = (id: string) => setUnticked((prev) => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; });
  const mine = libraries.filter(({ editable }) => editable);
  const done = (next: Item[], text: string) => {
    setItems(next);
    setMessage(text);
    setEditing(null);
    router.refresh();
  };
  return (
    <section className="panel" aria-labelledby="ban-in">
      <h2 id="ban-in">Bản in{items.length > 0 && ` (${items.length})`}</h2>
      {items.length === 0 ? <p className="muted">Chưa có bản in nào.</p> : (
        <div className="scroll copies" tabIndex={0} role="region" aria-label="Danh sách bản in">
          <table>
            <thead>
              <tr><td />{['Mã vạch', 'Cơ sở', 'Kệ', 'Ký hiệu xếp giá', 'Cách mượn', 'Tình trạng'].map((label) => <th key={label} scope="col">{label}</th>)}<td /></tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td><input type="checkbox" checked={!unticked.has(item.id)} aria-label={`In nhãn bản ${item.barcode}`} onChange={() => tick(item.id)} /></td>
                  <th scope="row">{item.barcode}</th>
                  <td data-label="Cơ sở">{nameOf(item.library)}</td>
                  <td data-label="Kệ">{item.shelf}</td>
                  <td data-label="Ký hiệu xếp giá">{item.callNumber}</td>
                  <td data-label="Cách mượn">{LOAN_TYPES[item.loanType] ?? item.loanType}</td>
                  <td data-label="Tình trạng">{CONDITIONS[item.condition]}{item.away && <small>{AWAY[item.away]}</small>}</td>
                  <td>{item.editable && <button type="button" aria-label={`Sửa bản ${item.barcode}`} onClick={() => setEditing(item)}>Sửa</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {items.length > 0 && (
        <p>
          {chosen.length > 0
            ? <a className="button" href={`/in-nhan?ids=${chosen.slice(0, 500).map(({ id }) => id).join(',')}`}>In nhãn ({chosen.length})</a>
            : <span className="muted">Tích chọn bản in để in nhãn.</span>}
        </p>
      )}
      <p role="status" className="good">{message}</p>
      {mine.length === 0 ? <p className="muted">Bạn chưa phụ trách cơ sở nào nên không thêm được bản in.</p> : (
        <AddItems recordId={recordId} libraries={mine} last={items.findLast(({ editable }) => editable)} onDone={done} open={items.length === 0} />
      )}
      {editing && (
        <EditItem key={editing.id} item={editing} libraries={mine} onDone={done}
          onClose={() => setEditing(null)} onStale={() => { setEditing(null); setMessage(''); router.refresh(); }} />
      )}
    </section>
  );
}

function ItemFields({ prefix, values, libraries, errors, onChange }: {
  prefix: string; values: Values; libraries: Library[]; errors: Record<string, string>; onChange: (change: Partial<Values>) => void;
}) {
  return (
    <>
      <Field id={`${prefix}-co-so`} label="Cơ sở" error={errors.libraryId}>
        {(aria) => (
          <select {...aria} value={values.libraryId} onChange={(e) => onChange({ libraryId: e.target.value })}>
            {libraries.map(({ id, name }) => <option key={id} value={id}>{nameOf(name)}</option>)}
          </select>
        )}
      </Field>
      <Field id={`${prefix}-ke`} label="Kệ" error={errors.shelf}>
        {(aria) => <input {...aria} value={values.shelf} maxLength={100} autoComplete="off" onChange={(e) => onChange({ shelf: e.target.value })} />}
      </Field>
      <Field id={`${prefix}-ky-hieu`} label="Ký hiệu xếp giá" error={errors.callNumber}>
        {(aria) => <input {...aria} value={values.callNumber} maxLength={100} autoComplete="off" onChange={(e) => onChange({ callNumber: e.target.value })} />}
      </Field>
      <Field id={`${prefix}-cach-muon`} label="Cách mượn" error={errors.loanType}>
        {(aria) => <select {...aria} value={values.loanType} onChange={(e) => onChange({ loanType: e.target.value })}><Options from={LOAN_TYPES} current={values.loanType} /></select>}
      </Field>
      <Field id={`${prefix}-tinh-trang`} label="Tình trạng" error={errors.condition}>
        {(aria) => <select {...aria} value={values.condition} onChange={(e) => onChange({ condition: e.target.value })}><Options from={CONDITIONS} /></select>}
      </Field>
    </>
  );
}

function AddItems({ recordId, libraries, last, open, onDone }: {
  recordId: string; libraries: Library[]; last?: Item; open: boolean; onDone: (items: Item[], text: string) => void;
}) {
  // Thêm tiếp vào chỗ vừa thêm: nhiều bản của một cuốn thường nằm cùng một kệ.
  const [values, setValues] = useState<Values>({
    libraryId: last?.libraryId ?? libraries[0]?.id ?? '', shelf: last?.shelf ?? '', callNumber: last?.callNumber ?? '',
    loanType: last?.loanType ?? 'standard', condition: 'normal',
  });
  const [barcodes, setBarcodes] = useState('');
  const [series, setSeries] = useState({ first: '', count: '' });
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [startOpen] = useState(open); // không tự gập lại khi vừa thêm xong lượt đầu
  const codes = barcodes.split('\n').map((code) => code.trim()).filter(Boolean);
  const run = makeSeries(series.first.trim(), Number(series.count));

  async function add(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const sent = await send<Item[]>('POST', `records/${recordId}/items`, { ...values, barcodes: codes });
    setBusy(false);
    if (!sent.ok) {
      setProblem(sent.problem);
      document.getElementById('ma-vach')?.focus();
      return;
    }
    setBarcodes('');
    onDone(sent.data, `Đã thêm ${codes.length} bản in.`);
  }
  const errors = problem?.fields ?? {};
  return (
    <details open={startOpen}>
      <summary>Thêm bản in</summary>
      <form onSubmit={add}>
        <div className="grid">
          <div className="full">
            <Field id="ma-vach" label="Mã vạch, mỗi dòng một bản" error={errors.barcodes} hint="Quét liên tục từng cuốn, mỗi lần quét tự xuống dòng.">
              {(aria) => <textarea {...aria} rows={4} value={barcodes} spellCheck={false} onChange={(e) => setBarcodes(e.target.value)} />}
            </Field>
          </div>
          <fieldset className="full series">
            <legend>Hoặc tạo dãy mã liên tiếp</legend>
            <label>Mã đầu<input value={series.first} placeholder="TV-000101" autoComplete="off" onChange={(e) => setSeries({ ...series, first: e.target.value })} /></label>
            <label>Số bản<input value={series.count} inputMode="numeric" maxLength={3} autoComplete="off" onChange={(e) => setSeries({ ...series, count: e.target.value })} /></label>
            <button type="button" disabled={!run.length} onClick={() => { setBarcodes([...codes, ...run].join('\n')); setSeries({ first: '', count: '' }); }}>
              {run.length ? `Điền ${run[0]} tới ${run.at(-1)}` : 'Điền vào danh sách'}
            </button>
          </fieldset>
          <ItemFields prefix="them" values={values} libraries={libraries} errors={errors} onChange={(change) => setValues({ ...values, ...change })} />
        </div>
        {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
        <button className="main" type="submit" disabled={busy}>{codes.length > 1 ? `Thêm ${codes.length} bản` : 'Thêm bản in'}</button>
      </form>
    </details>
  );
}

/** "TV-0099" và 3 bản: TV-0099, TV-0100, TV-0101. Giữ đủ số chữ số. */
function makeSeries(first: string, count: number): string[] {
  const [, head = '', digits = ''] = /^(.*?)(\d{1,15})$/.exec(first) ?? [];
  if (!digits || !Number.isInteger(count) || count < 1 || count > 200) return [];
  return Array.from({ length: count }, (_, i) => head + String(Number(digits) + i).padStart(digits.length, '0'));
}

function EditItem({ item, libraries, onDone, onClose, onStale }: {
  item: Item; libraries: Library[]; onDone: (items: Item[], text: string) => void; onClose: () => void; onStale: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [values, setValues] = useState<Values & { barcode: string }>({
    barcode: item.barcode, libraryId: item.libraryId, shelf: item.shelf ?? '', callNumber: item.callNumber ?? '',
    loanType: item.loanType, condition: item.condition,
  });
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const sent = await send<Item[]>('PUT', `items/${item.id}`, { ...values, version: item.version });
    setBusy(false);
    if (sent.ok) onDone(sent.data, `Đã sửa bản ${values.barcode.trim()}.`);
    else setProblem(sent.problem);
  }
  const errors = problem?.fields ?? {};
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="sua-ban">
      <form onSubmit={save}>
        <h2 id="sua-ban">Sửa bản {item.barcode}</h2>
        {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
        <Field id="sua-ma-vach" label="Mã vạch" error={errors.barcode}>
          {(aria) => <input {...aria} value={values.barcode} autoComplete="off" onChange={(e) => setValues({ ...values, barcode: e.target.value })} />}
        </Field>
        <ItemFields prefix="sua" values={values} libraries={libraries} errors={errors} onChange={(change) => setValues({ ...values, ...change })} />
        <div className="row-buttons">
          {problem?.code === 'conflict'
            ? <button type="button" className="main" onClick={onStale}>Tải lại bản mới nhất</button>
            : <button type="submit" className="main" disabled={busy}>Lưu bản in</button>}
          <button type="button" onClick={() => dialog.current?.close()}>Thôi</button>
        </div>
      </form>
    </dialog>
  );
}
