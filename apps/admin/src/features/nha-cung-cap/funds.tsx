'use client';
import { EmptyState, Tag } from '@unilib/ui';
import { type FormEvent, useState } from 'react';
import { Field, Options } from '../../components/field';
import styles from './nha-cung-cap.module.css';
import { amount, day, type Fund, FUND_STATUS, type FundRequest, type FundsView, left, money, tree, usable, type Year, YEAR_STATUS } from './types';
import { Result, useAction } from './use-action';

export function Years({ years, year }: { years: readonly Year[]; year: Year | undefined }) {
  const { busy, problem, errors, done, run } = useAction();
  const [next, setNext] = useState('');
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (await run('POST', 'fiscal-years', { year: amount(next) }, `Đã khai năm ${next}.`)) setNext('');
  };
  const blocking = Array.isArray(problem?.invoices) ? (problem.invoices as { id: string; invoiceNo: string; vendor: string }[]) : [];
  return (
    <section className="panel" aria-labelledby="nam">
      <h2 id="nam">{year ? `Năm tài chính ${year.year}` : 'Năm tài chính'}</h2>
      {years.length === 0 && <EmptyState title="Chưa khai năm tài chính nào">Khai năm, mở năm, rồi thêm quỹ. Hoá đơn và gán quỹ chỉ ghi được vào năm đang mở.</EmptyState>}
      {year && (
        <>
          <p>
            <Tag tone={year.status === 'open' ? 'ok' : 'neutral'}>{YEAR_STATUS[year.status]}</Tag>{' '}
            {day(year.startsOn)} đến {day(year.endsOn)}, {year.openInvoices} hoá đơn chưa duyệt
          </p>
          <div className="row-buttons">
            {year.status === 'open' && (
              <button type="button" disabled={busy} onClick={() => {
                if (window.confirm(`Đóng năm ${year.year}? Sau đó không ghi thêm quỹ, hoá đơn của năm này được nữa.`)) void run('POST', `fiscal-years/${year.year}/close`, {}, `Đã đóng năm ${year.year}.`);
              }}>Đóng năm</button>
            )}
            {year.status === 'planned' && <button type="button" className="main" disabled={busy} onClick={() => run('POST', `fiscal-years/${year.year}/open`, {}, `Đã mở năm ${year.year}.`)}>Mở năm</button>}
            {year.status === 'closed' && (
              <button type="button" disabled={busy} onClick={() => {
                const reason = window.prompt(`Lý do mở lại năm ${year.year}`);
                if (reason !== null) void run('POST', `fiscal-years/${year.year}/open`, { reason }, `Đã mở lại năm ${year.year}.`);
              }}>Mở lại năm</button>
            )}
            {year.funds > 0 && (
              <button type="button" disabled={busy} onClick={() => run('POST', 'funds/rollover', { fromYear: year.year, toYear: year.year + 1 }, `Đã sao cấu trúc quỹ sang năm ${year.year + 1}. Số dư không chuyển theo.`)}>
                Sao cấu trúc sang năm sau
              </button>
            )}
          </div>
        </>
      )}
      <Result problem={problem} done={done} shown={['year']} />
      {blocking.length > 0 && <ul>{blocking.map(({ id, invoiceNo, vendor }) => <li key={id}><a href={`/nha-cung-cap/hoa-don/${id}`}>{invoiceNo}, {vendor}</a></li>)}</ul>}
      <form onSubmit={add} noValidate>
        <Field id="nam-moi" label="Khai năm tài chính mới" error={errors.year} hint="Từ 01/01 đến 31/12 của năm đó">
          {(aria) => <div className="with-button"><input {...aria} inputMode="numeric" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="off" /><button type="submit" disabled={busy}>Khai năm</button></div>}
        </Field>
      </form>
    </section>
  );
}

