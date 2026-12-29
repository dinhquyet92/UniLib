'use client';
import { EmptyState, Notice, Tag } from '@unilib/ui';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { type Agreement, day, type Licence, type LicenceData, TERM_VALUES, type TermValue } from './types';
import { Result, useAction } from './use-action';

const WARN_DAYS = 60;
const STATUS = { draft: 'Nháp', active: 'Đang hiệu lực', expired: 'Hết hạn' } as const;
const AGREEMENT_STATUS = { draft: 'Nháp', active: 'Đang hiệu lực', closed: 'Đã đóng' } as const;

export function Licences({ data }: { data: LicenceData }) {
  const { licences, agreements } = data;
  return (
    <>
      {!data.enabled && <Notice tone="warn">Cơ sở dữ liệu mua đang tắt nên chưa ghi được gì. Quản trị trường bật ở mục Tính năng.</Notice>}
      <section aria-labelledby="hd">
        <h2 id="hd">Hợp đồng (licence)</h2>
        {licences.length === 0 && <EmptyState title="Chưa có hợp đồng">Thêm hợp đồng với nhà cung cấp để ghi điều khoản và hạn.</EmptyState>}
        {licences.map((licence) => <LicencePanel key={licence.id} licence={licence} data={data} />)}
        <section className="panel" aria-labelledby="hd-moi">
          <h3 id="hd-moi">Thêm hợp đồng</h3>
          <LicenceForm licence={null} data={data} />
        </section>
      </section>
      <section aria-labelledby="td">
        <h2 id="td">Thoả thuận</h2>
        <p className="muted">Gắn một cơ sở dữ liệu với một hợp đồng. Kỳ đăng ký và giá ghi ở trang “CSDL mua”.</p>
        {agreements.length === 0 && <EmptyState title="Chưa có thoả thuận">Thêm thoả thuận để nhắc hạn báo huỷ.</EmptyState>}
        {agreements.map((agreement) => <AgreementPanel key={agreement.id} agreement={agreement} data={data} />)}
        <section className="panel" aria-labelledby="td-moi">
          <h3 id="td-moi">Thêm thoả thuận</h3>
          <AgreementForm agreement={null} data={data} />
        </section>
      </section>
    </>
  );
}

