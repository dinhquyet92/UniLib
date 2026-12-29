'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useRef, useState } from 'react';
import { Field } from '../../components/field';
import { explain, type Problem, sendTo } from '../../lib/send';
import styles from '../bao-cao-thu-vien/bao-cao-thu-vien.module.css';
import { BRIDGE, number } from '../bao-cao-thu-vien/types';
import { type Delivery, KIND, PATH } from './types';

type Counts = Record<'included' | 'invalid' | 'excluded', number>;

export function CreateForm({ year }: { year: number }) {
  const router = useRouter();
  const ref = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const fields = problem?.fields ?? {};
  const post = async <T,>(path: string): Promise<T | null> => {
    const form = new FormData(ref.current!);
    setBusy(true);
    setProblem(null);
    setCounts(null);
    const reply = await sendTo<T>(BRIDGE, 'POST', path, { name: form.get('name'), kinds: form.getAll('kinds'), from: form.get('from'), to: form.get('to') });
    setBusy(false);
    if (reply.ok) return reply.data;
    setProblem(reply.problem);
    return null;
  };
  const create = async (event: FormEvent) => {
    event.preventDefault();
    const made = await post<Delivery>('deliveries');
    if (made) router.push(`${PATH}/${made.id}`);
  };
  return (
    <form ref={ref} onSubmit={create} noValidate className={`${styles.box} ${styles.narrow}`} aria-label="Lập đợt gửi">
      <h2>Lập đợt gửi</h2>
      <Field id="dot-ten" label="Tên đợt" error={fields.name}>{(aria) => <input {...aria} name="name" maxLength={200} defaultValue={`Đợt năm ${year}`} />}</Field>
      <fieldset className="choices">
        <legend>Loại tài liệu</legend>
        {Object.entries(KIND).map(([value, label]) => <label key={value} className={styles.check}><input type="checkbox" name="kinds" value={value} defaultChecked={value === 'thesis'} /><span>{label}</span></label>)}
        {fields.kinds && <p className="error" role="alert">{fields.kinds}</p>}
      </fieldset>
      <Field id="dot-tu" label="Công bố từ ngày" error={fields.from}>{(aria) => <input {...aria} type="date" name="from" defaultValue={`${year}-01-01`} />}</Field>
      <Field id="dot-den" label="Đến ngày" error={fields.to}>{(aria) => <input {...aria} type="date" name="to" defaultValue={`${year}-12-31`} />}</Field>
      {counts && <p role="status">{number(counts.included)} biểu ghi vào gói, {number(counts.invalid)} thiếu thông tin, {number(counts.excluded)} không được gửi.</p>}
      {problem && !problem.fields && <p className="bad" role="alert">{explain(problem)}</p>}
      <div className="row-buttons">
        <button type="submit" className="main" disabled={busy}>Lập đợt</button>
        <button type="button" disabled={busy} onClick={() => void post<Counts>('deliveries/preview').then(setCounts)}>Đếm thử</button>
      </div>
    </form>
  );
}
