'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, sendTo } from '../../lib/send';
import type { Library } from './types';

export function OpenForm({ libraries }: { libraries: readonly Library[] }) {
  const router = useRouter();
  const [form, setForm] = useState({ libraryId: libraries.length === 1 ? libraries[0]!.id : '', name: '', shelfPrefix: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setErrors({});
    setProblem('');
    const sent = await sendTo<{ id: string }>('kiem-ke', 'POST', '', form);
    if (sent.ok) return router.push(`/kiem-ke/${sent.data.id}`);
    setBusy(false);
    setErrors(sent.problem.fields ?? {});
    setProblem(sent.problem.fields ? '' : explain(sent.problem));
  };
  return (
    <section className="panel" aria-labelledby="mo-dot">
      <h2 id="mo-dot">Mở đợt kiểm kê</h2>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <form onSubmit={submit} noValidate>
        <div className="grid">
          <Field id="dot-co-so" label="Cơ sở" error={errors.libraryId}>
            {(aria) => (
              <select {...aria} value={form.libraryId} onChange={(event) => setForm({ ...form, libraryId: event.target.value })}>
                <option value="">Chọn cơ sở</option>
                {libraries.map(({ id, code, name }) => <option key={id} value={id}>{name.vi ?? code}</option>)}
              </select>
            )}
          </Field>
          <Field id="dot-ten" label="Tên đợt" error={errors.name}>
            {(aria) => <input {...aria} value={form.name} maxLength={100} autoComplete="off" onChange={(event) => setForm({ ...form, name: event.target.value })} />}
          </Field>
          <Field id="dot-ke" label="Chỉ các kệ bắt đầu bằng" error={errors.shelfPrefix} hint="Ví dụ C1-. Để trống là cả cơ sở">
            {(aria) => <input {...aria} value={form.shelfPrefix} maxLength={50} autoComplete="off" spellCheck={false} onChange={(event) => setForm({ ...form, shelfPrefix: event.target.value })} />}
          </Field>
        </div>
        <button type="submit" className="main" disabled={busy}>Mở đợt</button>
      </form>
    </section>
  );
}
