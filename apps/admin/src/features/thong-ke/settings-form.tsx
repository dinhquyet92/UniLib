'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, sendTo } from '../../lib/send';
import type { Settings } from './types';

const FIELDS: [keyof Settings, string][] = [
  ['textbookPer1000', 'Bản giáo trình trên 1.000 người học'],
  ['requiredPer1000', 'Bản tài liệu bắt buộc, tham khảo trên 1.000 người học'],
  ['coveragePercent', 'Tỷ lệ đầu tài liệu đủ bản để học phần đạt (%)'],
  ['unusedMonths', 'Số tháng không dùng thì coi là không ai đọc'],
];

export function SettingsForm({ settings }: { settings: Settings }) {
  const router = useRouter();
  const [values, setValues] = useState(() => Object.fromEntries(FIELDS.map(([key]) => [key, String(settings[key])])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setDone('');
    const reply = await sendTo('thong-ke', 'PUT', 'settings', Object.fromEntries(FIELDS.map(([key]) => [key, Number(values[key])])));
    setBusy(false);
    setErrors(reply.ok ? {} : reply.problem.fields ?? {});
    setProblem(reply.ok || reply.problem.fields ? '' : explain(reply.problem));
    if (!reply.ok) return;
    setDone('Đã lưu ngưỡng.');
    router.refresh();
  };
  return (
    <form onSubmit={submit} noValidate>
      {FIELDS.map(([key, label]) => (
        <Field key={key} id={key} label={label} error={errors[key]}>
          {(props) => <input {...props} inputMode="numeric" value={values[key]} onChange={(e) => setValues({ ...values, [key]: e.target.value })} />}
        </Field>
      ))}
      {problem && <p className="bad" role="alert">{problem}</p>}
      <p role="status" className="good">{done}</p>
      <button className="main" type="submit" disabled={busy}>Lưu ngưỡng</button>
    </form>
  );
}
