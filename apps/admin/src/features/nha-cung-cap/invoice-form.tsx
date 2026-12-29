'use client';
import { Notice } from '@unilib/ui';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import styles from './nha-cung-cap.module.css';
import { amount, type Fund, type Invoice, type InvoiceLine, left, money, type Sources, usable, type Vendor } from './types';
import { Result, useAction } from './use-action';

interface Line {
  readonly key: number;
  readonly requestId: string | null;
  readonly subscriptionId: string | null;
  readonly eresourceSubscriptionId: string | null;
  readonly description: string;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly fundId: string;
}
export interface InvoiceChoices {
  readonly vendors: readonly Vendor[];
  /** Quỹ của từng năm đang mở. */
  readonly years: readonly { readonly year: number; readonly funds: readonly Fund[] }[];
  readonly sources: Sources;
  readonly today: string;
}
const FREE = { requestId: null, subscriptionId: null, eresourceSubscriptionId: null, description: '', quantity: '1', unitPrice: '', fundId: '' };
const HEADER = ['vendorId', 'invoiceNo', 'invoiceDate', 'dueDate', 'fiscalYear', 'extraAmount', 'total'] as const;
const orZero = (value: number) => (Number.isNaN(value) ? 0 : value);

/** Nhập hoá đơn mới, hoặc sửa hoá đơn chưa duyệt. */
export function InvoiceForm({ data: { vendors, years, sources, today }, invoice, lines: saved = [], onChange }: {
  data: InvoiceChoices; invoice?: Invoice; lines?: readonly InvoiceLine[]; onChange?: (dirty: boolean) => void;
}) {
  const router = useRouter();
  const { busy, problem, errors, done, run } = useAction();
  const [form, setForm] = useState({
    vendorId: invoice?.vendorId ?? '', invoiceNo: invoice?.invoiceNo ?? '', invoiceDate: invoice?.invoiceDate ?? today, dueDate: invoice?.dueDate ?? '',
    fiscalYear: String(invoice?.fiscalYear ?? years[0]?.year ?? ''), extraAmount: String(invoice?.extraAmount ?? 0), total: invoice ? String(invoice.total) : '',
  });
  const [lines, setLines] = useState<readonly Line[]>(() => saved.map((line, key) => ({ ...line, key, quantity: String(line.quantity), unitPrice: String(line.unitPrice) })));
  const [source, setSource] = useState('');
  const changed = () => onChange?.(true);
  const set = (field: keyof typeof form) => (event: { target: { value: string } }) => {
    setForm({ ...form, [field]: event.target.value });
    changed();
  };
  const edit = (key: number, more: Partial<Line>) => {
    setLines(lines.map((line) => (line.key === key ? { ...line, ...more } : line)));
    changed();
  };
  const all = years.find(({ year }) => String(year) === form.fiscalYear)?.funds ?? [];
  const funds = usable(all);
  const remaining = orZero(amount(form.total)) - orZero(amount(form.extraAmount))
    - lines.reduce((sum, line) => sum + orZero(amount(line.quantity)) * orZero(amount(line.unitPrice)), 0);

  const add = () => {
    const [kind, id] = source.split(':');
    const request = kind === 'requestId' ? sources.requests.find((each) => each.id === id) : undefined;
    const picked = request ?? (kind === 'subscriptionId' ? sources.subscriptions : kind === 'eresourceSubscriptionId' ? sources.eresources : []).find((each) => each.id === id);
    setLines([...lines, {
      ...FREE, key: Math.max(-1, ...lines.map(({ key }) => key)) + 1,
      ...(picked && { [kind!]: id, description: picked.title.slice(0, 500), unitPrice: String(picked.unitPrice) }),
      ...(request && { quantity: String(request.billable), fundId: funds.some((fund) => fund.id === request.fundId) ? request.fundId! : '' }),
    }]);
    setSource('');
    changed();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = {
      ...form, fiscalYear: Number(form.fiscalYear), extraAmount: form.extraAmount.trim() ? amount(form.extraAmount) : 0, total: amount(form.total),
      lines: lines.map(({ key: _, quantity, unitPrice, ...line }) => ({ ...line, quantity: amount(quantity), unitPrice: amount(unitPrice) })),
    };
    const reply = await run<{ id: string }>(invoice ? 'PUT' : 'POST', invoice ? `invoices/${invoice.id}` : 'invoices', body, 'Đã lưu hoá đơn.');
    if (!reply) return;
    onChange?.(false);
    if (!invoice) router.push(`/nha-cung-cap/hoa-don/${reply.id}`);
  };
  const input = (field: keyof typeof form, label: string, more: { type?: string; numeric?: boolean; hint?: string } = {}) => (
    <Field id={`hd-${field}`} label={label} error={errors[field]} hint={more.hint}>
      {(aria) => <input {...aria} type={more.type ?? 'text'} inputMode={more.numeric ? 'numeric' : undefined} value={form[field]} autoComplete="off" onChange={set(field)} />}
    </Field>
  );
  const group = (label: string, kind: string, items: readonly { id: string; title: string }[], extra: (item: { id: string }) => string = () => '') => items.length > 0 && (
    <optgroup label={label}>{items.map((item) => <option key={item.id} value={`${kind}:${item.id}`}>{item.title}{extra(item)}</option>)}</optgroup>
  );
  const used = new Set(lines.map(({ requestId }) => requestId));
  const requests = sources.requests.filter(({ id }) => !used.has(id));
  return (
    <form onSubmit={submit} noValidate aria-label="Hoá đơn">
      <div className="grid">
        <Field id="hd-vendorId" label="Nhà cung cấp" error={errors.vendorId}>
          {(aria) => (
            <select {...aria} value={form.vendorId} onChange={set('vendorId')}>
              <option value="">Chọn nhà cung cấp</option>
              {vendors.filter(({ active, id }) => active || id === invoice?.vendorId).map(({ id, name, code }) => <option key={id} value={id}>{name} ({code})</option>)}
            </select>
          )}
        </Field>
        {input('invoiceNo', 'Số hoá đơn')}
        {input('invoiceDate', 'Ngày hoá đơn', { type: 'date' })}
        {input('dueDate', 'Hạn trả', { type: 'date' })}
        <Field id="hd-fiscalYear" label="Năm tài chính" error={errors.fiscalYear}>
          {(aria) => <select {...aria} value={form.fiscalYear} onChange={set('fiscalYear')}>{years.map(({ year }) => <option key={year}>{year}</option>)}</select>}
        </Field>
        {input('total', 'Tổng tiền trên hoá đơn (đồng)', { numeric: true })}
        {input('extraAmount', 'Vận chuyển, thuế (đồng)', { numeric: true, hint: 'Phần này không trừ vào quỹ nào. Muốn trừ quỹ thì nhập thành một dòng' })}
      </div>

      <h3>Các dòng</h3>
      {lines.length === 0 && <p className="empty">Chưa có dòng nào. Chọn từ đề nghị đã nhận, đăng ký tạp chí, hoặc thêm dòng tự do.</p>}
      {lines.map((line, index) => {
        const id = `dong-${line.key}`;
        const error = (field: string) => errors[`lines.${index}.${field}`];
        const box = (field: 'description' | 'quantity' | 'unitPrice', label: string) => (
          <Field id={`${id}-${field}`} label={label} error={error(field)}>
            {(aria) => <input {...aria} inputMode={field === 'description' ? undefined : 'numeric'} value={line[field]} autoComplete="off" onChange={(e) => edit(line.key, { [field]: e.target.value })} />}
          </Field>
        );
        const other = line.fundId && !funds.some((fund) => fund.id === line.fundId) && all.find((fund) => fund.id === line.fundId);
        return (
          <fieldset key={line.key} className={styles.dong}>
            <legend>Dòng {index + 1}{line.requestId ? ', đề nghị mua' : line.subscriptionId ? ', tạp chí' : line.eresourceSubscriptionId ? ', cơ sở dữ liệu' : ''}</legend>
            <div className="grid">
              {box('description', 'Nội dung')}
              {box('quantity', 'Số lượng')}
              {box('unitPrice', 'Đơn giá (đồng)')}
              <Field id={`${id}-fundId`} label="Quỹ" error={error('fundId')}>
                {(aria) => (
                  <select {...aria} value={other || funds.some((fund) => fund.id === line.fundId) ? line.fundId : ''} onChange={(e) => edit(line.key, { fundId: e.target.value })}>
                    <option value="">Chọn quỹ</option>
                    {other && <option value={other.id}>{other.code}, {other.name} (không dùng được)</option>}
                    {funds.map((fund) => <option key={fund.id} value={fund.id}>{fund.code}, {fund.name} (còn {money(left(fund))})</option>)}
                  </select>
                )}
              </Field>
            </div>
            {error('source') && <p className="error">{error('source')}</p>}
            <button type="button" onClick={() => { setLines(lines.filter(({ key }) => key !== line.key)); changed(); }}>Bỏ dòng {index + 1}</button>
          </fieldset>
        );
      })}
      <Field id="hd-nguon" label="Thêm dòng từ">
        {(aria) => (
          <div className="with-button">
            <select {...aria} value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">Dòng tự do</option>
              {group('Đề nghị đã nhận', 'requestId', requests, ({ id }) => ` (${requests.find((each) => each.id === id)!.billable} bản)`)}
              {group('Đăng ký tạp chí', 'subscriptionId', sources.subscriptions)}
              {group('Cơ sở dữ liệu', 'eresourceSubscriptionId', sources.eresources)}
            </select>
            <button type="button" onClick={add}>Thêm dòng</button>
          </div>
        )}
      </Field>
      <Notice tone={remaining === 0 ? 'ok' : 'warn'}>
        Còn lại phải chia: <strong>{money(remaining)}</strong>{remaining !== 0 && '. Về 0 mới duyệt được.'}
      </Notice>
      <Result problem={problem} done={done} shown={[...HEADER, ...lines.flatMap((_, index) => ['description', 'quantity', 'unitPrice', 'fundId', 'source'].map((field) => `lines.${index}.${field}`))]} />
      <button type="submit" className="main" disabled={busy}>Lưu hoá đơn</button>
    </form>
  );
}
