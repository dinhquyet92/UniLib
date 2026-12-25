'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, type Problem, sendTo } from '../../lib/send';
import { amount, money, type Overview, type Request, STATUS_NAMES } from './types';

type Errors = Record<string, string>;

/** Khoá idempotency. getRandomValues chạy cả khi chạy thử qua http, randomUUID thì không. */
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Gọi API rồi tải lại dữ liệu; lỗi theo ô trả về cho biểu mẫu, lỗi khác hiện một câu. */
function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [done, setDone] = useState('');
  const run = async (method: 'POST' | 'PUT', path: string, body: object, message: string) => {
    setBusy(true);
    setDone('');
    const reply = await sendTo('bo-sung', method, path, body);
    setBusy(false);
    const failed: Problem | null = reply.ok ? null : reply.problem;
    setErrors(failed?.fields ?? {});
    setProblem(failed && !failed.fields ? explain(failed) : '');
    if (failed) return false;
    setDone(message);
    router.refresh();
    return true;
  };
  return { busy, problem, errors, done, run };
}

function Result({ problem, done }: { problem: string; done: string }) {
  return (
    <>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <p role="status" className="good">{done}</p>
    </>
  );
}

export function Acquisitions({ data }: { data: Overview }) {
  const names = new Map(data.units.map(({ code, name }) => [code, name]));
  const approved = data.requests.filter(({ status }) => status === 'approved');
  return (
    <>
      <Budgets data={data} />
      <section className="panel" aria-labelledby="de-nghi">
        <h2 id="de-nghi">Đề nghị mua</h2>
        {data.requests.length === 0 && <p className="empty">Chưa có đề nghị nào.</p>}
        <ul className="records">
          {data.requests.map((request) => <Row key={request.id} request={request} unit={names.get(request.unitCode) ?? request.unitCode} />)}
        </ul>
      </section>
      {approved.length > 0 && <Order requests={approved} />}
      <NewRequest data={data} />
      {data.orders.length > 0 && (
        <section className="panel" aria-labelledby="don">
          <h2 id="don">Đơn đặt</h2>
          <ul>
            {data.orders.map((order) => (
              <li key={order.id}>
                {order.vendor}, {new Date(order.createdAt).toLocaleDateString('vi', { timeZone: 'Asia/Ho_Chi_Minh' })}: {order.lines} đầu sách,
                {' '}{order.waiting ? `còn chờ ${order.waiting}` : 'đã xong'}
              </li>
            ))}
          </ul>
        </section>
      )}
      {data.suggestions.length > 0 && (
        <section className="panel" aria-labelledby="goi-y">
          <h2 id="goi-y">Bạn đọc tìm mà không có</h2>
          <p className="hint">Trong 90 ngày, câu tìm từ 5 lượt trở lên có lần không ra kết quả.</p>
          <ul>{data.suggestions.map((s) => <li key={s.query}>“{s.query}”: {s.misses} trên {s.searches} lượt không có kết quả</li>)}</ul>
        </section>
      )}
    </>
  );
}

