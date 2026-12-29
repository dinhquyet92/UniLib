'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, sendTo } from '../../lib/send';
import type { Settings } from './types';

const FIELDS: [keyof Settings, string, string][] = [
  ['windowStartHour', 'Giờ bắt đầu kiểm (0 đến 23)', 'Giờ Việt Nam. Bằng giờ kết thúc thì kiểm cả ngày.'],
  ['windowEndHour', 'Giờ hết kiểm (0 đến 23)', 'Có thể qua nửa đêm, ví dụ 22 đến 5.'],
  ['maxMbps', 'Trần tốc độ đọc (MB/giây)', 'Mỗi worker. Đặt thấp để không tranh băng thông với bạn đọc.'],
  ['intervalDays', 'Chu kỳ kiểm lại (ngày)', 'Từ 7 đến 365. Mỗi tệp được kiểm lại sau chừng này ngày.'],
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
    const reply = await sendTo('bao-quan', 'PUT', 'settings', Object.fromEntries(FIELDS.map(([key]) => [key, Number(values[key])])));
    setBusy(false);
    setErrors(reply.ok ? {} : reply.problem.fields ?? {});
    setProblem(reply.ok || reply.problem.fields ? '' : explain(reply.problem));
    if (!reply.ok) return;
    setDone('Đã lưu cài đặt.');
    router.refresh();
  };
  return (
    <form onSubmit={submit} noValidate aria-label="Cài đặt kiểm toàn vẹn">
      <div className="grid">
        {FIELDS.map(([key, label, hint]) => (
          <Field key={key} id={key} label={label} hint={hint} error={errors[key]}>
            {(props) => <input {...props} inputMode="numeric" value={values[key]} onChange={(e) => setValues({ ...values, [key]: e.target.value })} />}
          </Field>
        ))}
      </div>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <p role="status" className="good">{done}</p>
      <button className="main" type="submit" disabled={busy}>Lưu cài đặt</button>
    </form>
  );
}
