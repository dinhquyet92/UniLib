'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, type Problem, sendTo } from '../../lib/send';
import type { Resource, Resources as Data } from './types';

const money = (value: number) => `${value.toLocaleString('vi')} đ`;
const day = (iso: string) => iso.split('-').reverse().join('/');
const month = day;

function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState('');
  const run = async <T,>(method: 'POST' | 'DELETE', path: string, body: object | Blob | undefined, message: (data: T) => string) => {
    setBusy(true);
    setDone('');
    const reply = await sendTo<T>('csdl-mua', method, path, body);
    setBusy(false);
    const failed: Problem | null = reply.ok ? null : reply.problem;
    setErrors(failed?.fields ?? {});
    setProblem(failed && !failed.fields ? explain(failed) : '');
    if (!reply.ok) return false;
    setDone(message(reply.data));
    router.refresh();
    return true;
  };
  return { busy, problem, errors, done, run };
}

export function Resources({ data: { resources, warnDays } }: { data: Data }) {
  return (
    <>
      {resources.length === 0 && <p className="empty">Chưa khai cơ sở dữ liệu nào.</p>}
      {resources.map((resource) => <Panel key={resource.id} resource={resource} warnDays={warnDays} />)}
      <NewResource />
    </>
  );
}

function Panel({ resource: { id, name, provider, url, subscriptions, usage }, warnDays }: { resource: Resource; warnDays: number }) {
  const { busy, problem, errors, done, run } = useAction();
  const [form, setForm] = useState({ contractNo: '', startsOn: '', endsOn: '', cost: '' });
  const [file, setFile] = useState<File | null>(null);
  const [picked, setPicked] = useState(0); // đổi thì ô chọn tệp trống lại
  const subscribe = async (event: FormEvent) => {
    event.preventDefault();
    const cost = /^[\d.\s]+$/.test(form.cost.trim()) ? Number(form.cost.replace(/\D/g, '')) : null;
    if (await run('POST', `${id}/subscriptions`, { ...form, cost }, () => 'Đã thêm hợp đồng.')) setForm({ contractNo: '', startsOn: '', endsOn: '', cost: '' });
  };
  const upload = async (event: FormEvent) => {
    event.preventDefault();
    if (!file) return;
    if (await run<{ report: string; months: string[] }>('POST', `${id}/usage`, file, ({ report, months }) => `Đã nhập ${report}, ${months.length} tháng (${months.map(month).join(', ')}).`)) {
      setFile(null);
      setPicked(picked + 1);
    }
  };
  const input = (field: keyof typeof form, label: string, type = 'text') => (
    <Field id={`${id}-${field}`} label={label} error={errors[field]}>
      {(aria) => <input {...aria} type={type} value={form[field]} onChange={(e) => setForm({ ...form, [field]: e.target.value })} autoComplete="off" />}
    </Field>
  );
  return (
    <section className="panel" aria-labelledby={`${id}-ten`}>
      <h2 id={`${id}-ten`}>{name}</h2>
      <p className="muted">{provider}{provider && url ? ' · ' : ''}{url && <a href={url} rel="noreferrer">{url}</a>}</p>
      {subscriptions.length > 0 && (
        <div className="scroll">
          <table>
            <thead><tr><th>Hợp đồng</th><th>Thời hạn</th><th>Giá trị</th><th>Lượt dùng</th><th>Chi phí mỗi lượt</th><th><span className="visually-hidden">Việc</span></th></tr></thead>
            <tbody>
              {subscriptions.map((s) => (
                <tr key={s.id}>
                  <td>{s.contractNo ?? 'Không số'}</td>
                  <td>
                    {day(s.startsOn)} đến {day(s.endsOn)}
                    {!s.renewed && s.daysLeft < 0 && <small>Đã hết hạn</small>}
                    {!s.renewed && s.daysLeft >= 0 && s.daysLeft <= warnDays && <small>Còn {s.daysLeft} ngày</small>}
                  </td>
                  <td>{money(s.cost)}</td>
                  <td>{s.uses.toLocaleString('vi')}</td>
                  <td>{s.costPerUse === null ? 'Chưa có số liệu' : money(s.costPerUse)}</td>
                  <td><button type="button" disabled={busy} onClick={() => {
                    if (window.confirm(`Xoá hợp đồng ${s.contractNo ?? ''} của “${name}”?`)) void run('DELETE', `subscriptions/${s.id}`, undefined, () => 'Đã xoá hợp đồng.');
                  }}>Xoá</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {usage.length > 0 && <p className="hint">Đã có số liệu: {usage.map((u) => `${u.report} ${u.months} tháng, đến ${month(u.lastMonth)}`).join('; ')}.</p>}
      <form onSubmit={upload} noValidate>
        <Field id={`${id}-tep`} label="Nhập báo cáo COUNTER 5.1 (JSON hoặc TSV)" error={errors.file}>
          {(aria) => <input key={picked} {...aria} type="file" accept=".json,.tsv,.txt" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
        </Field>
        <button type="submit" disabled={busy || !file}>Nhập số liệu</button>
      </form>
      <p role="status" className="good">{done}</p>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <details>
        <summary>Thêm hợp đồng</summary>
        <form onSubmit={subscribe} noValidate>
          <div className="grid">
            {input('contractNo', 'Số hợp đồng')}
            {input('startsOn', 'Từ ngày', 'date')}
            {input('endsOn', 'Đến ngày', 'date')}
            {input('cost', 'Giá trị (đồng)')}
          </div>
          <button type="submit" className="main" disabled={busy}>Lưu hợp đồng</button>
        </form>
      </details>
    </section>
  );
}

function NewResource() {
  const { busy, problem, errors, done, run } = useAction();
  const blank = { name: '', provider: '', url: '' };
  const [form, setForm] = useState(blank);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run('POST', '', form, () => 'Đã thêm cơ sở dữ liệu.')) setForm(blank);
  };
  const input = (field: keyof typeof form, label: string) => (
    <Field id={`moi-${field}`} label={label} error={errors[field]}>
      {(aria) => <input {...aria} value={form[field]} onChange={(e) => setForm({ ...form, [field]: e.target.value })} autoComplete="off" />}
    </Field>
  );
  return (
    <section className="panel" aria-labelledby="them">
      <h2 id="them">Thêm cơ sở dữ liệu</h2>
      <form onSubmit={submit} noValidate aria-labelledby="them">
        <div className="grid">{input('name', 'Tên cơ sở dữ liệu')}{input('provider', 'Nhà cung cấp')}{input('url', 'Địa chỉ truy cập')}</div>
        <p role="status" className="good">{done}</p>
        {problem && <p className="bad" role="alert">{problem}</p>}
        <button type="submit" className="main" disabled={busy}>Thêm cơ sở dữ liệu</button>
      </form>
    </section>
  );
}
