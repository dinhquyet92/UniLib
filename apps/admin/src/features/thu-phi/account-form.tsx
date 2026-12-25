'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { sendTo, explain } from '../../lib/send';
import type { Account } from './types';

const BLANK: Account = { bankBin: '', bankName: '', accountNumber: '', accountName: '', prefix: 'TV' };
/** Vài ngân hàng hay gặp để gợi ý mã BIN; ngân hàng khác thì hỏi ngân hàng mã BIN NAPAS. */
const BANKS = [['970436', 'Vietcombank'], ['970415', 'VietinBank'], ['970418', 'BIDV'], ['970405', 'Agribank'], ['970422', 'MB Bank'], ['970407', 'Techcombank'], ['970416', 'ACB'], ['970432', 'VPBank']] as const;
const FIELDS: [keyof Account, string, string?][] = [
  ['bankBin', 'Mã ngân hàng (BIN)', 'Sáu chữ số. Gõ để xem gợi ý.'],
  ['bankName', 'Tên ngân hàng'],
  ['accountNumber', 'Số tài khoản'],
  ['accountName', 'Tên chủ tài khoản'],
  ['prefix', 'Tiền tố mã nộp phí', 'Hai đến bốn chữ cái, đứng đầu mã bạn đọc ghi vào nội dung chuyển khoản.'],
];

export function AccountForm({ account }: { account: Account | null }) {
  const router = useRouter();
  const [values, setValues] = useState(account ?? BLANK);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setErrors({});
    setMessage('');
    setProblem('');
    const reply = await sendTo<Account>('thu-phi', 'PUT', 'account', values);
    setBusy(false);
    if (!reply.ok) {
      setErrors(reply.problem.fields ?? {});
      return setProblem(explain(reply.problem));
    }
    setValues(reply.data);
    setMessage('Đã lưu tài khoản nhận tiền.');
    router.refresh();
  };
  return (
    <form onSubmit={save} noValidate>
      {FIELDS.map(([key, label, hint]) => (
        <Field key={key} id={key} label={label} hint={hint} error={errors[key]}>
          {(aria) => <input {...aria} value={values[key]} list={key === 'bankBin' ? 'ngan-hang' : undefined}
            onChange={(e) => {
              const value = e.target.value;
              const bank = key === 'bankBin' ? BANKS.find(([bin]) => bin === value)?.[1] : undefined;
              setValues({ ...values, [key]: value, ...(bank && { bankName: bank }) });
            }} />}
        </Field>
      ))}
      <datalist id="ngan-hang">{BANKS.map(([bin, name]) => <option key={bin} value={bin}>{name}</option>)}</datalist>
      <button type="submit" className="main" disabled={busy}>Lưu tài khoản</button>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <p role="status" className="good">{message}</p>
    </form>
  );
}