export function Funds({ view, year }: { view: FundsView; year: Year }) {
  const [editing, setEditing] = useState<string | null>(null);
  const nodes = tree(view.funds);
  const edited = view.funds.find(({ id }) => id === editing);
  const writable = year.status !== 'closed';
  return (
    <>
      <section className="panel" aria-labelledby="quy">
        <h2 id="quy">Quỹ năm {year.year}</h2>
        {nodes.length === 0 ? <p className="empty">Năm này chưa có quỹ. {writable ? 'Thêm quỹ ở bên dưới, hoặc sao cấu trúc từ năm trước.' : ''}</p> : (
          <div className="scroll" role="region" aria-label="Bảng quỹ" tabIndex={0}>
            <table>
              <thead><tr>
                <th scope="col">Quỹ</th><th scope="col" className={styles.so}>Phân bổ</th><th scope="col" className={styles.so}>Cam kết</th>
                <th scope="col" className={styles.so}>Đã chi</th><th scope="col" className={styles.so}>Còn lại</th><th scope="col">Trạng thái</th>
              </tr></thead>
              <tbody>
                {nodes.map((fund) => (
                  <tr key={fund.id}>
                    <th scope="row" className={fund.level === 1 ? styles.cap1 : fund.level === 2 ? styles.cap2 : undefined}>
                      {writable ? <button type="button" aria-label={`Sửa quỹ ${fund.code}`} onClick={() => setEditing(fund.id)}>{fund.code}</button> : fund.code} {fund.name}
                    </th>
                    <td className={styles.so}>{money(fund.allocated)}</td>
                    <td className={styles.so}>{money(fund.committed)}</td>
                    <td className={styles.so}>{money(fund.expended)}</td>
                    <td className={left(fund) < 0 ? `${styles.so} bad` : styles.so}>{money(left(fund))}</td>
                    <td>{FUND_STATUS[fund.status]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {writable && (edited
        ? <FundForm key={edited.id} view={view} year={year.year} fund={edited} onClose={() => setEditing(null)} />
        : <FundForm key="moi" view={view} year={year.year} />)}
      {year.status === 'open' && <Assign view={view} year={year.year} />}
    </>
  );
}

const FUND_FIELDS = ['code', 'name', 'parentId', 'unitCode', 'externalCode', 'allocated', 'status'] as const;
type FundValues = Record<(typeof FUND_FIELDS)[number], string>;
const BLANK: FundValues = { code: '', name: '', parentId: '', unitCode: '', externalCode: '', allocated: '', status: 'active' };

function FundForm({ view, year, fund, onClose }: { view: FundsView; year: number; fund?: Fund; onClose?: () => void }) {
  const { busy, problem, errors, done, run } = useAction();
  const [form, setForm] = useState<FundValues>(() => (fund ? Object.fromEntries(FUND_FIELDS.map((field) => [field, String(fund[field] ?? '')])) as FundValues : BLANK));
  const set = (field: keyof FundValues) => (event: { target: { value: string } }) => setForm({ ...form, [field]: event.target.value });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = { ...form, allocated: amount(form.allocated), ...(!fund && { fiscalYear: year }) };
    if (await run(fund ? 'PUT' : 'POST', fund ? `funds/${fund.id}` : 'funds', body, fund ? 'Đã lưu quỹ.' : 'Đã thêm quỹ.') && !fund) setForm({ ...BLANK, parentId: form.parentId });
  };
  const input = (field: keyof FundValues, label: string, more: { hint?: string; numeric?: boolean } = {}) => (
    <Field id={`quy-${field}`} label={label} error={errors[field]} hint={more.hint}>
      {(aria) => <input {...aria} value={form[field]} inputMode={more.numeric ? 'numeric' : undefined} autoComplete="off" onChange={set(field)} />}
    </Field>
  );
  const parents = tree(view.funds).filter(({ id, level }) => level < 2 && id !== fund?.id);
  return (
    <section className="panel" aria-labelledby="quy-form">
      <h2 id="quy-form">{fund ? `Sửa quỹ ${fund.code}` : 'Thêm quỹ'}</h2>
      <form onSubmit={submit} noValidate>
        <div className="grid">
          {input('code', 'Mã quỹ')}
          {input('name', 'Tên quỹ')}
          {input('allocated', 'Phân bổ (đồng)', { numeric: true })}
          <Field id="quy-parentId" label="Thuộc quỹ" error={errors.parentId} hint="Tổng các quỹ con không vượt quỹ cha">
            {(aria) => <select {...aria} value={form.parentId} onChange={set('parentId')}><option value="">Quỹ gốc</option>{parents.map(({ id, code, name }) => <option key={id} value={id}>{code}, {name}</option>)}</select>}
          </Field>
          <Field id="quy-unitCode" label="Của khoa" error={errors.unitCode}>
            {(aria) => <select {...aria} value={form.unitCode} onChange={set('unitCode')}><option value="">Không theo khoa</option>{view.units.filter(({ active, code }) => active || code === form.unitCode).map(({ code, name }) => <option key={code} value={code}>{name}</option>)}</select>}
          </Field>
          {input('externalCode', 'Mã mục lục ngân sách', { hint: 'Để trống nếu trường chưa quy định' })}
          <Field id="quy-status" label="Trạng thái" error={errors.status}>
            {(aria) => <select {...aria} value={form.status} onChange={set('status')}><Options from={FUND_STATUS} /></select>}
          </Field>
        </div>
        <Result problem={problem} done={done} shown={FUND_FIELDS} />
        <div className="row-buttons">
          <button type="submit" className="main" disabled={busy}>{fund ? 'Lưu quỹ' : 'Thêm quỹ'}</button>
          {onClose && <button type="button" onClick={onClose}>Đóng</button>}
        </div>
      </form>
    </section>
  );
}

function Assign({ view, year }: { view: FundsView; year: number }) {
  const funds = usable(view.funds);
  return (
    <section className="panel" aria-labelledby="gan">
      <h2 id="gan">Gán quỹ cho đề nghị mua</h2>
      {view.requests.length === 0 ? <p className="empty">Chưa có đề nghị nào đã duyệt. Duyệt ở mục Bổ sung trước.</p>
        : funds.length === 0 ? <p className="empty">Năm {year} chưa có quỹ nào nhận được khoản chi.</p>
          : <ul className="records">{view.requests.map((request) => <AssignRow key={request.id} request={request} funds={funds} year={year} />)}</ul>}
    </section>
  );
}

function AssignRow({ request, funds, year }: { request: FundRequest; funds: readonly Fund[]; year: number }) {
  const { busy, problem, done, run } = useAction();
  const { id, title, quantity, unitPrice, fundId, fundCode, fundYear } = request;
  const [chosen, setChosen] = useState(fundId ?? '');
  const elsewhere = fundId && !funds.some((fund) => fund.id === fundId);
  return (
    <li>
      <div>
        <h3>{title}</h3>
        <p>{quantity} bản × {money(unitPrice)} = {money(quantity * unitPrice)}</p>
        <div className={styles.hang}>
          <select aria-label={`Quỹ cho ${title}`} value={chosen} onChange={(e) => setChosen(e.target.value)}>
            <option value="">Chưa gán</option>
            {elsewhere && <option value={fundId}>{fundCode}{fundYear !== year && ` (năm ${fundYear})`}</option>}
            {funds.map((fund) => <option key={fund.id} value={fund.id}>{fund.code}, {fund.name} (còn {money(left(fund))})</option>)}
          </select>
          <button type="button" disabled={busy || chosen === (fundId ?? '')} onClick={() => run('PUT', `acquisitions/requests/${id}/fund`, { fundId: chosen || null }, chosen ? 'Đã gán quỹ.' : 'Đã bỏ gán quỹ.')}>Gán quỹ</button>
        </div>
        <Result problem={problem} done={done} />
      </div>
    </li>
  );
}