function Budgets({ data: { units, spend, year } }: { data: Overview }) {
  const { busy, problem, errors, done, run } = useAction();
  const [unit, setUnit] = useState(units.find(({ active }) => active)?.code ?? '');
  const [value, setValue] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run('PUT', `budgets/${unit}/${year}`, { amount: amount(value) }, 'Đã lưu ngân sách.')) setValue('');
  };
  return (
    <section className="panel" aria-labelledby="ngan-sach">
      <h2 id="ngan-sach">Ngân sách năm {year}</h2>
      {spend.length === 0 ? <p className="empty">Chưa khai ngân sách khoa nào.</p> : (
        <div className="scroll">
          <table>
            <thead><tr><th>Khoa</th><th>Ngân sách</th><th>Đã duyệt, chưa nhận</th><th>Đã chi</th><th>Còn lại</th></tr></thead>
            <tbody>
              {spend.map((line) => (
                <tr key={line.unitCode}>
                  <td>{units.find(({ code }) => code === line.unitCode)?.name ?? line.unitCode}</td>
                  <td>{line.budget === null ? 'Chưa khai' : money(line.budget)}</td>
                  <td>{money(line.committed)}</td>
                  <td>{money(line.spent)}</td>
                  <td className={(line.budget ?? 0) - line.committed - line.spent < 0 ? 'bad' : undefined}>{money((line.budget ?? 0) - line.committed - line.spent)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {units.length === 0 ? <p className="notice">Trường chưa có danh mục khoa. Quản trị trường thêm ở mục Khoa, viện.</p> : (
        <form onSubmit={submit} noValidate>
          <div className="grid">
            <Field id="ns-khoa" label="Khoa được cấp">
              {(aria) => <select {...aria} value={unit} onChange={(e) => setUnit(e.target.value)}>{units.filter((u) => u.active).map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}</select>}
            </Field>
            <Field id="ns-tien" label="Số tiền cả năm (đồng)" error={errors.amount}>
              {(aria) => <input {...aria} inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" />}
            </Field>
          </div>
          <Result problem={problem} done={done} />
          <button type="submit" disabled={busy}>Lưu ngân sách</button>
        </form>
      )}
    </section>
  );
}

function Row({ request, unit }: { request: Request; unit: string }) {
  const { busy, problem, errors, done, run } = useAction();
  const { id, status, title, quantity, received, unitPrice } = request;
  const [count, setCount] = useState(String(quantity - received));
  const [price, setPrice] = useState(String(unitPrice));
  const [key, setKey] = useState(newKey); // gửi lại cùng đợt không nhận hai lần
  const decide = (action: 'approve' | 'reject' | 'cancel', note: string | null, message: string) => run('POST', `requests/${id}/${action}`, { note }, message);
  const receive = async (event: FormEvent) => {
    event.preventDefault();
    if (await run('POST', `requests/${id}/receipts`, { quantity: amount(count), unitPrice: amount(price), requestKey: key }, 'Đã ghi nhận.')) {
      setKey(newKey());
      setCount(String(Math.max(quantity - received - amount(count), 0)));
    }
  };
  return (
    <li>
      <div>
        <h2>{title}</h2>
        <p>
          {[request.authors.join(', '), request.publisher, request.publishedYear, request.isbn && `ISBN ${request.isbn}`].filter(Boolean).join(' · ')}
        </p>
        <p>{unit} · {quantity} bản × {money(unitPrice)}{received > 0 && ` · đã nhận ${received}`}{request.requester && ` · ${request.requester} đề nghị`}</p>
        {request.reason && <p>{request.reason}</p>}
        {request.note && <p>Ghi chú: {request.note}</p>}
        {request.instanceId && <p><a href={`/bien-muc/${request.instanceId}`}>Biểu ghi để biên mục</a></p>}
        {status === 'ordered' && (
          <form onSubmit={receive} noValidate aria-label={`Nhận ${title}`}>
            <div className="grid">
              <Field id={`${id}-so`} label="Số bản về" error={errors.quantity}>
                {(aria) => <input {...aria} inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />}
              </Field>
              <Field id={`${id}-gia`} label="Giá thật một bản (đồng)" error={errors.unitPrice}>
                {(aria) => <input {...aria} inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} />}
              </Field>
            </div>
            <button type="submit" className="main" disabled={busy}>Ghi nhận sách về</button>
          </form>
        )}
        <Result problem={problem} done={done} />
      </div>
      <div className="record-side">
        <span className={status === 'received' ? 'tag public' : status === 'submitted' ? 'tag staff' : 'tag'}>{STATUS_NAMES[status]}</span>
        {status === 'submitted' && (
          <>
            <button type="button" className="main" disabled={busy} onClick={() => decide('approve', null, 'Đã duyệt.')}>Duyệt</button>
            <button type="button" disabled={busy} onClick={() => {
              const note = window.prompt(`Lý do từ chối “${title}”`);
              if (note !== null) void decide('reject', note, 'Đã từ chối.');
            }}>Từ chối</button>
          </>
        )}
        {(status === 'approved' || status === 'ordered') && (
          <button type="button" disabled={busy} onClick={() => {
            if (window.confirm(`Huỷ phần chưa nhận của “${title}”?`)) void decide('cancel', null, 'Đã huỷ.');
          }}>Huỷ</button>
        )}
        {errors.note && <p className="error">{errors.note}</p>}
      </div>
    </li>
  );
}

function Order({ requests }: { requests: readonly Request[] }) {
  const { busy, problem, errors, done, run } = useAction();
  const [vendor, setVendor] = useState('');
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const requestIds = requests.filter(({ id }) => !skipped.has(id)).map(({ id }) => id);
    if (await run('POST', 'orders', { vendor, requestIds }, 'Đã tạo đơn đặt.')) setVendor('');
  };
  return (
    <section className="panel" aria-labelledby="dat">
      <h2 id="dat">Lập đơn đặt</h2>
      <form onSubmit={submit} noValidate>
        <fieldset className="choices">
          <legend>Đề nghị đưa vào đơn</legend>
          {requests.map(({ id, title, quantity }) => (
            <label key={id}>
              <input type="checkbox" checked={!skipped.has(id)} onChange={(e) => {
                const next = new Set(skipped);
                if (e.target.checked) next.delete(id); else next.add(id);
                setSkipped(next);
              }} />
              <span>{title} ({quantity} bản)</span>
            </label>
          ))}
          {errors.requestIds && <p className="error">{errors.requestIds}</p>}
        </fieldset>
        <Field id="don-ncc" label="Nhà cung cấp" error={errors.vendor}>
          {(aria) => <input {...aria} value={vendor} maxLength={200} onChange={(e) => setVendor(e.target.value)} />}
        </Field>
        <Result problem={problem} done={done} />
        <button type="submit" className="main" disabled={busy}>Tạo đơn đặt</button>
      </form>
    </section>
  );
}

const BLANK = { unitCode: '', title: '', authors: '', publisher: '', publishedYear: '', isbn: '', quantity: '1', unitPrice: '', requester: '', reason: '' };

function NewRequest({ data: { units, suggestions } }: { data: Overview }) {
  const { busy, problem, errors, done, run } = useAction();
  const active = units.filter((u) => u.active);
  const [form, setForm] = useState(BLANK);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = {
      ...form,
      unitCode: form.unitCode || active[0]?.code,
      authors: form.authors.split(';'),
      publishedYear: form.publishedYear ? Number(form.publishedYear) : null,
      quantity: amount(form.quantity),
      unitPrice: amount(form.unitPrice),
    };
    if (await run('POST', 'requests', body, 'Đã thêm đề nghị.')) setForm(BLANK);
  };
  const input = (field: keyof typeof BLANK, label: string, more: { hint?: string; numeric?: boolean } = {}) => (
    <Field id={`moi-${field}`} label={label} error={errors[field]} hint={more.hint}>
      {(aria) => <input {...aria} value={form[field]} inputMode={more.numeric ? 'numeric' : undefined} autoComplete="off"
        list={field === 'title' && suggestions.length ? 'goi-y-ten' : undefined} onChange={(e) => setForm({ ...form, [field]: e.target.value })} />}
    </Field>
  );
  return (
    <section className="panel" aria-labelledby="them">
      <h2 id="them">Thêm đề nghị</h2>
      <form onSubmit={submit} noValidate aria-labelledby="them">
        <datalist id="goi-y-ten">{suggestions.map((s) => <option key={s.query} value={s.query} />)}</datalist>
        <div className="grid">
          <Field id="moi-unit" label="Khoa đề nghị" error={errors.unitCode}>
            {(aria) => <select {...aria} value={form.unitCode || active[0]?.code} onChange={(e) => setForm({ ...form, unitCode: e.target.value })}>{active.map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}</select>}
          </Field>
          {input('title', 'Nhan đề')}
          {input('authors', 'Tác giả', { hint: 'Nhiều người thì cách nhau bằng dấu chấm phẩy' })}
          {input('publisher', 'Nhà xuất bản')}
          {input('publishedYear', 'Năm xuất bản', { numeric: true })}
          {input('isbn', 'ISBN')}
          {input('quantity', 'Số bản', { numeric: true })}
          {input('unitPrice', 'Đơn giá dự kiến (đồng)', { numeric: true })}
          {input('requester', 'Người đề nghị')}
          {input('reason', 'Lý do')}
        </div>
        <Result problem={problem} done={done} />
        <button type="submit" className="main" disabled={busy || active.length === 0}>Thêm đề nghị</button>
      </form>
    </section>
  );
}
