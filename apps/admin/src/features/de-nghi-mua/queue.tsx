'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, type Problem, sendTo } from '../../lib/send';
import styles from './queue.module.css';
import { groupLabel, KIND_NAMES, type Queue, type QueueRow, REQUEST_NAMES } from './types';

type Mode = 'accept' | 'decline' | 'duplicate';

const day = (iso: string) => new Date(iso).toLocaleDateString('vi', { timeZone: 'Asia/Ho_Chi_Minh' });
/** "1.200.000" hay "1200000" thành số; ô trống hay chữ thành NaN, API báo lỗi đúng ô. */
const amount = (value: string) => (/^[\d.\s]+$/.test(value.trim()) ? Number(value.replace(/\D/g, '')) : Number.NaN);

export function SuggestionQueue({ data }: { data: Queue }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const selected = data.rows.find(({ id }) => id === openId) ?? null;
  if (data.rows.length === 0) return <p className="empty">Không có đề nghị nào đang chờ.</p>;
  return (
    <div className={styles.layout}>
      <div className="scroll">
        <table className={styles.table}>
          <thead><tr><th>Nhan đề</th><th>Người đề nghị</th><th>Loại</th><th>Gửi ngày</th><th>Đề nghị khác cùng ISBN</th><th>Biểu ghi trùng</th></tr></thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={row.id} aria-current={row.id === openId ? 'true' : undefined}>
                <td><button type="button" className="link" onClick={() => setOpenId(row.id)}>{row.title}</button></td>
                <td>{row.person}<br /><small>{row.groups.map((g) => groupLabel(g, data.units)).join('; ')}</small></td>
                <td>{KIND_NAMES[row.kind] ?? row.kind}</td>
                <td>{day(row.createdAt)}</td>
                <td>{row.others}</td>
                <td>{row.records.length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {selected ? <Detail key={selected.id} row={selected} units={data.units} onDone={() => setOpenId(null)} /> : <p className="hint">Chọn một nhan đề để xem chi tiết và trả lời.</p>}
    </div>
  );
}

function Detail({ row, units, onDone }: { row: QueueRow; units: Queue['units']; onDone: () => void }) {
  const router = useRouter();
  const active = units.filter((u) => u.active);
  const [mode, setMode] = useState<Mode>('accept');
  const [unit, setUnit] = useState(row.unitCode && active.some((u) => u.code === row.unitCode) ? row.unitCode : active[0]?.code ?? '');
  const [quantity, setQuantity] = useState('1');
  const [price, setPrice] = useState('');
  const [reason, setReason] = useState('');
  const [instance, setInstance] = useState(row.records[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const body = mode === 'accept' ? { unitCode: unit, quantity: amount(quantity), unitPrice: amount(price) }
      : mode === 'decline' ? { reason } : { instanceId: instance };
    const reply = await sendTo('de-nghi-mua', 'POST', `${row.id}/${mode}`, body);
    setBusy(false);
    const failed: Problem | null = reply.ok ? null : reply.problem;
    setErrors(failed?.fields ?? {});
    setProblem(failed && !failed.fields ? explain(failed) : '');
    if (failed) {
      // Người khác đã xử lý trước: tải lại để hàng chờ đúng.
      if (failed.code === 'wrong_status') router.refresh();
      return;
    }
    onDone();
    router.refresh();
  }

  return (
    <aside className={styles.detail} aria-label={`Chi tiết: ${row.title}`}>
      <h2>{row.title}</h2>
      <dl>
        <dt>Người đề nghị</dt><dd>{row.person}{row.groups.length > 0 && ` (${row.groups.map((g) => groupLabel(g, units)).join('; ')})`}</dd>
        <dt>Loại</dt><dd>{KIND_NAMES[row.kind] ?? row.kind}</dd>
        {row.author && <><dt>Tác giả</dt><dd>{row.author}</dd></>}
        {row.publisher && <><dt>Nhà xuất bản</dt><dd>{row.publisher}{row.publishedYear && `, ${row.publishedYear}`}</dd></>}
        {row.identifier && <><dt>ISBN/ISSN</dt><dd>{row.identifier}</dd></>}
        {row.url && <><dt>Đường dẫn</dt><dd><a href={row.url} rel="noreferrer noopener" target="_blank">{row.url}</a></dd></>}
        {row.needCopies && <><dt>Cần thêm bản</dt><dd>Có, bạn đọc nói thư viện đã có nhưng cần thêm bản</dd></>}
        {row.reason && <><dt>Lý do</dt><dd className={styles.reason}>{row.reason}</dd></>}
        <dt>Đề nghị khác cùng ISBN</dt><dd>{row.others}</dd>
        {row.requests.length > 0 && (
          <><dt>Đề nghị mua đang có</dt><dd>{row.requests.map((r) => `${r.quantity} bản, ${REQUEST_NAMES[r.status] ?? r.status}`).join('; ')}</dd></>
        )}
        {row.records.length > 0 && (
          <><dt>Biểu ghi trùng</dt><dd>{row.records.map((r) => <span key={r.id}><a href={`/bien-muc/${r.id}`}>{r.title}</a>{r.visibility === 'staff' && ' (đang biên mục)'}{' '}</span>)}</dd></>
        )}
      </dl>

      <form onSubmit={submit} noValidate aria-label="Trả lời đề nghị">
        <fieldset className={styles.choices}>
          <legend>Trả lời</legend>
          {([['accept', 'Chấp nhận'], ['decline', 'Từ chối'], ['duplicate', 'Đã có']] as const).map(([value, label]) => (
            <label key={value}><input type="radio" name="tra-loi" checked={mode === value} onChange={() => { setMode(value); setErrors({}); setProblem(''); }} /> {label}</label>
          ))}
        </fieldset>
        {mode === 'accept' && (
          <div className="grid">
            <Field id="dn-khoa" label="Khoa" error={errors.unitCode}>
              {(aria) => <select {...aria} value={unit} onChange={(e) => setUnit(e.target.value)}>{active.map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}</select>}
            </Field>
            <Field id="dn-so-ban" label="Số bản" error={errors.quantity}>
              {(aria) => <input {...aria} inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />}
            </Field>
            <Field id="dn-gia" label="Đơn giá dự kiến (đồng)" error={errors.unitPrice}>
              {(aria) => <input {...aria} inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} />}
            </Field>
          </div>
        )}
        {mode === 'decline' && (
          <Field id="dn-ly-do" label="Lý do từ chối" hint="Bạn đọc đọc được lý do này ở trang của họ; thư thông báo không chứa lý do." error={errors.reason}>
            {(aria) => <textarea {...aria} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        )}
        {mode === 'duplicate' && (
          row.records.length === 0 ? <p className="notice">Chưa có biểu ghi trùng để chọn. Tìm ở mục Biên mục, rồi dán mã biểu ghi vào đây.</p> : null
        )}
        {mode === 'duplicate' && (
          <Field id="dn-bieu-ghi" label="Biểu ghi thư viện đã có" error={errors.instanceId}>
            {(aria) => row.records.length > 0
              ? <select {...aria} value={instance} onChange={(e) => setInstance(e.target.value)}>{row.records.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}</select>
              : <input {...aria} value={instance} onChange={(e) => setInstance(e.target.value)} autoComplete="off" />}
          </Field>
        )}
        {problem && <p className="bad" role="alert">{problem}</p>}
        <div className={styles.actions}>
          <button type="submit" className="main" disabled={busy}>{mode === 'accept' ? 'Chấp nhận và tạo đề nghị mua' : mode === 'decline' ? 'Từ chối đề nghị' : 'Đánh dấu đã có'}</button>
        </div>
      </form>
    </aside>
  );
}
