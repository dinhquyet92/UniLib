'use client';
import { Tag } from '@unilib/ui';
import { useState } from 'react';
import { Field } from '../../components/field';
import { BINDING_STATUS, type Binding, type Issue, showDate, todayVn } from './types';
import { Result, useAction } from './use-action';

const money = (value: string) => (value.trim() === '' ? null : /^[\d.\s]+$/.test(value.trim()) ? Number(value.replace(/\D/g, '')) : Number.NaN);

/**
 * Đóng tập: tạo đợt, chọn các số đã nhận, gửi đi, nhận tập về. Các số chỉ thành "đã đóng tập" khi tập về, nên chọn lại số ở bước nhận về.
 */
export function BindingsPanel({ id, issues, bindings }: { id: string; issues: readonly Issue[]; bindings: readonly Binding[] }) {
  const create = useAction();
  const step = useAction();
  const [label, setLabel] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [date, setDate] = useState(todayVn());
  const [cost, setCost] = useState('');
  const [barcode, setBarcode] = useState('');
  const arrived = issues.filter(({ status }) => status === 'arrived');
  const ids = arrived.filter((issue) => picked.has(issue.id)).map((issue) => issue.id);

  return (
    <section className="panel" aria-labelledby="tc-dong-tap">
      <h2 id="tc-dong-tap">Đóng tập</h2>
      <h3>Các số đã nhận</h3>
      {arrived.length === 0 ? <p className="empty">Chưa có số nào đã nhận để đóng tập.</p> : (
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {arrived.map((issue) => (
            <li key={issue.id}>
              <label>
                <input type="checkbox" checked={picked.has(issue.id)} onChange={(e) => setPicked((old) => { const next = new Set(old); if (e.target.checked) next.add(issue.id); else next.delete(issue.id); return next; })} />{' '}
                {issue.label}{issue.barcode ? `, mã vạch ${issue.barcode}` : ''}
              </label>
            </li>
          ))}
        </ul>
      )}
      <form noValidate onSubmit={(e) => { e.preventDefault(); void create.run('POST', `subscriptions/${id}/bindings`, { volumeLabel: label }, 'Đã tạo đợt đóng tập.').then((ok) => ok && setLabel('')); }} aria-label="Tạo đợt đóng tập">
        <Field id="dt-ten" label="Tên tập (ví dụ v.12)" error={create.errors.volumeLabel}>
          {(aria) => <input {...aria} value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />}
        </Field>
        <Result problem={create.problem} done={create.done} />
        <button type="submit" disabled={create.busy}>Tạo đợt đóng tập</button>
      </form>
      <h3 style={{ marginTop: '1.5em' }}>Các đợt đóng tập</h3>
      {bindings.length === 0 ? <p className="empty">Chưa có đợt đóng tập nào.</p> : (
        <ul className="records">
          {bindings.map((binding) => (
            <li key={binding.id}>
              <div>
                <h2>{binding.volumeLabel}</h2>
                <p>
                  <Tag tone={binding.status === 'bound' ? 'ok' : binding.status === 'out' ? 'warn' : 'neutral'}>{BINDING_STATUS[binding.status]}</Tag>
                  {binding.sentOn && ` · gửi ${showDate(binding.sentOn)}`}{binding.returnedOn && ` · về ${showDate(binding.returnedOn)}`}
                  {binding.status === 'bound' && ` · ${binding.issues} số`}
                </p>
                {open === binding.id && binding.status !== 'bound' && (
                  <form noValidate aria-label={`${binding.status === 'collecting' ? 'Gửi' : 'Nhận về'} ${binding.volumeLabel}`}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const path = `subscriptions/${id}/bindings/${binding.id}/${binding.status === 'collecting' ? 'send' : 'return'}`;
                      void step.run('POST', path, binding.status === 'collecting' ? { issueIds: ids, sentOn: date } : { issueIds: ids, returnedOn: date, cost: money(cost), barcode: barcode || undefined },
                        binding.status === 'collecting' ? 'Đã ghi gửi đi đóng.' : 'Đã nhận tập về; bản in của tập đã tạo.').then((ok) => ok && setOpen(null));
                    }}>
                    <p className="hint">{ids.length ? `Đã chọn ${ids.length} số ở danh sách trên.` : 'Hãy chọn các số trong tập ở danh sách “Các số đã nhận”.'}</p>
                    <div className="grid">
                      <Field id={`${binding.id}-ngay`} label={binding.status === 'collecting' ? 'Ngày gửi' : 'Ngày về'} error={step.errors.sentOn ?? step.errors.returnedOn}>
                        {(aria) => <input {...aria} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}
                      </Field>
                      {binding.status === 'out' && (
                        <>
                          <Field id={`${binding.id}-gia`} label="Chi phí đóng (đồng)" error={step.errors.cost}>
                            {(aria) => <input {...aria} inputMode="numeric" value={cost} onChange={(e) => setCost(e.target.value)} autoComplete="off" />}
                          </Field>
                          <Field id={`${binding.id}-mv`} label="Mã vạch của tập" error={step.errors.barcode} hint="Để trống: tiền tố của đăng ký, gạch ngang, tên tập.">
                            {(aria) => <input {...aria} value={barcode} onChange={(e) => setBarcode(e.target.value)} autoComplete="off" />}
                          </Field>
                        </>
                      )}
                    </div>
                    {step.errors.issueIds && <p className="error">{step.errors.issueIds}</p>}
                    <Result problem={step.problem} done="" />
                    <button type="submit" className="main" disabled={step.busy}>{binding.status === 'collecting' ? 'Gửi đi đóng' : 'Nhận tập về'}</button>
                  </form>
                )}
              </div>
              <div className="record-side">
                {binding.status !== 'bound' && (
                  <button type="button" aria-expanded={open === binding.id} onClick={() => { setOpen(open === binding.id ? null : binding.id); setDate(todayVn()); }}>
                    {binding.status === 'collecting' ? 'Gửi đi đóng' : 'Nhận tập về'}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {step.done && <p role="status" className="good">{step.done}</p>}
    </section>
  );
}
