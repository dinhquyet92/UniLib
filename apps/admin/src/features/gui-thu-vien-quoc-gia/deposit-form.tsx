'use client';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { Message } from '../bao-cao-thu-vien/message';
import { useSave } from '../bao-cao-thu-vien/use-save';
import { DEPOSIT, type Deposit, type DepositState } from './types';

export function DepositForm({ deposit }: { deposit: Deposit }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<DepositState>(deposit.state);
  const { busy, fields, error, done, save } = useSave();
  const id = deposit.instanceId;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (await save('PUT', `thesis-deposits/${id}`, { ...Object.fromEntries(form), version: deposit.version }, 'Đã ghi nhận.')) setOpen(false);
  };
  return (
    <>
      <button type="button" aria-expanded={open} aria-label={`Ghi nhận tình trạng nộp: ${deposit.title}`} onClick={() => setOpen(!open)}>Ghi nhận</button>
      {open && (
        <form onSubmit={submit} noValidate aria-label={`Tình trạng nộp của ${deposit.title}`}>
          <Field id={`tt-${id}`} label="Tình trạng" error={fields.state}>
            {(aria) => <select {...aria} name="state" value={state} onChange={(event) => setState(event.target.value as DepositState)}>{Object.entries(DEPOSIT).map(([value, { text }]) => <option key={value} value={value}>{text}</option>)}</select>}
          </Field>
          {state === 'submitted' && (
            <>
              <Field id={`bn-${id}`} label="Số biên nhận" error={fields.receiptNo}>{(aria) => <input {...aria} name="receiptNo" maxLength={200} defaultValue={deposit.receiptNo ?? ''} />}</Field>
              <Field id={`ng-${id}`} label="Ngày nộp" error={fields.submittedOn}>{(aria) => <input {...aria} type="date" name="submittedOn" defaultValue={deposit.submittedOn ?? ''} />}</Field>
            </>
          )}
          {state === 'not_applicable' && (
            <Field id={`ld-${id}`} label="Vì sao không áp dụng" error={fields.reason}>{(aria) => <textarea {...aria} name="reason" rows={2} maxLength={1000} defaultValue={deposit.reason ?? ''} />}</Field>
          )}
          <button type="submit" className="main" disabled={busy}>Lưu tình trạng</button>
        </form>
      )}
      <Message error={error} done={done} />
    </>
  );
}