function LicencePanel({ licence, data }: { licence: Licence; data: LicenceData }) {
  const { busy, problem, done, run } = useAction();
  const left = licence.daysLeft;
  return (
    <details className="panel">
      <summary>
        {licence.name}{licence.licensor ? `, ${licence.licensor}` : ''}{' '}
        <Tag tone={licence.status === 'active' ? 'ok' : 'neutral'}>{STATUS[licence.status]}</Tag>{' '}
        {licence.status === 'active' && left !== null && left < 0 && <Tag tone="bad">Đã quá hạn</Tag>}
        {licence.status === 'active' && left !== null && left >= 0 && left <= WARN_DAYS && <Tag tone="warn">Còn {left} ngày</Tag>}
      </summary>
      <p className="muted">{licence.startsOn || licence.endsOn ? `${day(licence.startsOn)} đến ${day(licence.endsOn)}` : 'Chưa ghi thời hạn'}</p>
      {licence.terms.length > 0 && (
        <div className="scroll">
          <table>
            <caption className="ul-vh">Điều khoản của {licence.name}</caption>
            <thead><tr><th scope="col">Điều khoản</th><th scope="col">Giá trị</th><th scope="col">Ghi chú</th></tr></thead>
            <tbody>
              {licence.terms.map((t) => (
                <tr key={t.term}>
                  <th scope="row">{data.termNames[t.term] ?? t.term}</th>
                  <td><Tag tone={t.value === 'permitted' ? 'ok' : t.value === 'prohibited' ? 'bad' : t.value === 'restricted' ? 'warn' : 'neutral'}>{TERM_VALUES[t.value]}</Tag></td>
                  <td>{t.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <LicenceForm licence={licence} data={data} />
      <button type="button" disabled={busy} onClick={() => {
        if (window.confirm(`Xoá hợp đồng “${licence.name}”? Điều khoản kèm theo cũng mất.`)) void run('DELETE', `licences/${licence.id}`, undefined, 'Đã xoá hợp đồng.');
      }}>Xoá hợp đồng</button>
      <Result done={done} problem={problem} />
    </details>
  );
}

function LicenceForm({ licence, data }: { licence: Licence | null; data: LicenceData }) {
  const { busy, problem, errors, done, run } = useAction();
  const blank = { name: '', licensor: '', startsOn: '', endsOn: '', note: '', status: 'draft' };
  const [form, setForm] = useState(licence ? { name: licence.name, licensor: licence.licensor ?? '', startsOn: licence.startsOn ?? '', endsOn: licence.endsOn ?? '', note: licence.note ?? '', status: licence.status } : blank);
  const [terms, setTerms] = useState<Record<string, { value: '' | TermValue; note: string }>>(
    Object.fromEntries(Object.keys(data.termNames).map((term) => {
      const found = licence?.terms.find((t) => t.term === term);
      return [term, { value: found?.value ?? '', note: found?.note ?? '' }];
    })),
  );
  const id = licence?.id ?? 'moi';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = {
      ...form,
      terms: Object.entries(terms).filter(([, t]) => t.value).map(([term, t]) => ({ term, value: t.value, note: t.note })),
    };
    const ok = licence ? await run('PUT', `licences/${licence.id}`, body, 'Đã lưu hợp đồng.') : await run('POST', 'licences', body, 'Đã thêm hợp đồng.');
    if (ok && !licence) {
      setForm(blank);
      setTerms(Object.fromEntries(Object.keys(data.termNames).map((term) => [term, { value: '', note: '' }])));
    }
  };
  const input = (field: keyof typeof form, label: string, type = 'text') => (
    <Field id={`hd-${id}-${field}`} label={label} error={errors[field]}>
      {(aria) => <input {...aria} type={type} value={form[field]} onChange={(e) => setForm({ ...form, [field]: e.target.value })} autoComplete="off" />}
    </Field>
  );
  return (
    <form onSubmit={submit} noValidate>
      <div className="grid">
        {input('name', 'Tên hợp đồng')}
        {input('licensor', 'Nhà cung cấp')}
        {input('startsOn', 'Từ ngày', 'date')}
        {input('endsOn', 'Đến ngày', 'date')}
        <Field id={`hd-${id}-status`} label="Trạng thái" error={errors.status}>
          {(aria) => (
            <select {...aria} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {Object.entries(STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          )}
        </Field>
        {input('note', 'Ghi chú')}
      </div>
      <fieldset>
        <legend>Điều khoản</legend>
        {errors.terms && <p className="error">{errors.terms}</p>}
        <div className="grid">
          {Object.entries(data.termNames).map(([term, label]) => (
            <div key={term}>
              <Field id={`hd-${id}-t-${term}`} label={label}>
                {(aria) => (
                  <select {...aria} value={terms[term]!.value} onChange={(e) => setTerms({ ...terms, [term]: { ...terms[term]!, value: e.target.value as '' | TermValue } })}>
                    <option value="">Chưa ghi</option>
                    {Object.entries(TERM_VALUES).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                  </select>
                )}
              </Field>
              {terms[term]!.value && (
                <Field id={`hd-${id}-n-${term}`} label={`Ghi chú: ${label}`}>
                  {(aria) => <input {...aria} value={terms[term]!.note} onChange={(e) => setTerms({ ...terms, [term]: { ...terms[term]!, note: e.target.value } })} autoComplete="off" />}
                </Field>
              )}
            </div>
          ))}
        </div>
      </fieldset>
      <Result done={licence ? '' : done} problem={problem} />
      <button type="submit" className="main" disabled={busy}>{licence ? 'Lưu hợp đồng' : 'Thêm hợp đồng'}</button>
      {licence && <p role="status" className="good">{done}</p>}
    </form>
  );
}

function AgreementPanel({ agreement, data }: { agreement: Agreement; data: LicenceData }) {
  const { busy, problem, done, run } = useAction();
  const left = agreement.cancelDaysLeft;
  return (
    <details className="panel">
      <summary>
        {agreement.name}, {agreement.resourceName}{' '}
        <Tag tone={agreement.status === 'active' ? 'ok' : 'neutral'}>{AGREEMENT_STATUS[agreement.status]}</Tag>{' '}
        {agreement.status === 'active' && left !== null && left < 0 && <Tag tone="bad">Quá hạn báo huỷ</Tag>}
        {agreement.status === 'active' && left !== null && left >= 0 && left <= data.cancelDays && <Tag tone="warn">Báo huỷ trong {left} ngày</Tag>}
      </summary>
      <p className="muted">
        Hợp đồng: {data.licences.find((l) => l.id === agreement.licenceId)?.name ?? 'chưa gắn'}
        {agreement.cancelBy && ` · hạn báo huỷ ${day(agreement.cancelBy)}`}
        {agreement.subscriptionEnds && ` · kỳ đăng ký đến ${day(agreement.subscriptionEnds)}`}
        {agreement.autoRenew && ' · tự gia hạn'}
      </p>
      <AgreementForm agreement={agreement} data={data} />
      <button type="button" disabled={busy} onClick={() => {
        if (window.confirm(`Xoá thoả thuận “${agreement.name}”?`)) void run('DELETE', `agreements/${agreement.id}`, undefined, 'Đã xoá thoả thuận.');
      }}>Xoá thoả thuận</button>
      <Result done={done} problem={problem} />
    </details>
  );
}

function AgreementForm({ agreement, data }: { agreement: Agreement | null; data: LicenceData }) {
  const { busy, problem, errors, done, run } = useAction();
  const blank = { name: '', resourceId: '', licenceId: '', cancelBy: '', noticeDays: '60', status: 'draft', autoRenew: false };
  const [form, setForm] = useState(agreement
    ? { name: agreement.name, resourceId: agreement.resourceId, licenceId: agreement.licenceId ?? '', cancelBy: agreement.cancelBy ?? '', noticeDays: String(agreement.noticeDays), status: agreement.status as string, autoRenew: agreement.autoRenew }
    : blank);
  const id = agreement?.id ?? 'moi';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const days = /^\d+$/.test(form.noticeDays.trim()) ? Number(form.noticeDays) : null;
    const body = { ...form, noticeDays: days, licenceId: form.licenceId || null };
    const ok = agreement ? await run('PUT', `agreements/${agreement.id}`, body, 'Đã lưu thoả thuận.') : await run('POST', 'agreements', body, 'Đã thêm thoả thuận.');
    if (ok && !agreement) setForm(blank);
  };
  const text = (field: 'name' | 'cancelBy' | 'noticeDays', label: string, type = 'text') => (
    <Field id={`td-${id}-${field}`} label={label} error={errors[field]}>
      {(aria) => <input {...aria} type={type} value={form[field]} onChange={(e) => setForm({ ...form, [field]: e.target.value })} autoComplete="off" />}
    </Field>
  );
  return (
    <form onSubmit={submit} noValidate>
      <div className="grid">
        {text('name', 'Tên thoả thuận')}
        <Field id={`td-${id}-resourceId`} label="Cơ sở dữ liệu" error={errors.resourceId}>
          {(aria) => (
            <select {...aria} value={form.resourceId} onChange={(e) => setForm({ ...form, resourceId: e.target.value })}>
              <option value="">Chọn</option>
              {data.resources.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          )}
        </Field>
        <Field id={`td-${id}-licenceId`} label="Hợp đồng" error={errors.licenceId}>
          {(aria) => (
            <select {...aria} value={form.licenceId} onChange={(e) => setForm({ ...form, licenceId: e.target.value })}>
              <option value="">Chưa gắn</option>
              {data.licences.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          )}
        </Field>
        {text('cancelBy', 'Hạn báo huỷ', 'date')}
        {text('noticeDays', 'Báo trước hết hạn (ngày)')}
        <Field id={`td-${id}-status`} label="Trạng thái" error={errors.status}>
          {(aria) => (
            <select {...aria} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {Object.entries(AGREEMENT_STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          )}
        </Field>
      </div>
      <label><input type="checkbox" checked={form.autoRenew} onChange={(e) => setForm({ ...form, autoRenew: e.target.checked })} /> Tự gia hạn</label>
      <Result done={done} problem={problem} />
      <button type="submit" className="main" disabled={busy}>{agreement ? 'Lưu thoả thuận' : 'Thêm thoả thuận'}</button>
    </form>
  );
}
